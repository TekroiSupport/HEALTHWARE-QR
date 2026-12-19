// End-to-end through the API against the mock Service Layer.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../server.js';
import { loadConfig } from '../lib/config.js';
import { startMockServiceLayer } from './mock-sl.js';
import { labels } from './fixtures.js';

let sl;
let server;
let base;
const quiet = { info() {}, error() {} };

before(async () => {
  sl = await startMockServiceLayer();
  const config = loadConfig({ SL_BASE_URL: sl.url, SL_COMPANY_DB: 'HEALTHWARE_TEST', GRPO_SERIES: '2228' });
  const app = createApp(config, { log: quiet });
  server = http.createServer(app.handle);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.close(); await sl.close(); });

function client() {
  let cookie = '';
  return async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, body: await res.json() };
  };
}

test('wrong SAP password is refused', async () => {
  const call = client();
  const r = await call('POST', '/api/login', { user: 'store1', password: 'nope' });
  assert.equal(r.status, 401);
  assert.match(r.body.error, /SAP login failed/);
});

test('login screen info is public and says it is not the demo', async () => {
  const r = await client()('GET', '/api/info');
  assert.deepEqual(r.body, { company: 'HEALTHWARE_TEST', demo: false });
});

test('API needs a login', async () => {
  const r = await client()('GET', '/api/orders/receive');
  assert.equal(r.status, 401);
});

test('receive PO 9001 by scanning, then save a draft GRPO', async () => {
  const call = client();
  assert.equal((await call('POST', '/api/login', { user: 'store1', password: 'manager' })).status, 200);

  const pos = await call('GET', '/api/orders/receive');
  assert.deepEqual(pos.body.orders.map((p) => p.docNum).sort(), [1249, 9001]);

  const po = await call('GET', '/api/orders/receive/99001');
  assert.equal(po.body.order.lines[0].tracking, 'serial');
  assert.equal(po.body.order.lines[0].partNumber, '8686.414');

  const scans = [];
  let pending = null;
  const scan = async (raw) => {
    const r = await call('POST', '/api/scan', { mode: 'receive', docEntry: 99001, raw, pending, scans });
    assert.equal(r.status, 200);
    if (r.body.status === 'added') { scans.push({ id: String(scans.length), ...r.body.line }); pending = null; }
    if (r.body.status === 'need') pending = r.body.pending;
    if (r.body.status === 'error') pending = null; // as the app does
    return r.body;
  };

  // The example telescope label: its serial is already in SAP, so it is refused.
  let r = await scan(labels.telescopeGs1);
  assert.equal(r.status, 'need'); // GTIN not loaded yet
  r = await scan('8686414');
  assert.equal(r.status, 'error');
  assert.match(r.message, /1101190502 of HWPL20696 is already in SAP/);
  assert.equal(pending, null);

  // A new telescope: 2D code, then the part-number barcode.
  r = await scan(labels.telescopeGs1NewSerial);
  assert.equal(r.need, 'part');
  r = await scan('8686414');
  assert.equal(r.status, 'added');

  // A second telescope from its 1D barcodes only.
  r = await scan('8686414');
  assert.equal(r.need, 'serial');
  r = await scan('1101190888');
  assert.equal(r.status, 'added');

  // Mini Cleanboard USB (non-medical code) and an adapter batch.
  r = await scan(labels.cleanboard);
  assert.equal(r.status, 'added');
  r = await scan('D7305782');
  assert.equal(r.need, 'batch');
  r = await scan('B2026-11');
  assert.equal(r.status, 'added');

  const posted = await call('POST', '/api/save', { mode: 'receive', docEntry: 99001, scans });
  assert.equal(posted.status, 200, JSON.stringify(posted.body));
  assert.equal(posted.body.status, 'posted');
  assert.equal(posted.body.draft, true);

  const sent = sl.posted.at(-1);
  assert.equal(sent.path, 'Drafts');
  assert.equal(sent.body.DocObjectCode, 'oPurchaseDeliveryNotes');
  assert.equal(sent.body.Series, 2228);
  assert.deepEqual(sent.body.DocumentLines.map((l) => [l.BaseLine, l.Quantity]), [[0, 2], [1, 1], [2, 1]]);
  assert.deepEqual(sent.body.DocumentLines[0].SerialNumbers.map((s) => s.InternalSerialNumber), ['1101190777', '1101190888']);
  assert.equal(sent.body.DocumentLines[0].SerialNumbers[0].ManufactureDate, '2026-07-03');
  assert.deepEqual(sent.body.DocumentLines[2].BatchNumbers, [{ BatchNumber: 'B2026-11', Quantity: 1 }]);
});

test('receive refuses a serial already in SAP even if the device sends it', async () => {
  const call = client();
  await call('POST', '/api/login', { user: 'store1', password: 'manager' });
  const r = await call('POST', '/api/save', { mode: 'receive', docEntry: 99001, scans: [{ itemCode: 'HWPL20696', serial: '1101190502', quantity: 1 }] });
  assert.equal(r.body.status, 'error');
  assert.match(r.body.problems.join(), /already in SAP/);
});

