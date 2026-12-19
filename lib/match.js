// Finds the SAP item for a decoded scan.
//
// Items are matched by GTIN (item barcode or extra barcodes) or by RW part number (vendor
// catalogue number). Part numbers in HEALTHWARE's item master are written several ways
// (8686.414, D8935562, D7305782), so both sides are normalised before comparing.

export function partKey(value) {
  return String(value ?? '').toUpperCase().replace(/[\s.\-/]/g, '');
}

function partKeyVariants(value) {
  const key = partKey(value);
  if (!key) return [];
  // Some items carry a "D" prefix that the label does not print, or the other way round.
  return key.startsWith('D') ? [key, key.slice(1)] : [key, `D${key}`];
}

function gtinKeys(value) {
  const digits = String(value ?? '').trim();
  if (!/^\d{12,14}$/.test(digits)) return [];
  const g14 = digits.padStart(14, '0');
  return [g14, g14.replace(/^0+/, '')];
}

/**
 * items: [{ itemCode, itemName, partNumber, barcodes: [string], serialManaged, batchManaged, active }]
 */
export class ItemIndex {
  constructor(items) {
    this.items = items;
    this.byPart = new Map();
    this.byGtin = new Map();
    for (const item of items) {
      if (item.active === false) continue;
      const key = partKey(item.partNumber);
      if (key.length >= 4) push(this.byPart, key, item);
      for (const bc of item.barcodes ?? []) {
        for (const k of gtinKeys(bc)) push(this.byGtin, k, item);
      }
    }
  }

  get size() { return this.items.length; }

  // Every item whose part number matches with or without the "D" prefix. When this is more
  // than one item (e.g. 8393941 is HWPL21930 and D8393.941 is HWPL22928), pickItem uses the PO.
  findByPart(partNumber) {
    return unique(partKeyVariants(partNumber).flatMap((k) => this.byPart.get(k) ?? []));
  }

  findByGtin(gtin) {
    for (const k of gtinKeys(gtin)) {
      const hits = this.byGtin.get(k);
      if (hits?.length) return unique(hits);
    }
    return [];
  }
}

function push(map, key, item) {
  const list = map.get(key);
  if (list) { if (!list.includes(item)) list.push(item); } else map.set(key, [item]);
}

function unique(list) { return [...new Set(list)]; }

/**
 * Narrows several matching items to the ones open on the order being received or delivered.
 * Returns { item } when exactly one remains, else { error, candidates }.
 */
export function pickItem(hits, openItemCodes, what, docLabel = 'PO') {
  if (hits.length === 0) return { error: `${what} is not on any RW item in SAP`, candidates: [] };
  const onPo = hits.filter((h) => openItemCodes.has(h.itemCode));
  if (onPo.length === 1) return { item: onPo[0] };
  if (onPo.length > 1) {
    return { error: `${what} matches ${onPo.length} items on this ${docLabel}: ${onPo.map((h) => h.itemCode).join(', ')}`, candidates: onPo };
  }
  const codes = hits.map((h) => h.itemCode).join(', ');
  return { error: `${what} is item ${codes}, which has nothing open on this ${docLabel}`, candidates: hits };
}
