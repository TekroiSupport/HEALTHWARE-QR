// Scan logic for both directions, with no I/O:
//   receive  purchase order (PO)  -> Goods Receipt PO; serials and batches are new to SAP
//   deliver  sales order (SO)     -> Delivery; serials and batches must already be in SAP
//
// An order here is { docEntry, docNum, cardCode, lines: [{ lineNum, itemCode, itemName, openQty, warehouse }] }.
// A scan line is { id, itemCode, itemName, serial, batch, manufactureDate, expiryDate, quantity, source }.

import { pickItem } from './match.js';

export const MODES = {
  receive: { label: 'PO', baseType: 22 },
  deliver: { label: 'SO', baseType: 17 },
};

export function openItemCodes(po) {
  return new Set(po.lines.filter((l) => l.openQty > 0).map((l) => l.itemCode));
}

export function openQtyByItem(po) {
  const m = new Map();
  for (const l of po.lines) m.set(l.itemCode, (m.get(l.itemCode) ?? 0) + Math.max(0, l.openQty));
  return m;
}

export function scannedQtyByItem(scans) {
  const m = new Map();
  for (const s of scans) m.set(s.itemCode, (m.get(s.itemCode) ?? 0) + s.quantity);
  return m;
}

function trackingOf(item) {
  if (item.serialManaged) return 'serial';
  if (item.batchManaged) return 'batch';
  return 'none';
}

function itemSummary(item) {
  return { itemCode: item.itemCode, itemName: item.itemName, tracking: trackingOf(item) };
}

/**
 * Builds a scan line for a known item from the serial / batch / dates the label gave.
 * Returns { line, warnings } or { need: 'serial'|'batch', pending } or { error }.
 */
function lineFor(item, data, { po, scans, source, mode = 'receive', today = null }) {
  const tracking = trackingOf(item);
  const warnings = [];
  const label = MODES[mode].label;
  const open = openQtyByItem(po).get(item.itemCode) ?? 0;
  const already = scannedQtyByItem(scans).get(item.itemCode) ?? 0;
  const quantity = tracking === 'serial' ? 1 : Math.max(1, Number(data.quantity) || 1);
  if (already + quantity > open) {
    return { error: `${item.itemCode} ${item.itemName}: ${label} has ${open} open, ${already} already scanned` };
  }
  if (mode === 'deliver' && data.expiryDate && today && data.expiryDate < today) {
    return { error: `${item.itemCode} expired on ${data.expiryDate}: do not deliver it` };
  }

  let serial = null;
  let batch = null;
  if (tracking === 'serial') {
    serial = data.serial ?? null;
    if (!serial && data.batch) {
      return { error: `${item.itemCode} is serial-managed in SAP but the label carries batch ${data.batch}` };
    }
    if (!serial) return { need: 'serial', pending: { type: 'tracking', item: itemSummary(item), manufactureDate: data.manufactureDate ?? null, expiryDate: data.expiryDate ?? null } };
    if (scans.some((s) => s.itemCode === item.itemCode && s.serial === serial)) {
      return { error: `Serial ${serial} of ${item.itemCode} is already scanned` };
    }
  } else if (tracking === 'batch') {
    batch = data.batch ?? null;
    if (!batch && data.serial) {
      return { error: `${item.itemCode} is batch-managed in SAP but the label carries serial ${data.serial}` };
    }
    if (!batch) return { need: 'batch', pending: { type: 'tracking', item: itemSummary(item), manufactureDate: data.manufactureDate ?? null, expiryDate: data.expiryDate ?? null } };
  } else if (data.serial || data.batch) {
    warnings.push(`${item.itemCode} is not serial- or batch-managed in SAP, so ${data.serial ? `serial ${data.serial}` : `batch ${data.batch}`} is not recorded`);
  }

  return {
    line: {
      itemCode: item.itemCode,
      itemName: item.itemName,
      tracking,
      serial,
      batch,
      manufactureDate: data.manufactureDate ?? null,
      expiryDate: data.expiryDate ?? null,
      quantity,
      source,
    },
    warnings,
  };
}

