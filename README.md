# RW Scan: scan Richard Wolf labels into HEALTHWARE's SAP

A small web app for phones and handheld scanners, with two jobs:

| | Pick | Scan | Saves in SAP Business One |
| --- | --- | --- | --- |
| **Receive** | an open Richard Wolf purchase order | each box arriving | a Goods Receipt PO with new serials or batches and their dates |
| **Deliver** | an open sales order (search by SO number or customer) | each unit leaving | a Delivery with the serials or batches already in stock |
| **Link stock** | a warehouse | the label of an old unit, then the SAP serial it is | the label serial on that SAP serial (Manufacturer Serial No.) |

Serial and batch numbers come from the label, not from typing.

It talks to SAP through the **Service Layer**, with each user's own SAP login.

## What it reads

| Label code | Example | What the app takes from it |
| --- | --- | --- |
| GS1 Data Matrix (medical devices) | `(01)04055207019832(11)260703(21)1101190502` | GTIN → item, serial (21) or batch (10), made (11), expiry (17) |
| RW part-number code (non-medical) | `(P)103823(S)123456789` | Part number → item, serial |
| 1D Code-128, top left | `8686414` | Part number → item |
| 1D Code-128, bottom left | `1101190502` | Serial or batch of the item scanned just before |

Part numbers are matched to the item's **vendor catalogue number** ignoring dots, spaces and a
leading `D` (`8686414` finds `8686.414`). When two items share a part number, the one open on
the PO is used.

Until RW's GTIN list is loaded into the item barcodes, a 2D scan asks for one more scan of the
part-number barcode (top left). The serial and dates still come from the 2D code.

## Checks before anything reaches SAP

- The GTIN check digit is correct.
- Exactly one RW item matches, and it is open on the order.
- No more is scanned than the order has open, per item.
- Serial-managed items get a serial, batch-managed items get a batch, never the other way round.
- A serial is not scanned twice.
- **Receive:** the serial is not already in SAP.
- **Deliver:** the serial or batch is in SAP for that item, and the label's expiry date has not
  passed. SAP itself refuses a unit that is not in stock in the order line's warehouse, and the
  app shows SAP's reason.
- The server repeats every check when saving, against fresh order data.

Only the order's Richard Wolf lines are scanned. Other lines on a sales order (services, other
brands) stay open on it.

### Old stock: Link stock

Two thirds of the RW serials in HEALTHWARE's stock (Dec 2026) are not the label's serial: SAP
holds values such as `34`, `4-3` or `5RW196218`, so a label scan cannot find those units.

**Link stock** fixes this once per unit, without printing anything:

1. Pick the warehouse and scan the unit's RW label (2D code, or part number then serial).
2. The app lists that item's SAP serials that are in stock in the warehouse and not linked yet,
   oldest first. Tap the one that is this unit, or **Use oldest** when they cannot be told apart.
3. The label serial is saved in that SAP serial's **Manufacturer Serial No.** (and the label's
   manufacturing date, when SAP has none). Links made on the device can be undone.

From then on a delivery scan of the label finds the unit and delivers it under its SAP serial,
and receiving refuses the label serial as already in SAP. A label serial that already is the SAP
serial needs no link; the app says so.

Until a unit is linked, it can still be delivered by scanning the part number and typing the
serial exactly as SAP has it (keyboard button in the scan box).

**Which serials are in stock** is read with a Service Layer SQL query (`RWSCAN_UNLINKED_SERIALS`,
created on first use, reading OSRN and OSRQ). It needs Service Layer 10.0 FP2011 or later, and
OSRN and OSRQ allowed for SQL queries. Without it, the app offers every unlinked serial of the
item and warns that stock was not checked.

Scans stay on the device until saved, so a dropped connection or an expired SAP login loses nothing.

## Run it

Needs Node.js 22.9 or newer on a server that can reach the Service Layer. No packages to install.

```bash
cp .env.example .env    # then edit it
npm start
```

| Setting | Meaning | Default |
| --- | --- | --- |
| `SL_BASE_URL` | Service Layer URL, e.g. `https://hwplsap:50000/b1s/v1` | required |
| `SL_COMPANY_DB` | SAP company database | required |
| `RW_VENDOR_CODES` | Vendors whose POs can be received | `V00276,V00021` |
| `RW_ITEM_GROUPS` | Item groups holding RW items | `281,282` |
| `GRPO_SERIES` | Document series for the GRPO (e.g. `2228` = HWGD2627) | user's default |
| `DELIVERY_SERIES` | Document series for the Delivery (e.g. `2215` = HWDC2627) | user's default |
| `LINK_WAREHOUSE` | Warehouse the Link stock screen starts on | `STK-WH` |
| `POST_AS` | `draft` (saved to Drafts for checking) or `document` (posted GRPO / Delivery) | `draft` |
| `GS_ALIASES` | Characters the scanner sends instead of GS, comma-separated | none |
| `PORT`, `HOST` | Where the app listens | `8443`, `0.0.0.0` |
| `TLS_CERT`, `TLS_KEY` | Certificate files for https | none (http) |

