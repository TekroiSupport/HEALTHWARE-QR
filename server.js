// RW label scanning for HEALTHWARE: receive Richard Wolf stock against a PO by scanning labels.
// Plain Node (no packages). Serves the app in public/ and a small JSON API that talks to
// the SAP Business One Service Layer on the user's behalf.

import http from 'node:http';
import https from 'node:https';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { decode, DecodeError } from './lib/decode.js';
import { ItemIndex } from './lib/match.js';
import { resolveScan, checkScans, buildDocument, MODES } from './lib/receive.js';
import { ServiceLayer, ServiceLayerError } from './lib/sl.js';
import { loadConfig } from './lib/config.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(here, 'public');

export function createApp(config, { fetchImpl = fetch, log = console } = {}) {
  const sessions = new Map(); // sid -> { sl, lastSeen, orders: Map('mode:docEntry' -> { order, at }) }
  let itemCache = { index: null, at: 0, loading: null };

  const SESSION_IDLE_MS = 8 * 60 * 60 * 1000;
  const ITEM_TTL_MS = config.itemCacheMinutes * 60 * 1000;
  const ORDER_TTL_MS = 60 * 1000;

  setInterval(() => {
    const now = Date.now();
    for (const [sid, s] of sessions) {
      if (now - s.lastSeen > SESSION_IDLE_MS) { s.sl.logout(); sessions.delete(sid); }
    }
  }, 10 * 60 * 1000).unref();

  async function items(sl, { force = false } = {}) {
    const fresh = itemCache.index && Date.now() - itemCache.at < ITEM_TTL_MS;
    if (fresh && !force) return itemCache.index;
    if (!itemCache.loading) {
      itemCache.loading = sl.rwItems(config.itemGroups)
        .then((list) => { itemCache = { index: new ItemIndex(list), at: Date.now(), loading: null }; return itemCache.index; })
        .catch((e) => { itemCache.loading = null; throw e; });
    }
    return itemCache.loading;
  }

  // The order being worked on: a Richard Wolf PO to receive, or a sales order to deliver.
  async function order(session, mode, docEntry, { fresh = false } = {}) {
    const key = `${mode}:${docEntry}`;
    const hit = session.orders.get(key);
    if (hit && !fresh && Date.now() - hit.at < ORDER_TTL_MS) return hit.order;
    const o = mode === 'deliver' ? await session.sl.salesOrder(docEntry) : await session.sl.purchaseOrder(docEntry);
    const label = MODES[mode].label;
    if (mode === 'receive' && !config.vendorCodes.includes(o.cardCode)) {
      throw new HttpError(403, `PO ${o.docNum} is not from Richard Wolf (${o.cardCode})`);
    }
    if (!o.open) throw new HttpError(409, `${label} ${o.docNum} is closed`);
    session.orders.set(key, { order: o, at: Date.now() });
    return o;
  }

  function modeOf(value) {
    if (value === 'receive' || value === 'deliver') return value;
    throw new HttpError(400, 'mode must be receive or deliver');
  }

  // Serials and batches: new to SAP when receiving, already in SAP when delivering.
  async function trackingProblems(sl, mode, scans) {
    const problems = [];
    const byItem = (key) => {
      const m = new Map();
      for (const s of scans) if (s[key]) m.set(s.itemCode, [...new Set([...(m.get(s.itemCode) ?? []), s[key]])]);
      return m;
    };
    for (const [code, serials] of byItem('serial')) {
      const known = new Set(await sl.knownSerials(code, serials));
      for (const serial of serials) {
        if (mode === 'receive' && known.has(serial)) problems.push(`Serial ${serial} of ${code} is already in SAP`);
        if (mode === 'deliver' && !known.has(serial)) problems.push(notInSap('Serial', serial, code));
      }
    }
    if (mode === 'deliver') {
      for (const [code, batches] of byItem('batch')) {
        const known = new Set(await sl.knownBatches(code, batches));
        for (const batch of batches) if (!known.has(batch)) problems.push(notInSap('Batch', batch, code));
      }
    }
    return problems;
  }

  const routes = {
    'POST /api/login': async (req, res, body) => {
      const user = String(body.user ?? '').trim();
      const password = String(body.password ?? '');
      if (!user || !password) throw new HttpError(400, 'Enter your SAP user name and password');
      const sl = new ServiceLayer({ baseUrl: config.slBaseUrl, companyDb: config.companyDb, fetchImpl });
      try {
        await sl.login(user, password);
      } catch (e) {
        if (e instanceof ServiceLayerError && e.status < 500) throw new HttpError(401, 'SAP login failed: check user name and password');
        throw e;
      }
      const sid = randomBytes(24).toString('base64url');
      sessions.set(sid, { sl, lastSeen: Date.now(), orders: new Map() });
      res.setHeader('Set-Cookie', `rwscan=${sid}; HttpOnly; SameSite=Strict; Path=/${config.tls ? '; Secure' : ''}`);
      log.info?.(`login ${user}`);
      return { user, company: config.companyDb };
    },

    'POST /api/logout': async (req, res, body, session, sid) => {
      if (session) { await session.sl.logout(); sessions.delete(sid); }
      res.setHeader('Set-Cookie', 'rwscan=; Max-Age=0; Path=/');
      return { ok: true };
    },

    // Public: what the login screen shows before anyone logs in.
    'GET /api/info': async () => ({ company: config.companyDb, demo: Boolean(config.demo) }),

    'GET /api/me': async (req, res, body, session) => {
      need(session);
      return { user: session.sl.userName, company: config.companyDb, postAs: config.postAsDraft ? 'draft' : 'document' };
    },

    'GET /api/orders/:mode': async (req, res, body, session, sid, [mode], url) => {
      need(session);
      if (modeOf(mode) === 'receive') return { orders: await session.sl.openPurchaseOrders(config.vendorCodes) };
      return { orders: await session.sl.openSalesOrders(url.searchParams.get('q') ?? '') };
    },

    'GET /api/orders/:mode/:id': async (req, res, body, session, sid, [mode, id]) => {
      need(session);
      const o = await order(session, modeOf(mode), Number(id), { fresh: true });
      const index = await items(session.sl);
      const byCode = new Map(index.items.map((i) => [i.itemCode, i]));
      return {
        order: {
          ...o,
          lines: o.lines.map((l) => {
            const it = byCode.get(l.itemCode);
            return { ...l, partNumber: it?.partNumber ?? null, tracking: it ? (it.serialManaged ? 'serial' : it.batchManaged ? 'batch' : 'none') : 'not-rw' };
          }),
        },
      };
    },

    'POST /api/scan': async (req, res, body, session) => {
      need(session);
      const mode = modeOf(body.mode ?? 'receive');
      const o = await order(session, mode, Number(body.docEntry));
      const index = await items(session.sl);
      let decoded;
      try {
        decoded = decode(body.raw, { gsAliases: config.gsAliases });
      } catch (e) {
        if (e instanceof DecodeError) return { status: 'error', message: e.message };
        throw e;
      }
      const result = resolveScan(decoded, { index, po: o, scans: arr(body.scans), pending: body.pending ?? null, mode, today: today() });
      if (result.status === 'added') {
        const [problem] = await trackingProblems(session.sl, mode, [result.line]);
        if (problem) return { status: 'error', message: problem };
      }
      return { ...result, decoded: summary(decoded) };
    },

    'POST /api/save': async (req, res, body, session) => {
      need(session);
      const mode = modeOf(body.mode ?? 'receive');
      const scans = arr(body.scans);
      if (!scans.length) throw new HttpError(400, 'Nothing scanned');
      const o = await order(session, mode, Number(body.docEntry), { fresh: true });
      const index = await items(session.sl);
      const problems = [...checkScans(scans, { index, po: o, mode }), ...await trackingProblems(session.sl, mode, scans)];
      if (problems.length) return { status: 'error', problems };

      const series = mode === 'deliver' ? config.deliverySeries : config.grpoSeries;
      const doc = buildDocument(o, scans, { index, mode, series, comments: body.comments || null });
      const created = mode === 'deliver'
        ? await session.sl.createDelivery(doc, { asDraft: config.postAsDraft })
        : await session.sl.createGoodsReceiptPo(doc, { asDraft: config.postAsDraft });
      session.orders.delete(`${mode}:${o.docEntry}`);
      const kind = mode === 'deliver' ? 'Delivery' : 'GRPO';
      log.info?.(`${session.sl.userName} ${created.draft ? 'draft ' : ''}${kind} ${created.docNum} from ${MODES[mode].label} ${o.docNum}, ${scans.length} scans`);
      return { status: 'posted', mode, ...created, orderDocNum: o.docNum, lines: doc.DocumentLines.length };
    },

    'POST /api/items/refresh': async (req, res, body, session) => {
      need(session);
      const index = await items(session.sl, { force: true });
      return { items: index.size };
    },
  };

  async function handle(req, res) {
    const url = new URL(req.url, 'http://local');
    const sid = /(?:^|;\s*)rwscan=([^;]+)/.exec(req.headers.cookie ?? '')?.[1] ?? null;
    const session = sid ? sessions.get(sid) ?? null : null;
    if (session) session.lastSeen = Date.now();

    if (!url.pathname.startsWith('/api/')) return serveStatic(url.pathname, res);

    let handler = null;
    let param = null;
    for (const [key, fn] of Object.entries(routes)) {
      const [method, pattern] = key.split(' ');
      if (method !== req.method) continue;
      const m = new RegExp(`^${pattern.replace(':mode', '([a-z]+)').replace(':id', '(\\d+)')}$`).exec(url.pathname);
      if (m) { handler = fn; param = m.slice(1); break; }
    }
    if (!handler) return send(res, 404, { error: 'Not found' });

    try {
      if (req.method === 'POST' && req.headers['content-type']?.split(';')[0] !== 'application/json') {
        throw new HttpError(415, 'Send JSON');
      }
      const body = req.method === 'POST' ? await readJson(req) : {};
      const out = await handler(req, res, body, session, sid, param, url);
      send(res, 200, out);
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: e.message });
      if (e instanceof ServiceLayerError) {
        if (e.status === 401) {
          if (sid) sessions.delete(sid);
          return send(res, 401, { error: 'SAP session expired: log in again. Your scans are kept on this device.' });
        }
        log.error?.(`Service Layer: ${e.status} ${e.message}`);
        return send(res, 502, { error: `SAP: ${e.message}` });
      }
      log.error?.(e);
      return send(res, 500, { error: 'Unexpected error, see the server log' });
    }
  }

  return { handle, sessions };
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function need(session) {
  if (!session) throw new HttpError(401, 'Log in with your SAP user');
}

