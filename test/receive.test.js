import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decode } from '../lib/decode.js';
import { ItemIndex, partKey } from '../lib/match.js';
import { resolveScan, buildGrpo, buildDocument, checkScans } from '../lib/receive.js';
import { slItems, slPurchaseOrders, slSalesOrders, labels } from './fixtures.js';

const toItem = (r) => ({
  itemCode: r.ItemCode,
  itemName: r.ItemName,
  partNumber: r.SupplierCatalogNo,
  barcodes: [r.BarCode],
  serialManaged: r.ManageSerialNumbers === 'tYES',
  batchManaged: r.ManageBatchNumbers === 'tYES',
  active: true,
});
const toPo = (r) => ({
  docEntry: r.DocEntry,
  docNum: r.DocNum,
  cardCode: r.CardCode,
  lines: r.DocumentLines.map((l) => ({ lineNum: l.LineNum, itemCode: l.ItemCode, itemName: l.ItemDescription, openQty: l.RemainingOpenQuantity, warehouse: l.WarehouseCode })),
});

const items = slItems.map(toItem);
const index = new ItemIndex(items);
// Once RW's GTIN list is loaded, the telescope's barcode is its GTIN.
const indexWithGtin = new ItemIndex(items.map((i) => (i.itemCode === 'HWPL20696' ? { ...i, barcodes: ['4055207019832'] } : i)));
const demoPo = toPo(slPurchaseOrders[1]);
const realPo = toPo(slPurchaseOrders[0]);

const scan = (raw, ctx) => resolveScan(decode(raw), { index, po: demoPo, scans: [], ...ctx });

test('part numbers match however they are written', () => {
  assert.equal(partKey('8686.414'), '8686414');
  assert.deepEqual(index.findByPart('8686414').map((i) => i.itemCode), ['HWPL20696']);
  assert.deepEqual(index.findByPart('D8686414').map((i) => i.itemCode), ['HWPL20696']);
  assert.deepEqual(index.findByPart('8393941').map((i) => i.itemCode).sort(), ['HWPL21930', 'HWPL22928']);
});

test('GS1 scan with GTIN loaded adds the telescope with serial and date', () => {
  const r = resolveScan(decode(labels.telescopeGs1NewSerial), { index: indexWithGtin, po: demoPo, scans: [] });
  assert.equal(r.status, 'added');
  assert.equal(r.line.itemCode, 'HWPL20696');
  assert.equal(r.line.serial, '1101190777');
  assert.equal(r.line.manufactureDate, '2026-07-03');
});

test('GS1 scan before GTINs are loaded asks for the part-number barcode, then completes', () => {
  const first = scan(labels.telescopeGs1NewSerial);
  assert.equal(first.status, 'need');
  assert.equal(first.need, 'part');
  assert.match(first.message, /not loaded in SAP yet/);
  const second = scan('8686414', { pending: first.pending });
  assert.equal(second.status, 'added');
  assert.equal(second.line.itemCode, 'HWPL20696');
  assert.equal(second.line.serial, '1101190777');
  assert.equal(second.line.manufactureDate, '2026-07-03');
  assert.equal(second.line.source, 'gs1+1d');
});

test('1D part number then 1D serial', () => {
  const first = scan('8686414');
  assert.equal(first.status, 'need');
  assert.equal(first.need, 'serial');
  const second = scan('1101190999', { pending: first.pending });
  assert.equal(second.status, 'added');
  assert.equal(second.line.serial, '1101190999');
});

test('same serial twice is refused', () => {
  const a = resolveScan(decode(labels.telescopeGs1NewSerial), { index: indexWithGtin, po: demoPo, scans: [] });
  const b = resolveScan(decode(labels.telescopeGs1NewSerial), { index: indexWithGtin, po: demoPo, scans: [a.line] });
  assert.equal(b.status, 'error');
  assert.match(b.message, /already scanned/);
});

test('more than the PO has open is refused', () => {
  const lines = [1, 2, 3].map((n) => ({ itemCode: 'HWPL20696', serial: `S${n}`, quantity: 1 }));
  const r = resolveScan(decode('010405520701983221S4'), { index: indexWithGtin, po: demoPo, scans: lines });
  assert.equal(r.status, 'error');
  assert.match(r.message, /3 open, 3 already scanned/);
});

test('non-medical code for an item that is not serial-managed is added with a warning', () => {
  const r = scan(labels.cleanboard);
  assert.equal(r.status, 'added');
  assert.equal(r.line.itemCode, 'HWPL21350');
  assert.equal(r.line.serial, null);
  assert.match(r.warnings[0], /not serial- or batch-managed/);
});

test('non-medical code without separators uses the PO to split it', () => {
  const r = scan(labels.cleanboardNoSeparators);
  assert.equal(r.status, 'added');
  assert.equal(r.line.itemCode, 'HWPL21350');
});

test('duplicate part number D7305782 resolves to the item on the PO', () => {
  const first = scan('D7305782');
  assert.equal(first.status, 'need');
  assert.equal(first.pending.item.itemCode, 'HWPL22934');
  assert.equal(first.need, 'batch');
  const second = scan('B2026-11', { pending: first.pending });
  assert.equal(second.line.batch, 'B2026-11');
});

