// A stand-in for the SAP Business One Service Layer, enough for this app's calls.
// Used by the tests and by `npm run demo`. It is not SAP: it does not post stock.

import http from 'node:http';
import { slItems, slPurchaseOrders, slSalesOrders, slSerials, slBatches, slWarehouses } from './fixtures.js';

export function startMockServiceLayer({ port = 0, items = slItems, purchaseOrders = slPurchaseOrders, salesOrders = slSalesOrders, serials: serialsIn = slSerials, batches = slBatches, sqlQueries = true } = {}) {
  // A copy, so links written in one test or demo run do not leak into the next.
  const serials = serialsIn.map((x) => ({ ...x }));
  const queries = new Map();
  const posted = [];
  const sessions = new Set();
  let nextDoc = 500;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://sl');
    const p = url.pathname.replace(/^\/b1s\/v1\//, '');
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    const fail = (status, message) => send(status, { error: { code: -1, message: { lang: 'en-us', value: message } } });
    let body = '';
    for await (const c of req) body += c;

    if (req.method === 'POST' && p === 'Login') {
      const b = JSON.parse(body);
      if (b.Password !== 'manager' || !b.UserName) return fail(401, 'Fail to get DB Credentials info');
      const sid = `s${Math.random().toString(36).slice(2)}`;
      sessions.add(sid);
      res.setHeader('Set-Cookie', [`B1SESSION=${sid}; path=/b1s; HttpOnly`, 'ROUTEID=.node1; path=/b1s']);
      return send(200, { SessionId: sid, Version: '1000270', SessionTimeout: 30 });
    }
    const sid = /B1SESSION=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
    if (!sid || !sessions.has(sid)) return fail(401, 'Invalid session or session already timeout.');
    if (req.method === 'POST' && p === 'Logout') { sessions.delete(sid); return send(204); }

    if (req.method === 'GET' && p === 'Items') {
      const page = Number(url.searchParams.get('$skip') ?? 0);
      const size = 5; // small pages, so paging is exercised
      const value = items.slice(page, page + size);
      const more = page + size < items.length;
      const next = new URLSearchParams(url.searchParams);
      next.set('$skip', String(page + size));
      return send(200, { value, ...(more ? { 'odata.nextLink': `/b1s/v1/Items?${next}` } : {}) });
    }

    if (req.method === 'GET' && p === 'PurchaseOrders') {
      const filter = url.searchParams.get('$filter') ?? '';
      const vendors = [...filter.matchAll(/CardCode eq '([^']+)'/g)].map((m) => m[1]);
      const value = purchaseOrders
        .filter((po) => po.DocumentStatus === 'bost_Open' && (!vendors.length || vendors.includes(po.CardCode)))
        .map(({ DocumentLines, ...head }) => head);
      return send(200, { value });
    }
    const poMatch = /^PurchaseOrders\((\d+)\)$/.exec(p);
    if (req.method === 'GET' && poMatch) {
      const po = purchaseOrders.find((x) => x.DocEntry === Number(poMatch[1]));
      return po ? send(200, po) : fail(404, 'No matching records found (ODBC -2028)');
    }

    if (req.method === 'GET' && p === 'Orders') {
      const filter = url.searchParams.get('$filter') ?? '';
      const num = /DocNum eq (\d+)/.exec(filter)?.[1];
      const name = /contains\(CardName, '([^']*)'\)/.exec(filter)?.[1]?.toLowerCase();
      const value = salesOrders
        .filter((o) => o.DocumentStatus === 'bost_Open')
        .filter((o) => !num || o.DocNum === Number(num))
        .filter((o) => !name || o.CardName.toLowerCase().includes(name))
        .map(({ DocumentLines, ...h }) => h);
      return send(200, { value });
    }
    const soMatch = /^Orders\((\d+)\)$/.exec(p);
    if (req.method === 'GET' && soMatch) {
      const so = salesOrders.find((x) => x.DocEntry === Number(soMatch[1]));
      return so ? send(200, so) : fail(404, 'No matching records found (ODBC -2028)');
    }

    if (req.method === 'GET' && p === 'BatchNumberDetails') {
      const filter = url.searchParams.get('$filter') ?? '';
      const itemCode = /ItemCode eq '([^']+)'/.exec(filter)?.[1];
      const wanted = [...filter.matchAll(/Batch eq '([^']+)'/g)].map((m) => m[1]);
      return send(200, { value: batches.filter((b) => b.ItemCode === itemCode && wanted.includes(b.Batch)) });
    }

    if (req.method === 'GET' && p === 'SerialNumberDetails') {
      const filter = url.searchParams.get('$filter') ?? '';
      const itemCode = /ItemCode eq '([^']+)'/.exec(filter)?.[1];
      const mine = serials.filter((x) => x.ItemCode === itemCode);
      if (/MfrSerialNo eq null/.test(filter)) {
        return send(200, { value: mine.filter((x) => !x.MfrSerialNo).sort((a, b) => a.AdmissionDate.localeCompare(b.AdmissionDate) || a.DocEntry - b.DocEntry) });
      }
      const bySerial = [...filter.matchAll(/(?<!Mfr)SerialNumber eq '([^']*)'/g)].map((m) => m[1]);
      const byMfr = [...filter.matchAll(/MfrSerialNo eq '([^']*)'/g)].map((m) => m[1]);
      return send(200, { value: mine.filter((x) => bySerial.includes(x.SerialNumber) || (x.MfrSerialNo && byMfr.includes(x.MfrSerialNo))) });
    }
    const snMatch = /^SerialNumberDetails\((\d+)\)$/.exec(p);
    if (snMatch) {
      const sn = serials.find((x) => x.DocEntry === Number(snMatch[1]));
      if (!sn) return fail(404, 'No matching records found (ODBC -2028)');
      if (req.method === 'GET') return send(200, sn);
      if (req.method === 'PATCH') {
        const b = JSON.parse(body);
        if ('MfrSerialNo' in b) sn.MfrSerialNo = b.MfrSerialNo;
        if ('ManufactureDate' in b) sn.ManufactureDate = b.ManufactureDate;
        return send(204);
      }
    }

    if (req.method === 'GET' && p === 'Warehouses') return send(200, { value: slWarehouses });

    if (req.method === 'POST' && p === 'SQLQueries') {
      if (!sqlQueries) return fail(404, 'Unrecognized resource path.');
      const q = JSON.parse(body);
      if (queries.has(q.SqlCode)) return fail(400, 'This entry already exists in the following tables (OSQL)');
      queries.set(q.SqlCode, q);
      return send(201, q);
    }
    const sqlMatch = /^SQLQueries\('([^']+)'\)\/List$/.exec(p);
    if (req.method === 'POST' && sqlMatch) {
      if (!queries.has(sqlMatch[1])) return fail(404, 'No matching records found');
      const params = JSON.parse(body).ParamList ?? '';
      const item = /item='([^']*)'/.exec(params)?.[1];
      const whs = /whs='([^']*)'/.exec(params)?.[1];
      const value = serials
        .filter((x) => x.ItemCode === item && x.WhsCode === whs && x.InStock && !x.MfrSerialNo)
        .sort((a, b) => a.AdmissionDate.localeCompare(b.AdmissionDate) || a.DocEntry - b.DocEntry)
        .map((x) => ({ AbsEntry: x.DocEntry, DistNumber: x.SerialNumber, InDate: x.AdmissionDate }));
      return send(200, { value });
    }

    if (req.method === 'POST' && ['Drafts', 'PurchaseDeliveryNotes', 'DeliveryNotes'].includes(p)) {
      const doc = JSON.parse(body);
      for (const l of doc.DocumentLines ?? []) {
        const base = l.BaseType === 17 ? salesOrders : purchaseOrders;
        const o = base.find((x) => x.DocEntry === l.BaseEntry);
        const bl = o?.DocumentLines.find((x) => x.LineNum === l.BaseLine);
        if (!bl) return fail(400, `Base document line not found (${l.BaseEntry}/${l.BaseLine})`);
        if (l.Quantity > bl.RemainingOpenQuantity) return fail(400, 'Quantity exceeds open quantity');
        // Like SAP, a delivery can only pick serials that exist for the item.
        if (l.BaseType === 17) {
          for (const sn of l.SerialNumbers ?? []) {
            if (!serials.some((x) => x.ItemCode === bl.ItemCode && x.SerialNumber === sn.InternalSerialNumber)) {
              return fail(400, `Serial number "${sn.InternalSerialNumber}" not found for item ${bl.ItemCode}`);
            }
          }
        }
      }
      nextDoc += 1;
      posted.push({ path: p, body: doc, docNum: nextDoc });
      return send(201, { DocEntry: nextDoc, DocNum: nextDoc, ...doc });
    }

    return fail(404, `Mock Service Layer has no ${req.method} ${p}`);
  });

  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      const { port: actual } = server.address();
      resolve({ url: `http://127.0.0.1:${actual}/b1s/v1`, posted, serials, close: () => new Promise((r) => server.close(r)) });
    });
  });
}