function arr(v) { return Array.isArray(v) ? v : []; }

function today() { return new Date().toISOString().slice(0, 10); }

function notInSap(kind, value, itemCode) {
  return `${kind} ${value} of ${itemCode} is not in SAP. If this unit was received before label scanning, scan the part number and type the ${kind.toLowerCase()} as SAP has it`;
}

function summary(d) {
  const { candidates, ...rest } = d;
  return rest;
}

function send(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(data);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 1_000_000) throw new HttpError(413, 'Request too large');
    chunks.push(c);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  try { return JSON.parse(text); } catch { throw new HttpError(400, 'Invalid JSON'); }
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

async function serveStatic(pathname, res) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = path.resolve(PUBLIC, rel);
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(404); return res.end(); }
  try {
    const data = await readFile(file);
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; media-src 'self' blob:",
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const config = loadConfig(process.env);
  const app = createApp(config);
  const server = config.tls
    ? https.createServer({ cert: readFileSync(config.tls.cert), key: readFileSync(config.tls.key) }, app.handle)
    : http.createServer(app.handle);
  server.listen(config.port, config.host, () => {
    console.log(`RW scan app on ${config.tls ? 'https' : 'http'}://${config.host}:${config.port}`);
    console.log(`Service Layer ${config.slBaseUrl}, company ${config.companyDb}, saving ${config.postAsDraft ? 'drafts' : 'documents'}`);
    if (!config.tls) console.log('No TLS_CERT/TLS_KEY: phone cameras need https, handheld scanners work over http.');
  });
}