test('8393941 resolves to HWPL21930 on the real PO 1249', () => {
  const r = resolveScan(decode('8393941'), { index, po: realPo, scans: [] });
  assert.equal(r.status, 'added');
  assert.equal(r.line.itemCode, 'HWPL21930');
});

test('an item not on the PO is refused with its item code', () => {
  const r = scan('83921817');
  assert.equal(r.status, 'error');
  assert.match(r.message, /HWPL21294, which has nothing open on this PO/);
});

test('an unknown 1D code explains what to do', () => {
  const r = scan('1101190502');
  assert.equal(r.status, 'error');
  assert.match(r.message, /scan the part number first/);
});

test('builds a GRPO copied from the PO with serials spread over the PO lines', () => {
  const scans = [
    { itemCode: 'HWPL20696', serial: 'A1', manufactureDate: '2026-07-03', quantity: 1 },
    { itemCode: 'HWPL20696', serial: 'A2', manufactureDate: '2026-07-04', quantity: 1 },
    { itemCode: 'HWPL20696', serial: 'A3', quantity: 1 },
    { itemCode: 'HWPL21350', quantity: 1 },
    { itemCode: 'HWPL22934', batch: 'B1', quantity: 2 },
    { itemCode: 'HWPL22934', batch: 'B1', quantity: 1 },
    { itemCode: 'HWPL22934', batch: 'B2', quantity: 2, expiryDate: '2028-01-31' },
  ];
  assert.deepEqual(checkScans(scans, { index, po: demoPo }), []);
  const body = buildGrpo(demoPo, scans, { index, series: 2228 });
  assert.equal(body.CardCode, 'V00276');
  assert.equal(body.Series, 2228);
  assert.deepEqual(body.DocumentLines, [
    { BaseType: 22, BaseEntry: 99001, BaseLine: 0, Quantity: 2, WarehouseCode: 'STK-WH', SerialNumbers: [
      { InternalSerialNumber: 'A1', ManufactureDate: '2026-07-03', Quantity: 1 },
      { InternalSerialNumber: 'A2', ManufactureDate: '2026-07-04', Quantity: 1 },
    ] },
    { BaseType: 22, BaseEntry: 99001, BaseLine: 1, Quantity: 1, WarehouseCode: 'STK-WH' },
    { BaseType: 22, BaseEntry: 99001, BaseLine: 2, Quantity: 5, WarehouseCode: 'STK-WH', BatchNumbers: [
      { BatchNumber: 'B1', Quantity: 3 },
      { BatchNumber: 'B2', Quantity: 2, ExpiryDate: '2028-01-31' },
    ] },
    { BaseType: 22, BaseEntry: 99001, BaseLine: 3, Quantity: 1, WarehouseCode: 'DEMO-HYD', SerialNumbers: [
      { InternalSerialNumber: 'A3', Quantity: 1 },
    ] },
  ]);
});

test('checkScans catches tampered or stale scan lists', () => {
  const problems = checkScans([
    { itemCode: 'HWPL20696', serial: 'X', quantity: 1 },
    { itemCode: 'HWPL20696', serial: 'X', quantity: 1 },
    { itemCode: 'HWPL20696', quantity: 1 },
    { itemCode: 'HWPL21294', quantity: 1 },
    { itemCode: 'NOPE', quantity: 1 },
  ], { index, po: demoPo });
  assert.ok(problems.some((p) => /scanned twice/.test(p)));
  assert.ok(problems.some((p) => /needs a serial/.test(p)));
  assert.ok(problems.some((p) => /HWPL21294 is not on PO 9001/.test(p)));
  assert.ok(problems.some((p) => /NOPE is not an RW item/.test(p)));
});

const demoSo = toPo(slSalesOrders[1]);

test('delivery: expired label is refused, dates are not sent to SAP', () => {
  const pending = resolveScan(decode(labels.expiredBatch), { index, po: demoSo, mode: 'deliver', today: '2026-12-19' }).pending;
  const r = resolveScan(decode('D7305782'), { index, po: demoSo, pending, mode: 'deliver', today: '2026-12-19' });
  assert.equal(r.status, 'error');
  assert.match(r.message, /expired on 2025-01-31/);

  const body = buildDocument(demoSo, [{ itemCode: 'HWPL20696', serial: '1101190502', manufactureDate: '2026-07-03', quantity: 1 }], { index, mode: 'deliver', series: 2215 });
  assert.equal(body.Series, 2215);
  assert.match(body.Comments, /SO 9101/);
  assert.deepEqual(body.DocumentLines[0], { BaseType: 17, BaseEntry: 99101, BaseLine: 0, Quantity: 1, WarehouseCode: 'STK-WH', SerialNumbers: [{ InternalSerialNumber: '1101190502', Quantity: 1 }] });
});

test('delivery: messages speak of the SO', () => {
  const r = resolveScan(decode('83921817'), { index, po: demoSo, mode: 'deliver' });
  assert.match(r.message, /nothing open on this SO/);
  const over = resolveScan(decode('103823'), { index, po: demoSo, mode: 'deliver', scans: [{ itemCode: 'HWPL21350', quantity: 1 }] });
  assert.match(over.message, /SO has 1 open, 1 already scanned/);
});