/**
 * Resolves one decoded scan in the context of the PO being received.
 *
 * pending carries what an earlier scan left open:
 *   { type: 'tracking', item, manufactureDate, expiryDate }  -> this scan is its serial / batch
 *   { type: 'part', serial, batch, manufactureDate, expiryDate, gtin } -> this scan is its part number
 *
 * Returns one of:
 *   { status: 'added', line, warnings }
 *   { status: 'need', need: 'serial'|'batch'|'part', pending, message }
 *   { status: 'error', message }
 */
export function resolveScan(decoded, { index, po, scans = [], pending = null, mode = 'receive', today = null }) {
  const openCodes = openItemCodes(po);
  const ctx = { po, scans, mode, today };
  const docLabel = MODES[mode].label;

  const finish = (item, data, source) => {
    const r = lineFor(item, data, { ...ctx, source });
    if (r.error) return { status: 'error', message: r.error };
    if (r.need) {
      return { status: 'need', need: r.need, pending: r.pending, message: `${item.itemCode} ${item.itemName}: scan the ${r.need} barcode` };
    }
    return { status: 'added', line: r.line, warnings: r.warnings };
  };

  // A plain 1D scan that completes an earlier scan.
  if (decoded.format === 'plain' && pending?.type === 'tracking') {
    const item = index.items.find((i) => i.itemCode === pending.item.itemCode);
    if (!item) return { status: 'error', message: `Item ${pending.item.itemCode} is no longer in the item list` };
    const data = { manufactureDate: pending.manufactureDate, expiryDate: pending.expiryDate };
    if (pending.item.tracking === 'batch') data.batch = decoded.text; else data.serial = decoded.text;
    return finish(item, data, '1d');
  }
  if (decoded.format === 'plain' && pending?.type === 'part') {
    const picked = pickItem(index.findByPart(decoded.text), openCodes, `Part number ${decoded.text}`, docLabel);
    if (picked.error) return { status: 'error', message: picked.error };
    return finish(picked.item, pending, 'gs1+1d');
  }

  if (decoded.format === 'gs1') {
    const hits = index.findByGtin(decoded.gtin);
    if (hits.length === 0) {
      return {
        status: 'need',
        need: 'part',
        pending: { type: 'part', gtin: decoded.gtin, serial: decoded.serial, batch: decoded.batch, manufactureDate: decoded.manufactureDate, expiryDate: decoded.expiryDate },
        message: `GTIN ${decoded.gtin13} is not loaded in SAP yet: scan the part-number barcode (top left of the label)`,
      };
    }
    const picked = pickItem(hits, openCodes, `GTIN ${decoded.gtin13}`, docLabel);
    if (picked.error) return { status: 'error', message: picked.error };
    return finish(picked.item, decoded, 'gs1');
  }

  if (decoded.format === 'rw-part') {
    const picked = pickItem(index.findByPart(decoded.partNumber), openCodes, `Part number ${decoded.partNumber}`, docLabel);
    if (picked.error) return { status: 'error', message: picked.error };
    return finish(picked.item, decoded, 'rw-part');
  }

  if (decoded.format === 'rw-part-ambiguous') {
    // Separators were lost: keep the split whose part number is an item on this order.
    const fits = [];
    for (const c of decoded.candidates) {
      const hits = index.findByPart(c.partNumber).filter((h) => openCodes.has(h.itemCode));
      if (hits.length === 1) fits.push({ c, item: hits[0] });
    }
    if (fits.length !== 1) {
      return { status: 'error', message: 'Scanner dropped the separators in this code. Set the scanner to send GS (see README), or scan the 1D barcodes' };
    }
    return finish(fits[0].item, fits[0].c, 'rw-part');
  }

  // A plain scan with nothing pending: it must be a part number.
  const picked = pickItem(index.findByPart(decoded.text), openCodes, `"${decoded.text}"`, docLabel);
  if (picked.error) {
    return { status: 'error', message: `${picked.error}. For a serial or batch barcode, scan the part number first` };
  }
  return finish(picked.item, {}, '1d');
}

/**
 * Re-checks a list of scan lines against the item list and PO, as the server does before posting.
 * Returns a list of problems (empty when the scans can be posted).
 */