test('a PO from another vendor cannot be opened', async () => {
  const call = client();
  await call('POST', '/api/login', { user: 'store1', password: 'manager' });
  const r = await call('GET', '/api/orders/receive/15001');
  assert.equal(r.status, 403);
});

test('deliver SO 9101: serials and batches must be in SAP, expired stock is refused', async () => {
  const call = client();
  await call('POST', '/api/login', { user: 'store1', password: 'manager' });

  const found = await call('GET', '/api/orders/deliver?q=demo');
  assert.deepEqual(found.body.orders.map((o) => o.docNum), [9101]);
  const byNumber = await call('GET', '/api/orders/deliver?q=1668');
  assert.deepEqual(byNumber.body.orders.map((o) => o.cardName), ['International Hospitals Limited']);

  const so = await call('GET', '/api/orders/deliver/99101');
  assert.equal(so.body.order.lines.find((l) => l.itemCode === 'SRV-INSTALL').tracking, 'not-rw');

  const scans = [];
  let pending = null;
  const scan = async (raw) => {
    const r = await call('POST', '/api/scan', { mode: 'deliver', docEntry: 99101, raw, pending, scans });
    if (r.body.status === 'added') { scans.push({ id: String(scans.length), ...r.body.line }); pending = null; }
    if (r.body.status === 'need') pending = r.body.pending;
    if (r.body.status === 'error') pending = null;
    return r.body;
  };

  // A telescope SAP never received is refused; the one in stock is accepted.
  await scan(labels.telescopeGs1NewSerial);
  let r = await scan('8686414');
  assert.equal(r.status, 'error');
  assert.match(r.message, /1101190777 of HWPL20696 is not in SAP/);
  await scan(labels.telescopeGs1);
  r = await scan('8686414');
  assert.equal(r.status, 'added');
  assert.equal(r.line.serial, '1101190502');

  // Expired adapter batch is refused; a batch in SAP is accepted; an unknown batch is refused.
  await scan(labels.expiredBatch);
  r = await scan('D7305782');
  assert.equal(r.status, 'error');
  assert.match(r.message, /expired on 2025-01-31/);
  await scan('D7305782');
  r = await scan('B1999-01');
  assert.match(r.message, /Batch B1999-01 of HWPL22934 is not in SAP/);
  await scan('D7305782');
  r = await scan('B2026-11');
  assert.equal(r.status, 'added');

  // The non-RW line cannot be scanned.
  r = await scan('SRV-INSTALL');
  assert.equal(r.status, 'error');

  const saved = await call('POST', '/api/save', { mode: 'deliver', docEntry: 99101, scans });
  assert.equal(saved.body.status, 'posted', JSON.stringify(saved.body));
  const sent = sl.posted.at(-1);
  assert.equal(sent.path, 'Drafts');
  assert.equal(sent.body.DocObjectCode, 'oDeliveryNotes');
  assert.equal(sent.body.CardCode, 'C07563');
  assert.deepEqual(sent.body.DocumentLines, [
    { BaseType: 17, BaseEntry: 99101, BaseLine: 0, Quantity: 1, WarehouseCode: 'STK-WH', SerialNumbers: [{ InternalSerialNumber: '1101190502', Quantity: 1 }] },
    { BaseType: 17, BaseEntry: 99101, BaseLine: 1, Quantity: 1, WarehouseCode: 'STK-WH', BatchNumbers: [{ BatchNumber: 'B2026-11', Quantity: 1 }] },
  ]);
});

test('deliver SO 1668: an old SAP serial like "34" is accepted after the part number', async () => {
  const call = client();
  await call('POST', '/api/login', { user: 'store1', password: 'manager' });
  const first = await call('POST', '/api/scan', { mode: 'deliver', docEntry: 37706, raw: '8393933', scans: [] });
  assert.equal(first.body.need, 'serial');
  const second = await call('POST', '/api/scan', { mode: 'deliver', docEntry: 37706, raw: '34', pending: first.body.pending, scans: [] });
  assert.equal(second.body.status, 'added');
  assert.equal(second.body.line.itemCode, 'HWPL20421');
});

test('a delivery cannot be saved with a serial SAP does not have', async () => {
  const call = client();
  await call('POST', '/api/login', { user: 'store1', password: 'manager' });
  const r = await call('POST', '/api/save', { mode: 'deliver', docEntry: 37706, scans: [{ itemCode: 'HWPL20421', serial: '999', quantity: 1 }] });
  assert.equal(r.body.status, 'error');
  assert.match(r.body.problems.join(), /Serial 999 of HWPL20421 is not in SAP/);
});

test('static files are served and paths cannot escape public/', async () => {
  const ok = await fetch(`${base}/`);
  assert.equal(ok.status, 200);
  assert.match(await ok.text(), /RW Scan/);
  const bad = await fetch(`${base}/..%2fserver.js`);
  assert.equal(bad.status, 404);
});