If the Service Layer uses an internal certificate, give Node the CA with
`NODE_EXTRA_CA_CERTS=/path/to/ca.pem`. Do not turn certificate checks off.

**https is needed for phone cameras.** Browsers only allow the camera on https pages. Handheld
scanners that type into the page work over http.

## Logo and colour

HEALTHWARE's logo is `public/logo.png`, taken from healthwareindia.com (120 × 45). It shows on
the login screen and in the header. A larger version (e.g. 480 × 180, transparent) from
HEALTHWARE would look sharper on phones; replace the file with the same name. Without the
file the app shows a scan icon. The main colour is navy, set by `--accent` at the top of `public/styles.css`.

## Scanner settings

- Turn on **Data Matrix** and **Code 128**.
- Send **Enter** after each scan.
- Make the scanner send the GS separator. Most keyboard-mode scanners can send it as `Ctrl+]`,
  which the app understands. If yours sends another character instead, put it in `GS_ALIASES`.
  RW's GS1 codes put the variable field last, so they also work without GS; the part-number
  code needs it, or the app has to guess the split from the PO.
- A symbology prefix (`]d2`) is fine; the app removes it.

On Android phones with Chrome, the **Camera** button appears and reads the 2D code directly.

## Go-live checklist

1. Load RW's GTINs into the item barcodes (so one 2D scan is enough). Clear the group names
   ("RW-Accessories&Spares", "Accessory"…) out of the barcode field first.
2. Fix the RW items that share a part number, or confirm the PO always tells them apart.
3. With `POST_AS=draft`, receive a test PO and deliver a test SO, and check in SAP that the
   drafts hold the serials, batches and dates. Some SAP versions drop serial and batch numbers
   from drafts; if so, use `POST_AS=document` with a test company first.
4. Check that the Service Layer allows `contains(CardName, …)` in the sales order search
   (SAP B1 9.3 and later do).
5. Give storekeepers SAP users that may add Goods Receipt POs and Deliveries (or drafts), and
   update serial number details (for Link stock).
6. For Link stock, allow tables OSRN and OSRQ for Service Layer SQL queries (or accept the
   fallback without a stock check), then link a few test units and deliver one of them.
7. Set `GRPO_SERIES` and `DELIVERY_SERIES` if the documents must use specific numbering series.

## Open with Richard Wolf

- Which identifier the part-number code uses for a **batch** (the app accepts `1T` and `T`).
- Whether the part-number code always uses the `[)>` envelope with separators.

## Limits of this first version

- Goods Receipt PO and Delivery only, each copied from one order at a time. No stock transfers yet.
- Each scan counts one unit. A batch or untracked box holding several units is scanned once per unit.
- Items are cached for 30 minutes (`ITEM_CACHE_MINUTES`); changes in SAP show after that or after a restart.

## Development

```bash
npm test       # decoder, matching, GRPO building, and the API against a mock Service Layer
npm run demo   # the app on http://localhost:8080 against the mock (any user, password "manager")
```

In the demo, the scanning screen has a **Test labels** panel: each button sends what a scanner
would send for that part of a label, so the app can be tried on a computer with no scanner. You
can also type a part number (e.g. `8686414`) or a label's printed text
(e.g. `(01)04055207019832(11)260703(21)1101190999`) into the scan box and press Enter.

The mock (`test/mock-sl.js`) uses real HEALTHWARE items, PO 1249 and SO 1668, plus a made-up
PO 9001 and SO 9101 (try SO 9101 for deliveries). For Link stock, try part number `8393933`
then **Label serial (new)**: SAP serials 34, 39 and 4-3 are offered.
It does not post anything.

| File | What it does |
| --- | --- |
| `lib/decode.js` | Reads GS1, RW part-number and 1D codes |
| `lib/match.js` | Finds the SAP item for a GTIN or part number |
| `lib/receive.js` | Scan rules, checks, and the Goods Receipt PO / Delivery body |
| `lib/link.js` | Link stock: which item and label serial a scan is, and how it stands in SAP |
| `lib/sl.js` | Service Layer calls |
| `server.js` | Web server and API |
| `public/` | The app storekeepers use |