export function checkScans(scans, { index, po, mode = 'receive' }) {
  const label = MODES[mode].label;
  const problems = [];
  const byCode = new Map(index.items.map((i) => [i.itemCode, i]));
  const open = openQtyByItem(po);
  const seenSerials = new Set();
  for (const s of scans) {
    const item = byCode.get(s.itemCode);
    if (!item) { problems.push(`${s.itemCode} is not an RW item`); continue; }
    if (!open.has(s.itemCode)) problems.push(`${s.itemCode} is not on ${label} ${po.docNum}`);
    const tracking = trackingOf(item);
    if (tracking === 'serial') {
      if (!s.serial) problems.push(`${s.itemCode} needs a serial number`);
      if (s.quantity !== 1) problems.push(`${s.itemCode} serial ${s.serial} must have quantity 1`);
      const key = `${s.itemCode}|${s.serial}`;
      if (seenSerials.has(key)) problems.push(`Serial ${s.serial} of ${s.itemCode} is scanned twice`);
      seenSerials.add(key);
    }
    if (tracking === 'batch' && !s.batch) problems.push(`${s.itemCode} needs a batch number`);
    if (!(s.quantity > 0)) problems.push(`${s.itemCode} has quantity ${s.quantity}`);
  }
  for (const [code, qty] of scannedQtyByItem(scans)) {
    const o = open.get(code) ?? 0;
    if (qty > o) problems.push(`${code}: ${qty} scanned, ${label} ${po.docNum} has ${o} open`);
  }
  return problems;
}

/**
 * Builds the Service Layer body for a Goods Receipt PO copied from the PO (receive), or a
 * Delivery copied from the sales order (deliver). Scans fill the order's open lines in line order.
 * Manufacturing and expiry dates are only sent on receipt: on delivery SAP already holds them.
 */
export function buildGrpo(po, scans, opts = {}) {
  return buildDocument(po, scans, { ...opts, mode: 'receive' });
}

export function buildDocument(po, scans, { series = null, comments = null, index, mode = 'receive' } = {}) {
  const { label, baseType } = MODES[mode];
  const withDates = mode === 'receive';
  const tracking = new Map(index.items.map((i) => [i.itemCode, trackingOf(i)]));
  const remaining = po.lines.map((l) => ({ ...l, left: Math.max(0, l.openQty), take: [] }));

  for (const s of scans) {
    let qty = s.quantity;
    for (const l of remaining) {
      if (qty <= 0) break;
      if (l.itemCode !== s.itemCode || l.left <= 0) continue;
      const q = Math.min(qty, l.left);
      l.take.push({ scan: s, quantity: q });
      l.left -= q;
      qty -= q;
    }
    if (qty > 0) throw new Error(`${s.itemCode}: more scanned than open on ${label} ${po.docNum}`);
  }

  const DocumentLines = [];
  for (const l of remaining) {
    if (!l.take.length) continue;
    const line = {
      BaseType: baseType,
      BaseEntry: po.docEntry,
      BaseLine: l.lineNum,
      Quantity: l.take.reduce((a, t) => a + t.quantity, 0),
    };
    if (l.warehouse) line.WarehouseCode = l.warehouse;
    const kind = tracking.get(l.itemCode);
    if (kind === 'serial') {
      line.SerialNumbers = l.take.map(({ scan }) => dropNulls({
        InternalSerialNumber: scan.serial,
        ManufactureDate: withDates ? scan.manufactureDate : null,
        ExpiryDate: withDates ? scan.expiryDate : null,
        Quantity: 1,
      }));
    } else if (kind === 'batch') {
      const batches = new Map();
      for (const { scan, quantity } of l.take) {
        const b = batches.get(scan.batch);
        if (b) b.Quantity += quantity;
        else batches.set(scan.batch, dropNulls({ BatchNumber: scan.batch, Quantity: quantity, ManufacturingDate: withDates ? scan.manufactureDate : null, ExpiryDate: withDates ? scan.expiryDate : null }));
      }
      line.BatchNumbers = [...batches.values()];
    }
    DocumentLines.push(line);
  }

  const body = dropNulls({
    CardCode: po.cardCode,
    Series: series,
    Comments: comments ?? `Scanned against ${label} ${po.docNum} (RW label scan)`,
    DocumentLines,
  });
  return body;
}

function dropNulls(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== null && v !== undefined && v !== ''));
}
