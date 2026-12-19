# RW Receiving: scan Richard Wolf labels into HEALTHWARE's SAP

A small web app for phones and handheld scanners. The storekeeper picks an open Richard Wolf
purchase order, scans each box, and saves a Goods Receipt PO in SAP Business One. Serial or
batch numbers and the manufacturing and expiry dates come from the label, not from typing.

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
- Exactly one RW item matches, and it is open on the PO.
- No more is scanned than the PO has open, per item.
- Serial-managed items get a serial, batch-managed items get a batch, never the other way round.
- A serial is not scanned twice and is not already in SAP.
- The server repeats every check when saving, against fresh PO data.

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
| `POST_AS` | `draft` (saved to Drafts for checking) or `document` (posted GRPO) | `draft` |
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
3. With `POST_AS=draft`, receive a test PO and check in SAP that the draft holds the serials,
   batches and dates. Some SAP versions drop serial and batch numbers from drafts; if so, use
   `POST_AS=document` with a test company first.
4. Give storekeepers SAP users that may add Goods Receipt POs (or drafts).
5. Set `GRPO_SERIES` if the GRPO must use a specific numbering series.

## Open with Richard Wolf

- Which identifier the part-number code uses for a **batch** (the app accepts `1T` and `T`).
- Whether the part-number code always uses the `[)>` envelope with separators.

## Limits of this first version

- Goods Receipt PO only, copied from one PO at a time.
- Each scan counts one unit. A batch or untracked box holding several units is scanned once per unit.
- Items are cached for 30 minutes (`ITEM_CACHE_MINUTES`); changes in SAP show after that or after a restart.

## Development

```bash
npm test       # decoder, matching, GRPO building, and the API against a mock Service Layer
npm run demo   # the app on http://localhost:8080 against the mock (any user, password "manager")
```

In the demo, the receiving screen has a **Test labels** panel: each button sends what a scanner
would send for that part of a label, so the app can be tried on a computer with no scanner. You
can also type a part number (e.g. `8686414`) or a label's printed text
(e.g. `(01)04055207019832(11)260703(21)1101190999`) into the scan box and press Enter.

The mock (`test/mock-sl.js`) uses real HEALTHWARE items and PO 1249, plus a made-up PO 9001.
It does not post anything.

| File | What it does |
| --- | --- |
| `lib/decode.js` | Reads GS1, RW part-number and 1D codes |
| `lib/match.js` | Finds the SAP item for a GTIN or part number |
| `lib/receive.js` | Scan rules, checks, and the Goods Receipt PO body |
| `lib/sl.js` | Service Layer calls |
| `server.js` | Web server and API |
| `public/` | The app storekeepers use |
