// Link stock: give old stock the serial printed on its Richard Wolf label.
//
// Much RW stock was received before label scanning, with SAP serials such as "34" or "4-3".
// Linking writes the label's serial into that SAP serial's Manufacturer Serial No.
// (MfrSerialNo), so a later delivery scan of the label finds the unit. No I/O here.

/**
 * Works out which item and label serial a scan is about, without an order.
 *
 * pending carries what an earlier scan left open:
 *   { type: 'serial', item, manufactureDate }                -> this scan is the label serial
 *   { type: 'part', serial, manufactureDate, gtin }           -> this scan is the part number
 *   { type: 'choose', serial, manufactureDate, items: [...] } -> the client sends chooseItem
 *
 * Returns { status: 'ready', item, labelSerial, manufactureDate }
 *      or { status: 'need', need: 'serial'|'part', pending, message }
 *      or { status: 'choose', pending, items, message }
 *      or { status: 'error', message }
 */
export function resolveLinkScan(decoded, { index, pending = null, chooseItem = null }) {
  const summary = (i) => ({ itemCode: i.itemCode, itemName: i.itemName, partNumber: i.partNumber });

  const finish = (item, serial, manufactureDate) => {
    if (!item.serialManaged) {
      return { status: 'error', message: `${item.itemCode} ${item.itemName} is not serial-managed in SAP: nothing to link` };
    }
    if (!serial) {
      return {
        status: 'need',
        need: 'serial',
        pending: { type: 'serial', item: summary(item), manufactureDate: manufactureDate ?? null },
        message: `${item.itemCode} ${item.itemName}: scan the serial barcode (bottom left of the label)`,
      };
    }
    return { status: 'ready', item: summary(item), labelSerial: serial, manufactureDate: manufactureDate ?? null };
  };

  // Several items share a part number: only serial-managed ones can be linked.
  const pick = (hits, what, serial, manufactureDate) => {
    const serialHits = hits.filter((h) => h.serialManaged);
    const list = serialHits.length ? serialHits : hits;
    if (list.length === 0) return { status: 'error', message: `${what} is not on any RW item in SAP` };
    if (list.length === 1) return finish(list[0], serial, manufactureDate);
    return {
      status: 'choose',
      items: list.map(summary),
      pending: { type: 'choose', serial: serial ?? null, manufactureDate: manufactureDate ?? null, items: list.map(summary) },
      message: `${what} is ${list.length} SAP items: pick the right one`,
    };
  };

  if (chooseItem && pending?.type === 'choose') {
    const item = index.items.find((i) => i.itemCode === chooseItem && pending.items.some((p) => p.itemCode === chooseItem));
    if (!item) return { status: 'error', message: `${chooseItem} was not one of the choices` };
    return finish(item, pending.serial, pending.manufactureDate);
  }

  if (decoded.format === 'plain' && pending?.type === 'serial') {
    const item = index.items.find((i) => i.itemCode === pending.item.itemCode);
    if (!item) return { status: 'error', message: `Item ${pending.item.itemCode} is no longer in the item list` };
    return finish(item, decoded.text, pending.manufactureDate);
  }
  if (decoded.format === 'plain' && pending?.type === 'part') {
    return pick(index.findByPart(decoded.text), `Part number ${decoded.text}`, pending.serial, pending.manufactureDate);
  }

  if (decoded.format === 'gs1') {
    if (decoded.batch && !decoded.serial) {
      return { status: 'error', message: 'This label carries a batch, not a serial: batches are not linked' };
    }
    const hits = index.findByGtin(decoded.gtin);
    if (hits.length === 0) {
      return {
        status: 'need',
        need: 'part',
        pending: { type: 'part', gtin: decoded.gtin, serial: decoded.serial, manufactureDate: decoded.manufactureDate },
        message: `GTIN ${decoded.gtin13} is not loaded in SAP yet: scan the part-number barcode (top left of the label)`,
      };
    }
    return pick(hits, `GTIN ${decoded.gtin13}`, decoded.serial, decoded.manufactureDate);
  }

  if (decoded.format === 'rw-part') {
    return pick(index.findByPart(decoded.partNumber), `Part number ${decoded.partNumber}`, decoded.serial, null);
  }

  if (decoded.format === 'rw-part-ambiguous') {
    const fits = decoded.candidates.filter((c) => c.serial && index.findByPart(c.partNumber).some((h) => h.serialManaged));
    if (fits.length !== 1) {
      return { status: 'error', message: 'Scanner dropped the separators in this code: scan the 1D barcodes instead' };
    }
    return pick(index.findByPart(fits[0].partNumber), `Part number ${fits[0].partNumber}`, fits[0].serial, null);
  }

  // A plain scan with nothing pending: it must be a part number.
  return pick(index.findByPart(decoded.text), `"${decoded.text}"`, null, null);
}

/**
 * What SAP already holds for a label serial of an item.
 * rows: SAP serials of the item whose SerialNumber or MfrSerialNo equals the label serial.
 */
export function linkState(rows, labelSerial) {
  const same = rows.find((r) => r.serialNumber === labelSerial);
  if (same) return { state: 'matches', serial: same };
  const linked = rows.find((r) => r.mfrSerialNo === labelSerial);
  if (linked) return { state: 'linked', serial: linked };
  return { state: 'unlinked' };
}
