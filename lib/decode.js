// Decodes the codes printed on Richard Wolf labels.
//
// Formats seen on RW labels (see README):
//   GS1 UDI Data Matrix   (01)GTIN (11)made (17)expiry (10)batch | (21)serial
//   RW non-medical code   (P)part number (S)serial  [batch identifier not yet confirmed by RW]
//   1D Code-128           plain text: the part number, or the serial / batch number
//
// decode() never looks anything up in SAP. It only says what the scanned text contains.

export const GS = '\x1d';
const RS = '\x1e';
const EOT = '\x04';

// GS1 application identifiers used by Richard Wolf, per RW Quality Engineering.
const GS1_FIXED = { '01': 14, '11': 6, '17': 6 };
const GS1_VARIABLE = { '10': 20, '21': 20 };

// Symbology identifiers a scanner may put in front of the data.
const SYMBOLOGY_PREFIXES = [']d2', ']C1', ']Q3', ']e0'];

export class DecodeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DecodeError';
  }
}

export function gtinCheckDigitOk(gtin) {
  if (!/^\d{8,14}$/.test(gtin)) return false;
  const digits = [...gtin].map(Number);
  const check = digits.pop();
  let sum = 0;
  digits.reverse().forEach((d, i) => { sum += d * (i % 2 === 0 ? 3 : 1); });
  return (10 - (sum % 10)) % 10 === check;
}

