import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../server.js';
import { loadConfig } from '../lib/config.js';
import { decode } from '../lib/decode.js';
import { ItemIndex } from '../lib/match.js';
import { resolveLinkScan, linkState } from '../lib/link.js';
import { startMockServiceLayer } from './mock-sl.js';
import { labels } from './fixtures.js';

const quiet = { info() {}, error() {} };

async function startApp(slOptions = {}) {
  const sl = await startMockServiceLayer(slOptions);
  const app = createApp(loadConfig({ SL_BASE_URL: sl.url, SL_COMPANY_DB: 'HEALTHWARE_TEST' }), { log: quiet });
  const server = http.createServer(app.handle);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, body: await res.json() };
  };
  await call('POST', '/api/login', { user: 'store1', password: 'manager' });
  return { sl, call, close: async () => { server.close(); await sl.close(); } };
}

let env;
before(async () => { env = await startApp(); });
after(async () => { await env.close(); });

test('link an old HWPL20421 unit to its label serial, then deliver it by the label', async () => {
  const { call, sl } = env;
  const whs = 'STK-WH';

  const first = await call('POST', '/api/link/scan', { warehouse: whs, raw: '8393933' });
  assert.equal(first.body.status, 'need');
  assert.equal(first.body.need, 'serial');

  const pick = await call('POST', '/api/link/scan', { warehouse: whs, raw: '1101188001', pending: first.body.pending });
  assert.equal(pick.body.status, 'pick');
  assert.equal(pick.body.stockChecked, true);
  // In stock in STK-WH and unlinked, oldest first; 2-0 has left stock.
  assert.deepEqual(pick.body.candidates.map((c) => c.serialNumber), ['34', '39', '4-3']);

  const target = pick.body.candidates[0];
  const saved = await call('POST', '/api/link/save', { itemCode: 'HWPL20421', absEntry: target.absEntry, labelSerial: '1101188001', manufactureDate: '2026-05-04' });
  assert.equal(saved.body.status, 'saved');
  const row = sl.serials.find((x) => x.SerialNumber === '34');
  assert.equal(row.MfrSerialNo, '1101188001');
  assert.equal(row.ManufactureDate, '2026-05-04');

  // Scanning the same label again says it is linked; 34 is no longer offered.
  const again = await call('POST', '/api/link/scan', { warehouse: whs, raw: '1101188001', pending: first.body.pending });
  assert.equal(again.body.status, 'linked');
  assert.equal(again.body.sapSerial, '34');

  // Delivery: the label serial is delivered as SAP serial 34.
  const d1 = await call('POST', '/api/scan', { mode: 'deliver', docEntry: 37706, raw: '8393933', scans: [] });
  const d2 = await call('POST', '/api/scan', { mode: 'deliver', docEntry: 37706, raw: '1101188001', pending: d1.body.pending, scans: [] });
  assert.equal(d2.body.status, 'added', JSON.stringify(d2.body));
  assert.equal(d2.body.line.serial, '34');
  assert.equal(d2.body.line.labelSerial, '1101188001');
  const dup = await call('POST', '/api/scan', { mode: 'deliver', docEntry: 37706, raw: '1101188001', pending: d1.body.pending, scans: [d2.body.line] });
  assert.equal(dup.body.status, 'error');
  assert.match(dup.body.message, /already scanned/);

  const posted = await call('POST', '/api/save', { mode: 'deliver', docEntry: 37706, scans: [d2.body.line] });
  assert.equal(posted.body.status, 'posted', JSON.stringify(posted.body));
  assert.deepEqual(sl.posted.at(-1).body.DocumentLines[0].SerialNumbers, [{ InternalSerialNumber: '34', Quantity: 1 }]);

  // Undo the link.
  const undo = await call('POST', '/api/link/undo', { absEntry: target.absEntry, labelSerial: '1101188001' });
  assert.equal(undo.body.status, 'undone');
  assert.equal(row.MfrSerialNo, '');
});

test('a label serial SAP already holds needs no link', async () => {
  const r = await env.call('POST', '/api/link/scan', { warehouse: 'STK-WH', raw: labels.telescopeGs1 });
  assert.equal(r.body.status, 'need'); // GTIN not loaded yet
  const r2 = await env.call('POST', '/api/link/scan', { warehouse: 'STK-WH', raw: '8686414', pending: r.body.pending });
  assert.equal(r2.body.status, 'matches');
});

test('an SAP serial that is already linked cannot be linked again', async () => {
  const { call } = env;
  const one = await call('POST', '/api/link/save', { itemCode: 'HWPL20428', absEntry: 9022, labelSerial: '1101177001' });
  assert.equal(one.body.status, 'saved');
  const two = await call('POST', '/api/link/save', { itemCode: 'HWPL20428', absEntry: 9022, labelSerial: '1101177002' });
  assert.equal(two.status, 409);
  assert.match(two.body.error, /already linked to label serial 1101177001/);
  const wrongItem = await call('POST', '/api/link/save', { itemCode: 'HWPL20421', absEntry: 9021, labelSerial: '1101177003' });
  assert.equal(wrongItem.status, 409);
  await call('POST', '/api/link/undo', { absEntry: 9022, labelSerial: '1101177001' });
});

test('without Service Layer SQL queries, every unlinked serial is offered and stock is not checked', async () => {
  const other = await startApp({ sqlQueries: false });
  try {
    const first = await other.call('POST', '/api/link/scan', { warehouse: 'STK-WH', raw: '8393933' });
    const pick = await other.call('POST', '/api/link/scan', { warehouse: 'STK-WH', raw: '1101188009', pending: first.body.pending });
    assert.equal(pick.body.status, 'pick');
    assert.equal(pick.body.stockChecked, false);
    assert.deepEqual(pick.body.candidates.map((c) => c.serialNumber), ['2-0', '34', '39', '4-3']);
  } finally {
    await other.close();
  }
});

test('items that share a part number are offered as a choice', () => {
  const items = [
    { itemCode: 'A1', itemName: 'Scope A', partNumber: '8000.111', barcodes: [], serialManaged: true, active: true },
    { itemCode: 'A2', itemName: 'Scope A (old code)', partNumber: 'D8000111', barcodes: [], serialManaged: true, active: true },
  ];
  const index = new ItemIndex(items);
  const r = resolveLinkScan(decode('(P)8000111(S)5550001'), { index });
  assert.equal(r.status, 'choose');
  assert.deepEqual(r.items.map((i) => i.itemCode), ['A1', 'A2']);
  const chosen = resolveLinkScan({ format: 'plain', text: '' }, { index, pending: r.pending, chooseItem: 'A2' });
  assert.equal(chosen.status, 'ready');
  assert.equal(chosen.item.itemCode, 'A2');
  assert.equal(chosen.labelSerial, '5550001');
});

test('linkState tells matching, linked and unlinked serials apart', () => {
  const rows = [{ serialNumber: '1101190502', mfrSerialNo: '' }, { serialNumber: '34', mfrSerialNo: '1101188001' }];
  assert.equal(linkState(rows, '1101190502').state, 'matches');
  assert.equal(linkState(rows, '1101188001').state, 'linked');
  assert.equal(linkState(rows, '999').state, 'unlinked');
});