// GS1 YYMMDD -> ISO date. DD = 00 means the last day of the month.
export function gs1Date(yymmdd) {
  if (!/^\d{6}$/.test(yymmdd)) throw new DecodeError(`Date "${yymmdd}" is not YYMMDD`);
  const y = 2000 + Number(yymmdd.slice(0, 2));
  const m = Number(yymmdd.slice(2, 4));
  let d = Number(yymmdd.slice(4, 6));
  if (m < 1 || m > 12) throw new DecodeError(`Date "${yymmdd}" has month ${m}`);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (d === 0) d = last;
  if (d > last) throw new DecodeError(`Date "${yymmdd}" has day ${d}`);
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// Removes scanner prefixes and turns any configured separator stand-ins into GS.
export function normaliseRaw(raw, gsAliases = []) {
  let s = String(raw ?? '').replace(/[\r\n]+$/g, '').trim();
  for (const p of SYMBOLOGY_PREFIXES) {
    if (s.startsWith(p)) { s = s.slice(p.length); break; }
  }
  for (const alias of gsAliases) {
    if (alias) s = s.split(alias).join(GS);
  }
  return s;
}

function parseGs1Element(s) {
  const out = {};
  let i = 0;
  while (i < s.length) {
    if (s[i] === GS) { i += 1; continue; }
    const ai = s.slice(i, i + 2);
    i += 2;
    if (ai in GS1_FIXED) {
      const len = GS1_FIXED[ai];
      const value = s.slice(i, i + len);
      if (value.length !== len || !/^\d+$/.test(value)) {
        throw new DecodeError(`GS1 field (${ai}) should be ${len} digits`);
      }
      out[ai] = value;
      i += len;
    } else if (ai in GS1_VARIABLE) {
      let j = s.indexOf(GS, i);
      if (j < 0) j = s.length;
      const value = s.slice(i, j);
      if (!value || value.length > GS1_VARIABLE[ai]) {
        throw new DecodeError(`GS1 field (${ai}) is empty or longer than ${GS1_VARIABLE[ai]}`);
      }
      out[ai] = value;
      i = j;
    } else {
      throw new DecodeError(`Unknown GS1 identifier (${ai})`);
    }
  }
  return out;
}

function gs1ToResult(fields, raw) {
  if (!fields['01']) throw new DecodeError('GS1 code has no GTIN (01)');
  if (!gtinCheckDigitOk(fields['01'])) {
    throw new DecodeError(`GTIN ${fields['01']} fails its check digit: rescan or check the label`);
  }
  if (fields['10'] && fields['21']) {
    throw new DecodeError('Code has both a batch (10) and a serial (21); RW labels carry one');
  }
  return {
    format: 'gs1',
    raw,
    gtin: fields['01'],
    gtin13: fields['01'].replace(/^0/, ''),
    serial: fields['21'] ?? null,
    batch: fields['10'] ?? null,
    manufactureDate: fields['11'] ? gs1Date(fields['11']) : null,
    expiryDate: fields['17'] ? gs1Date(fields['17']) : null,
  };
}

// ANSI MH10.8.2 data identifiers RW may use in its part-number code.
// P = part number, S = serial. 1T/T for batch and Q for quantity are not confirmed by RW yet.
const PS_IDENTIFIERS = ['1T', 'P', 'S', 'T', 'Q'];

function psFieldsToResult(fields, raw) {
  if (!fields.P) throw new DecodeError('Part-number code has no part number (P)');
  return {
    format: 'rw-part',
    raw,
    partNumber: fields.P,
    serial: fields.S ?? null,
    batch: fields['1T'] ?? fields.T ?? null,
    quantity: fields.Q ? Number(fields.Q) : null,
    manufactureDate: null,
    expiryDate: null,
  };
}

function parsePsSeparated(parts) {
  const fields = {};
  for (const part of parts) {
    const di = PS_IDENTIFIERS.find((d) => part.startsWith(d));
    if (!di) throw new DecodeError(`Unknown field "${part.slice(0, 3)}" in part-number code`);
    fields[di] = part.slice(di.length);
  }
  return fields;
}

// A part-number code whose separators the scanner dropped, e.g. "[)>06P103823S123456789".
// Returns every way it could split; the caller keeps the one whose part number exists in SAP.
function psCandidates(body, raw) {
  if (!body.startsWith('P')) throw new DecodeError('Part-number code does not start with P');
  const rest = body.slice(1);
  const candidates = [{ format: 'rw-part', raw, partNumber: rest, serial: null, batch: null, quantity: null, manufactureDate: null, expiryDate: null }];
  for (let i = 1; i < rest.length - 1; i += 1) {
    if (rest[i] === 'S') {
      candidates.push({ format: 'rw-part', raw, partNumber: rest.slice(0, i), serial: rest.slice(i + 1), batch: null, quantity: null, manufactureDate: null, expiryDate: null });
    }
  }
  return candidates;
}

/**
 * Decodes one scan.
 * Returns { format: 'gs1' | 'rw-part' | 'plain', ... } or, for a part-number code without
 * separators, { format: 'rw-part-ambiguous', candidates: [...] }.
 * Throws DecodeError for a code that is recognised but broken.
 */
export function decode(raw, { gsAliases = [] } = {}) {
  const s = normaliseRaw(raw, gsAliases);
  if (!s) throw new DecodeError('Nothing was scanned');

  // Printed (human-readable) forms, typed by hand from a damaged label.
  if (/^\(01\)/.test(s)) {
    const fields = {};
    for (const [, ai, value] of s.matchAll(/\((\d{2})\)([^(]*)/g)) fields[ai] = value.trim();
    for (const ai of Object.keys(fields)) {
      if (!(ai in GS1_FIXED) && !(ai in GS1_VARIABLE)) throw new DecodeError(`Unknown GS1 identifier (${ai})`);
    }
    return gs1ToResult(fields, s);
  }
  if (/^\(P\)/i.test(s)) {
    const fields = {};
    for (const [, di, value] of s.matchAll(/\((1T|P|S|T|Q)\)([^(]*)/gi)) fields[di.toUpperCase()] = value.trim();
    return psFieldsToResult(fields, s);
  }

  // ISO 15434 envelope used by the part-number code: [)> RS 06 GS P... GS S... RS EOT
  if (s.startsWith('[)>')) {
    let body = s.slice(3).replace(new RegExp(`[${RS}${EOT}]`, 'g'), GS);
    body = body.replace(new RegExp(`^${GS}*06`), '');
    const parts = body.split(GS).filter(Boolean);
    if (parts.length > 1) return psFieldsToResult(parsePsSeparated(parts), s);
    return { format: 'rw-part-ambiguous', raw: s, candidates: psCandidates(parts[0] ?? '', s) };
  }
  if (s.startsWith('P') && s.includes(GS)) {
    return psFieldsToResult(parsePsSeparated(s.split(GS).filter(Boolean)), s);
  }

  // GS1 element string: starts with (01) GTIN, 14 digits, and longer than a bare number.
  if (/^01\d{14}/.test(s) && s.length > 16) {
    return gs1ToResult(parseGs1Element(s), s);
  }
  if (/^01\d{14}$/.test(s) && gtinCheckDigitOk(s.slice(2))) {
    return gs1ToResult({ '01': s.slice(2) }, s);
  }

  // Anything else is a 1D barcode: a part number, or a serial / batch number.
  if (s.includes(GS)) throw new DecodeError('Code not recognised');
  return { format: 'plain', raw: s, text: s };
}
