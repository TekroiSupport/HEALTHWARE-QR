// RW scanning front end: receive Richard Wolf POs, deliver sales orders. Scans are kept on
// this device (localStorage) until the document is saved, so a dropped connection or an
// expired SAP login loses nothing.

const $ = (id) => document.getElementById(id);
const GS = '\x1d';

// Words that change with the direction of the stock.
const TEXT = {
  receive: {
    label: 'PO', listTitle: 'Receive', listLabel: 'Open Richard Wolf purchase orders',
    search: 'Search PO number or vendor ref', empty: 'No open Richard Wolf purchase orders.',
    toDo: 'To receive', doc: 'goods receipt', Doc: 'Goods receipt',
  },
  deliver: {
    label: 'SO', listTitle: 'Deliver', listLabel: 'Open sales orders, newest first',
    search: 'Search SO number or customer', empty: 'No open sales orders found.',
    toDo: 'To deliver', doc: 'delivery', Doc: 'Delivery',
  },
  link: { listTitle: 'Link stock' },
};
const T = () => TEXT[state.mode];

const state = {
  me: null,
  mode: ['deliver', 'link'].includes(localStorage.getItem('rwscan:mode')) ? localStorage.getItem('rwscan:mode') : 'receive',
  pos: [],
  po: null,
  scans: [],
  pending: null,
  busy: false,
};

// ---------- API ----------

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    state.me = null;
    show('login');
    throw new Error(data.error ?? 'Log in again');
  }
  if (!res.ok) throw new Error(data.error ?? `Error ${res.status}`);
  return data;
}

// ---------- storage ----------

const key = (docEntry, mode = state.mode) => `rwscan:${mode === 'deliver' ? 'so' : 'po'}:${docEntry}`;
function saveScans() {
  if (!state.po) return;
  localStorage.setItem(key(state.po.docEntry), JSON.stringify({ scans: state.scans, pending: state.pending }));
}
function loadScans(docEntry) {
  try {
    const saved = JSON.parse(localStorage.getItem(key(docEntry)) ?? 'null');
    return { scans: saved?.scans ?? [], pending: saved?.pending ?? null };
  } catch { return { scans: [], pending: null }; }
}

// ---------- views ----------

function show(view) {
  for (const v of ['login', 'pos', 'receive', 'link', 'done']) $(`view-${v}`).hidden = v !== view;
  $('modes').hidden = view !== 'pos' && view !== 'link';
  $('back').hidden = view !== 'receive';
  $('logout').hidden = view === 'login';
  $('footer').hidden = view !== 'receive';
  $('progress').hidden = view !== 'receive';
  document.body.classList.toggle('at-login', view === 'login');
  if (view !== 'receive') stopCamera();
  if (view === 'login') {
    $('title').textContent = '';
    $('subtitle').textContent = '';
    setTimeout(() => document.querySelector('#login-form input[name=user]').focus(), 0);
  }
  if (view === 'pos') {
    $('title').textContent = T().listTitle;
    $('subtitle').textContent = state.me ? `${state.me.user} · ${state.me.company}` : '';
  }
  if (view === 'done') {
    $('title').textContent = 'RW Scan';
    $('subtitle').textContent = '';
  }
  if (view === 'link') {
    $('title').textContent = 'Link stock';
    $('subtitle').textContent = state.me ? `${state.me.user} · ${state.me.company}` : '';
    setTimeout(() => $('link-input').focus({ preventScroll: true }), 0);
  }
  if (view === 'receive') focusScan();
  updateBarLogo();
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null) node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return node;
}

// An icon from the sprite in index.html.
function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(NS, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

// ---------- login ----------

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  $('login-error').hidden = true;
  const btn = e.target.querySelector('button');
  btn.disabled = true;
  btn.textContent = 'Logging in…';
  try {
    await api('POST', '/api/login', { user: f.get('user'), password: f.get('password') });
    e.target.reset();
    await start();
  } catch (err) {
    $('login-error').textContent = err.message;
    $('login-error').hidden = false;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Log in';
  }
});

$('logout').addEventListener('click', async () => {
  await api('POST', '/api/logout', {}).catch(() => {});
  state.me = null;
  show('login');
});

// ---------- purchase orders ----------

async function loadPos() {
  const mode = state.mode;
  $('po-list').replaceChildren(el('li', { class: 'empty' }, 'Loading orders…'));
  // Sales orders are many, so SAP searches them; the few RW POs are filtered here.
  const q = mode === 'deliver' ? $('po-search').value.trim() : '';
  const { orders } = await api('GET', `/api/orders/${mode}${q ? `?q=${encodeURIComponent(q)}` : ''}`);
  if (mode !== state.mode) return;
  state.pos = orders;
  renderPos();
}

function setMode(mode) {
  state.mode = mode;
  localStorage.setItem('rwscan:mode', mode);
  for (const b of document.querySelectorAll('.segmented button')) {
    const on = b.dataset.mode === mode;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  }
  if (mode === 'link') return;
  $('po-search').placeholder = T().search;
  $('po-search').setAttribute('aria-label', T().search);
  $('po-list-label').textContent = T().listLabel;
  $('po-empty').textContent = T().empty;
  if (!$('view-pos').hidden) $('title').textContent = T().listTitle;
}

for (const b of document.querySelectorAll('.segmented button')) {
  b.addEventListener('click', () => {
    if (b.dataset.mode === state.mode) return;
    setMode(b.dataset.mode);
    if (state.mode === 'link') { show('link'); openLink(); return; }
    show('pos');
    $('po-search').value = '';
    state.pos = [];
    loadPos().catch(showPosError);
  });
}

function formatDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${y}`;
}

function renderPos() {
  const q = state.mode === 'receive' ? $('po-search').value.trim().toLowerCase() : '';
  const list = state.pos.filter((p) => !q || String(p.docNum).includes(q) || (p.ref ?? '').toLowerCase().includes(q));
  $('po-empty').hidden = list.length > 0;
  $('po-list').replaceChildren(...list.map((p) => {
    const saved = loadScans(p.docEntry).scans.length;
    return el('li', {}, el('button', { class: 'po-card', onclick: () => openPo(p.docEntry) },
      el('div', { class: 'po-main' },
        el('strong', {}, `${T().label} ${p.docNum}`),
        el('span', { class: 'meta' }, (state.mode === 'deliver'
          ? [formatDate(p.docDate), p.cardName]
          : [formatDate(p.docDate), p.ref ? `Ref ${p.ref}` : null, p.cardCode]).filter(Boolean).join(' · '))),
      saved ? el('span', { class: 'chip' }, `${saved} scanned`) : null,
      icon('chevron')));
  }));
}

let searchTimer = null;
$('po-search').addEventListener('input', () => {
  if (state.mode === 'receive') return renderPos();
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadPos().catch(showPosError), 350);
});
$('po-reload').addEventListener('click', () => loadPos().catch(showPosError));
function showPosError(err) { $('po-list').replaceChildren(el('li', { class: 'empty' }, err.message)); }

// ---------- receiving ----------

async function openPo(docEntry) {
  const { order: po } = await api('GET', `/api/orders/${state.mode}/${docEntry}`);
  state.po = po;
  const saved = loadScans(docEntry);
  state.scans = saved.scans;
  state.pending = saved.pending;
  $('title').textContent = `${T().label} ${po.docNum}`;
  $('todo-title').textContent = T().toDo;
  $('subtitle').textContent = `${po.cardName}${po.ref ? ` · Ref ${po.ref}` : ''}`;
  setStatus('idle', state.scans.length ? `${state.scans.length} scans kept from before. Carry on scanning.` : 'Scan the 2D code on a Richard Wolf label.');
  render();
  renderTestLabels();
  show('receive');
}

$('back').addEventListener('click', () => { show('pos'); renderPos(); });

let freshId = null;

function render() {
  const po = state.po;
  const scanned = new Map();
  for (const s of state.scans) scanned.set(s.itemCode, (scanned.get(s.itemCode) ?? 0) + s.quantity);

  // Spread scanned quantities over PO lines in line order, as the server will.
  const left = new Map(scanned);
  const rows = po.lines.filter((l) => l.openQty > 0 && l.tracking !== 'not-rw').map((l) => {
    const take = Math.min(l.openQty, left.get(l.itemCode) ?? 0);
    left.set(l.itemCode, (left.get(l.itemCode) ?? 0) - take);
    return { l, take };
  });
  const totalOpen = rows.reduce((a, r) => a + r.l.openQty, 0);
  const totalTake = rows.reduce((a, r) => a + r.take, 0);
  $('po-progress').textContent = `${totalTake} of ${totalOpen} units`;
  const others = po.lines.filter((l) => l.openQty > 0 && l.tracking === 'not-rw').length;
  $('other-lines').hidden = others === 0;
  $('other-lines').textContent = others === 1
    ? `1 other line is not a Richard Wolf item and stays open on the ${T().label}.`
    : `${others} other lines are not Richard Wolf items and stay open on the ${T().label}.`;
  $('progress-fill').style.width = `${totalOpen ? (100 * totalTake) / totalOpen : 0}%`;
  $('progress').classList.toggle('complete', totalOpen > 0 && totalTake >= totalOpen);

  // Lines still to receive first, finished lines last.
  const ordered = [...rows].sort((a, b) => (a.take >= a.l.openQty) - (b.take >= b.l.openQty));
  $('po-lines').replaceChildren(...ordered.map(({ l, take }) => {
    const full = take >= l.openQty;
    const bar = el('div');
    bar.style.width = `${(100 * take) / l.openQty}%`;
    return el('li', { class: full ? 'full' : '' },
      full ? el('span', { class: 'tick' }, icon('ok')) : null,
      el('div', { class: 'line-main' },
        el('div', { class: 'line-top' },
          el('span', { class: 'line-code' }, l.itemCode),
          l.tracking === 'serial' || l.tracking === 'batch' ? el('span', { class: 'pill' }, l.tracking) : null),
        el('div', { class: 'line-name' }, l.itemName ?? '', l.partNumber ? el('span', { class: 'line-part' }, ` · ${l.partNumber}`) : null)),
      el('div', { class: 'line-qty' },
        el('b', {}, take), el('span', {}, ` / ${l.openQty}`),
        el('div', { class: 'bar-mini' }, bar)));
  }));

  $('scan-count').textContent = state.scans.length ? String(state.scans.length) : '';
  $('clear-btn').hidden = state.scans.length === 0;
  $('scan-empty').hidden = state.scans.length > 0;
  $('scan-list').replaceChildren(...[...state.scans].reverse().map((s) => el('li', { class: s.id === freshId ? 'fresh' : '' },
    el('div', { class: 'scan-main' },
      el('div', { class: 'scan-top' },
        el('strong', {}, s.itemCode),
        s.serial ? el('span', { class: 'code-chip' }, `SN ${s.serial}`) : null,
        s.labelSerial ? el('span', { class: 'code-chip' }, `Label ${s.labelSerial}`) : null,
        s.batch ? el('span', { class: 'code-chip' }, `Batch ${s.batch}`) : null),
      el('div', { class: 'scan-meta' }, [s.itemName, s.quantity !== 1 ? `Qty ${s.quantity}` : null, s.manufactureDate ? `Made ${formatDate(s.manufactureDate)}` : null, s.expiryDate ? `Expires ${formatDate(s.expiryDate)}` : null].filter(Boolean).join(' · '))),
    el('button', { class: 'icon-btn', 'aria-label': `Remove ${s.itemCode} ${s.serial ?? s.batch ?? ''}`.trim(), title: 'Remove', onclick: () => removeScan(s.id) }, icon('x')))));
  freshId = null;

  $('pending').hidden = !state.pending;
  if (state.pending) {
    $('pending-text').textContent = state.pending.type === 'part'
      ? `Now scan the part-number barcode${state.pending.serial ? ` for serial ${state.pending.serial}` : ''}`
      : `Now scan the ${state.pending.item.tracking} barcode of ${state.pending.item.itemCode}`;
  }

  $('post-btn').disabled = state.scans.length === 0 || state.busy;
  const units = `${totalTake} unit${totalTake === 1 ? '' : 's'}`;
  $('post-btn').textContent = state.busy
    ? 'Saving in SAP…'
    : state.me?.postAs === 'document' ? `Post ${T().doc} · ${units}` : `Save ${T().doc} draft · ${units}`;
}

function removeScan(id) {
  state.scans = state.scans.filter((s) => s.id !== id);
  saveScans();
  render();
  setStatus('idle', 'Scan removed.');
  focusScan();
}

$('pending-cancel').addEventListener('click', () => {
  state.pending = null;
  saveScans();
  render();
  setStatus('idle', 'Cancelled. Scan the next label.');
  focusScan();
});

$('clear-btn').addEventListener('click', () => {
  if (!state.scans.length || !confirm(`Remove all ${state.scans.length} scans for ${T().label} ${state.po.docNum}?`)) return;
  state.scans = [];
  state.pending = null;
  saveScans();
  render();
  setStatus('idle', 'Scans cleared.');
  focusScan();
});

function setStatus(kind, text, detail) {
  const s = $('status');
  s.className = `feedback ${kind}`;
  if (kind === 'idle') { s.replaceChildren(text); return; }
  const glyph = { ok: 'ok', warn: 'warn', info: 'scan', err: 'err' }[kind];
  s.replaceChildren(
    el('span', { class: 'ico' }, icon(glyph)),
    el('div', { class: 'txt' }, el('div', { class: 'head' }, text), detail ? el('div', { class: 'sub' }, detail) : null));
}

let lastRaw = '';
let lastAt = 0;

async function submitScan(raw, { fromCamera = false } = {}) {
  if (!raw || !state.po) return;
  // A camera reports the same code many times a second; a handheld trigger press is meant.
  if (fromCamera) {
    if (raw === lastRaw && Date.now() - lastAt < 2500) return;
    lastRaw = raw;
    lastAt = Date.now();
  }
  try {
    const r = await api('POST', '/api/scan', { mode: state.mode, docEntry: state.po.docEntry, raw, pending: state.pending, scans: state.scans });
    if (r.status === 'added') {
      const id = crypto.randomUUID();
      state.scans.push({ id, ...r.line });
      freshId = id;
      state.pending = null;
      const what = `${r.line.itemCode}${r.line.serial ? ` · SN ${r.line.serial}` : ''}${r.line.labelSerial ? ` (label ${r.line.labelSerial})` : ''}${r.line.batch ? ` · Batch ${r.line.batch}` : ''}`;
      if (r.warnings?.length) { setStatus('warn', `Added ${what}`, r.warnings.join(' ')); feedback('warn'); } else { setStatus('ok', `Added ${what}`, r.line.itemName); feedback('ok'); }
    } else if (r.status === 'need') {
      state.pending = r.pending;
      setStatus('info', r.message);
      feedback('warn');
    } else {
      // A refused scan also ends any half-finished one, so the next scan starts clean.
      const dropped = state.pending ? ' Start this label again from its 2D code or part number.' : '';
      state.pending = null;
      setStatus('err', r.message ?? 'Scan not accepted', dropped || undefined);
      feedback('err');
    }
    saveScans();
    render();
  } catch (err) {
    setStatus('err', err.message);
    feedback('err');
  }
}

// Keyboard-wedge scanners type the code and press Enter. Ctrl+] is how many of them send GS.
const input = $('scan-input');
function acceptGs(field) {
  field.addEventListener('keydown', (e) => {
    if (e.ctrlKey && (e.key === ']' || e.code === 'BracketRight')) {
      e.preventDefault();
      const { selectionStart: a, selectionEnd: b, value } = field;
      field.value = value.slice(0, a) + GS + value.slice(b);
      field.setSelectionRange(a + 1, a + 1);
    }
  });
}
acceptGs(input);
$('scan-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const raw = input.value;
  input.value = '';
  submitScan(raw);
});

function focusScan() {
  if (!$('view-receive').hidden && !document.querySelector('dialog[open]')) input.focus({ preventScroll: true });
}
// Keep the cursor in the scan box so a trigger press always lands there.
document.addEventListener('click', (e) => {
  if (!$('view-receive').hidden && !e.target.closest('input, button, dialog, a')) focusScan();
});

$('keyboard-btn').addEventListener('click', () => {
  const typing = input.getAttribute('inputmode') !== 'none';
  input.setAttribute('inputmode', typing ? 'none' : 'text');
  $('keyboard-btn').classList.toggle('active', !typing);
  $('keyboard-btn').setAttribute('aria-pressed', String(!typing));
  input.blur();
  focusScan();
});

// ---------- camera (phones with Chrome / Android) ----------

let stream = null;
let cameraTimer = null;

if ('BarcodeDetector' in window && navigator.mediaDevices?.getUserMedia && window.isSecureContext) {
  BarcodeDetector.getSupportedFormats().then((formats) => {
    if (formats.includes('data_matrix')) $('camera-btn').hidden = false;
  }).catch(() => {});
}

$('camera-btn').addEventListener('click', startCamera);
$('camera-close').addEventListener('click', stopCamera);

async function startCamera() {
  try {
    const detector = new BarcodeDetector({ formats: ['data_matrix', 'code_128', 'qr_code'] });
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    const video = $('video');
    video.srcObject = stream;
    await video.play();
    $('camera').hidden = false;
    cameraTimer = setInterval(async () => {
      if (video.readyState < 2) return;
      const codes = await detector.detect(video).catch(() => []);
      // Prefer the 2D code when the label's 1D barcodes are in view too.
      const best = codes.find((c) => c.format === 'data_matrix') ?? codes[0];
      if (best) submitScan(best.rawValue, { fromCamera: true });
    }, 300);
  } catch (err) {
    setStatus('err', `Camera not available: ${err.message}`);
    stopCamera();
  }
}

function stopCamera() {
  clearInterval(cameraTimer);
  cameraTimer = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  $('camera').hidden = true;
}

// ---------- feedback ----------

let audio = null;
function feedback(kind) {
  try {
    audio ??= new AudioContext();
    const tones = { ok: [[1200, 0.08]], warn: [[900, 0.08], [900, 0.08]], err: [[220, 0.35]] }[kind];
    let t = audio.currentTime;
    for (const [freq, len] of tones) {
      const o = audio.createOscillator();
      const g = audio.createGain();
      o.frequency.value = freq;
      g.gain.value = 0.15;
      o.connect(g).connect(audio.destination);
      o.start(t);
      o.stop(t + len);
      t += len + 0.06;
    }
  } catch { /* sound is optional */ }
  navigator.vibrate?.(kind === 'err' ? [200, 80, 200] : 40);
}

// ---------- post ----------

$('post-btn').addEventListener('click', async () => {
  const draft = state.me?.postAs !== 'document';
  const units = state.scans.reduce((a, s) => a + s.quantity, 0);
  $('confirm-title').textContent = draft ? `Save ${T().doc} draft?` : `Post ${T().doc}?`;
  $('confirm-text').textContent = `${units} units from ${state.scans.length} scans against ${T().label} ${state.po.docNum}.${state.pending ? ' The unfinished scan is left out.' : ''}`;
  $('confirm-problems').replaceChildren();
  $('confirm-ok').hidden = false;
  $('confirm').showModal();
  $('confirm').addEventListener('close', async function onClose() {
    $('confirm').removeEventListener('close', onClose);
    if ($('confirm').returnValue !== 'ok') return focusScan();
    await post();
  });
});

async function post() {
  state.busy = true;
  render();
  try {
    const r = await api('POST', '/api/save', { mode: state.mode, docEntry: state.po.docEntry, scans: state.scans });
    if (r.status === 'error') {
      setStatus('err', 'SAP check failed, nothing saved', r.problems.join(' · '));
      feedback('err');
      return;
    }
    localStorage.removeItem(key(state.po.docEntry));
    $('done-title').textContent = r.draft ? `Draft ${r.docNum} saved` : `${T().Doc} ${r.docNum} posted`;
    $('done-text').textContent = r.draft
      ? `Draft ${T().doc} for ${T().label} ${r.orderDocNum}, ${r.lines} lines. Open it in SAP (Drafts) to check and add it.`
      : `${T().Doc} ${r.docNum} for ${T().label} ${r.orderDocNum}, ${r.lines} lines.`;
    feedback('ok');
    state.po = null;
    state.scans = [];
    state.pending = null;
    show('done');
  } catch (err) {
    setStatus('err', err.message, 'Your scans are kept. Fix the problem and save again.');
    feedback('err');
  } finally {
    state.busy = false;
    if (state.po) render();
  }
}

$('done-next').addEventListener('click', async () => {
  $('done-next').blur();
  show('pos');
  await loadPos().catch(showPosError);
});

// ---------- layout ----------

// The progress bar and scan box stick right under the top bar, whatever its height
// (one or two lines, phone notch, logo).
new ResizeObserver(([entry]) => {
  const h = entry.target.getBoundingClientRect().height;
  document.documentElement.style.setProperty('--bar-h', `${Math.round(h)}px`);
}).observe(document.querySelector('.bar'));

// ---------- logo ----------

// Put HEALTHWARE's logo at public/logo.png and it replaces the scan mark on the login screen
// and sits in the header. Without the file the app looks as before.
let hasLogo = false;
const logo = new Image();
logo.addEventListener('load', () => {
  hasLogo = true;
  for (const id of ['login-logo', 'bar-logo']) $(id).src = logo.src;
  $('login-logo').hidden = false;
  document.querySelector('.login .mark').hidden = true;
  updateBarLogo();
});
logo.src = 'logo.png';

function updateBarLogo() {
  $('bar-logo').hidden = !hasLogo || $('view-pos').hidden && $('view-done').hidden;
}

// ---------- start ----------

async function start() {
  try {
    state.me = await api('GET', '/api/me');
  } catch {
    return;
  }
  setMode(state.mode);
  if (state.mode === 'link') { show('link'); return openLink(); }
  show('pos');
  await loadPos().catch(showPosError);
}

// Tell people on the login screen which SAP company this is, and when it is the demo.
let isDemo = false;
fetch('/api/info').then((r) => r.json()).then((info) => {
  if (info.company) $('company-name').textContent = ` · ${info.company}`;
  isDemo = Boolean(info.demo);
  $('demo-note').hidden = !isDemo;
  if (state.po) renderTestLabels();
  renderLinkTestLabels();
}).catch(() => {});

// ---------- test labels (demo only) ----------

// What a scanner sends for each part of a Richard Wolf label, so the demo can be tried
// on a computer with no scanner. Serials are new each time, so they are not "already scanned".
const newSerial = () => `11${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
// (01) GTIN 04055207019832, (11) made 3 Jul 2026, (21) serial, with the ]d2 prefix a scanner adds.
const gs1Telescope = (serial) => `]d2` + `0104055207019832` + `11260703` + `21${serial}`;

function renderTestLabels() {
  const box = $('test-labels');
  box.hidden = !isDemo || !state.po;
  if (box.hidden) return;
  const btn = (label, hint, raw) => el('button', {
    type: 'button',
    class: 'test-label',
    title: hint,
    onclick: () => { submitScan(typeof raw === 'function' ? raw() : raw); focusScan(); },
  }, label);

  const parts = [...new Map(state.po.lines.filter((l) => l.partNumber && l.openQty > 0)
    .map((l) => [l.partNumber, l])).values()];
  const has = (code) => state.po.lines.some((l) => l.itemCode === code && l.openQty > 0);
  const hasTelescope = has('HWPL20696');
  const hasCleanboard = has('HWPL21350');
  const deliver = state.mode === 'deliver';

  const groups = [
    ['2D codes', [
      hasTelescope && !deliver && btn('Telescope 2D code', 'GS1 Data Matrix with a new serial', () => gs1Telescope(newSerial())),
      hasTelescope && btn(deliver ? 'Telescope 2D code (in stock)' : 'Telescope already in SAP', 'The example label RW sent: serial 1101190502', gs1Telescope('1101190502')),
      hasTelescope && deliver && btn('Telescope not in SAP', 'A serial SAP has never received', () => gs1Telescope(newSerial())),
      deliver && has('HWPL22934') && btn('Expired adapter code', 'Batch B2024-01, expired 31 Jan 2025', '010405520700000717250131' + '10B2024-01'),
      hasCleanboard && btn('Mini Cleanboard code', 'RW part-number code (P)103823(S)…', `[)>\x1e06\x1dP103823\x1dS${newSerial()}\x1e\x04`),
      btn('Damaged code', 'GTIN with a wrong check digit', '010405520701983311260703211101190502'),
    ].filter(Boolean)],
    ['1D part-number barcodes (top left of label)', parts.map((l) => btn(l.partNumber.replace(/\./g, ''), `${l.itemCode} ${l.itemName}`, l.partNumber.replace(/\./g, '')))],
    ['1D serial / batch barcodes (bottom left)', [
      btn('New serial number', 'A serial that is not in SAP yet', () => newSerial()),
      deliver && has('HWPL20421') && btn('Serial 34 (as SAP has it)', 'A serial of HWPL20421 in HEALTHWARE stock', '34'),
      deliver && has('HWPL20428') && btn('Serial 1625481-1', 'A serial of HWPL20428 in HEALTHWARE stock', '1625481-1'),
      btn('Batch B2026-11', 'A batch number', 'B2026-11'),
    ].filter(Boolean)],
  ];
  $('test-label-groups').replaceChildren(...groups.filter(([, b]) => b.length).map(([title, buttons]) =>
    el('div', { class: 'test-group' }, el('p', {}, title), el('div', { class: 'test-buttons' }, buttons))));
}

start();

// ---------- link stock ----------

// Old stock has SAP serials such as "34". Scanning its RW label and picking the SAP serial
// saves the label serial on it, so a delivery scan of the label finds the unit.

const link = { pending: null, ready: null, done: JSON.parse(localStorage.getItem('rwscan:links') ?? '[]') };
const saveLinks = () => localStorage.setItem('rwscan:links', JSON.stringify(link.done.slice(-200)));

async function openLink() {
  renderLinks();
  renderLinkTestLabels();
  setLinkStatus('idle', 'Pick the warehouse, then scan the label of an old unit.');
  if ($('link-whs').options.length) return;
  try {
    const { warehouses, default: preferred } = await api('GET', '/api/warehouses');
    const saved = localStorage.getItem('rwscan:link-whs');
    $('link-whs').replaceChildren(...warehouses.map((w) => el('option', { value: w.code }, `${w.code} · ${w.name}`)));
    $('link-whs').value = warehouses.some((w) => w.code === saved) ? saved : preferred;
  } catch (err) {
    setLinkStatus('err', err.message);
  }
}

$('link-whs').addEventListener('change', () => {
  localStorage.setItem('rwscan:link-whs', $('link-whs').value);
  clearChoice();
  $('link-input').focus();
});

function setLinkStatus(kind, text, detail) {
  const s = $('link-status');
  s.className = `feedback ${kind}`;
  if (kind === 'idle') { s.replaceChildren(text); return; }
  const glyph = { ok: 'ok', warn: 'warn', info: 'scan', err: 'err' }[kind];
  s.replaceChildren(
    el('span', { class: 'ico' }, icon(glyph)),
    el('div', { class: 'txt' }, el('div', { class: 'head' }, text), detail ? el('div', { class: 'sub' }, detail) : null));
}

function setLinkPending(pending, text) {
  link.pending = pending;
  $('link-pending').hidden = !pending;
  $('link-pending-text').textContent = text ?? '';
}

function clearChoice() {
  link.ready = null;
  $('link-choice').hidden = true;
}

$('link-pending-cancel').addEventListener('click', () => { setLinkPending(null); setLinkStatus('idle', 'Cancelled. Scan the next label.'); $('link-input').focus(); });
$('link-choice-cancel').addEventListener('click', () => { clearChoice(); setLinkStatus('idle', 'Cancelled. Scan the next label.'); $('link-input').focus(); });

acceptGs($('link-input'));
$('link-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const raw = $('link-input').value;
  $('link-input').value = '';
  if (raw) linkScan({ raw });
});
$('link-keyboard').addEventListener('click', () => {
  const f = $('link-input');
  const typing = f.getAttribute('inputmode') !== 'none';
  f.setAttribute('inputmode', typing ? 'none' : 'text');
  $('link-keyboard').classList.toggle('active', !typing);
  f.blur();
  f.focus();
});

async function linkScan({ raw = '', chooseItem = null }) {
  clearChoice();
  try {
    const r = await api('POST', '/api/link/scan', { warehouse: $('link-whs').value, raw, pending: link.pending, chooseItem });
    if (r.status === 'need') {
      setLinkPending(r.pending, r.need === 'part' ? 'Now scan the part-number barcode (top left)' : `Now scan the serial barcode of ${r.pending.item.itemCode}`);
      setLinkStatus('info', r.message);
      feedback('warn');
      return;
    }
    setLinkPending(null);
    if (r.status === 'choose') {
      showChoice({
        title: 'Which item is this?',
        sub: r.message,
        note: '',
        oldest: null,
        options: r.items.map((i) => ({ main: i.itemCode, sub: `${i.itemName} · ${i.partNumber}`, onclick: () => { link.pending = r.pending; linkScan({ chooseItem: i.itemCode }); } })),
      });
      setLinkStatus('info', r.message);
      feedback('warn');
      return;
    }
    if (r.status === 'matches') { setLinkStatus('ok', 'Already matches SAP', r.message); feedback('ok'); return; }
    if (r.status === 'linked') { setLinkStatus('warn', 'Already linked', r.message); feedback('warn'); return; }
    if (r.status === 'pick') {
      link.ready = r;
      const oldest = r.candidates[0];
      showChoice({
        title: `${r.item.itemCode} · label serial ${r.labelSerial}`,
        sub: r.item.itemName,
        note: r.stockChecked
          ? `Which SAP serial is this unit? These are in stock in ${r.warehouse} and not linked yet, oldest first.`
          : 'Stock could not be checked in this SAP: these are all unlinked serials of the item. Pick one you know is on the shelf.',
        warn: !r.stockChecked,
        oldest: { label: `Use oldest: SAP serial ${oldest.serialNumber}`, onclick: () => saveLink(oldest) },
        options: r.candidates.map((c) => ({ main: c.serialNumber, sub: c.inDate ? `received ${formatDate(c.inDate)}` : '', onclick: () => saveLink(c) })),
      });
      setLinkStatus('info', `${r.candidates.length} SAP serial${r.candidates.length === 1 ? '' : 's'} to choose from`);
      feedback('warn');
      return;
    }
    setLinkStatus('err', r.message ?? 'Scan not accepted', link.pending ? 'Start this label again.' : undefined);
    feedback('err');
  } catch (err) {
    setLinkPending(null);
    setLinkStatus('err', err.message);
    feedback('err');
  } finally {
    $('link-input').focus({ preventScroll: true });
  }
}

function showChoice({ title, sub, note, warn = false, oldest, options }) {
  $('link-choice').hidden = false;
  $('link-choice-title').textContent = title;
  $('link-choice-sub').textContent = sub ?? '';
  $('link-choice-note').textContent = note ?? '';
  $('link-choice-note').hidden = !note;
  $('link-choice-note').classList.toggle('warn', warn);
  $('link-oldest').hidden = !oldest;
  if (oldest) {
    $('link-oldest').textContent = oldest.label;
    $('link-oldest').onclick = oldest.onclick;
  }
  $('link-candidates').replaceChildren(...options.map((o) => el('li', {},
    el('button', { type: 'button', onclick: o.onclick }, el('b', {}, o.main), o.sub ? el('span', {}, o.sub) : null))));
}

async function saveLink(candidate) {
  const r = link.ready;
  if (!r) return;
  try {
    const saved = await api('POST', '/api/link/save', {
      itemCode: r.item.itemCode, absEntry: candidate.absEntry, labelSerial: r.labelSerial, manufactureDate: r.manufactureDate,
    });
    link.done.push({ itemCode: r.item.itemCode, itemName: r.item.itemName, sapSerial: saved.sapSerial, labelSerial: r.labelSerial, absEntry: saved.absEntry, warehouse: r.warehouse });
    saveLinks();
    clearChoice();
    renderLinks();
    setLinkStatus('ok', `Linked ${r.item.itemCode}: label ${r.labelSerial} → SAP serial ${saved.sapSerial}`, r.item.itemName);
    feedback('ok');
  } catch (err) {
    setLinkStatus('err', err.message);
    feedback('err');
  }
  $('link-input').focus({ preventScroll: true });
}

async function undoLink(entry) {
  if (!confirm(`Remove label serial ${entry.labelSerial} from SAP serial ${entry.sapSerial} of ${entry.itemCode}?`)) return;
  try {
    await api('POST', '/api/link/undo', { absEntry: entry.absEntry, labelSerial: entry.labelSerial });
    link.done = link.done.filter((x) => x !== entry);
    saveLinks();
    renderLinks();
    setLinkStatus('idle', `Link removed: SAP serial ${entry.sapSerial} has no label serial again.`);
  } catch (err) {
    setLinkStatus('err', err.message);
  }
}

function renderLinks() {
  $('link-count').textContent = link.done.length ? String(link.done.length) : '';
  $('link-empty').hidden = link.done.length > 0;
  $('link-list').replaceChildren(...[...link.done].reverse().map((d) => el('li', {},
    el('div', { class: 'scan-main' },
      el('div', { class: 'scan-top' },
        el('strong', {}, d.itemCode),
        el('span', { class: 'code-chip' }, `SAP ${d.sapSerial}`),
        el('span', {}, '→'),
        el('span', { class: 'code-chip' }, `Label ${d.labelSerial}`)),
      el('div', { class: 'scan-meta' }, [d.itemName, d.warehouse].filter(Boolean).join(' · '))),
    el('button', { class: 'text-btn', onclick: () => undoLink(d) }, 'Undo'))));
}

function renderLinkTestLabels() {
  const box = $('link-test-labels');
  box.hidden = !isDemo;
  if (box.hidden) return;
  const btn = (label, hint, raw) => el('button', {
    type: 'button', class: 'test-label', title: hint,
    onclick: () => linkScan({ raw: typeof raw === 'function' ? raw() : raw }),
  }, label);
  const groups = [
    ['Part-number barcodes of old stock (top left)', [
      btn('8393933', 'HWPL20421 sheath tube: SAP serials 34, 39, 4-3 in STK-WH', '8393933'),
      btn('83930073', 'HWPL20428 pistol handle: SAP serials 1625481-1, 9 in STK-WH', '83930073'),
    ]],
    ['Serial barcodes (bottom left)', [
      btn('Label serial (new)', 'A label serial not in SAP yet', () => newSerial()),
    ]],
    ['2D codes', [
      btn('Telescope 2D code', 'Serial 1101190502 already in SAP: nothing to link', gs1Telescope('1101190502')),
      btn('8686414', 'The telescope part number, after its 2D code', '8686414'),
    ]],
  ];
  $('link-test-groups').replaceChildren(...groups.map(([title, buttons]) =>
    el('div', { class: 'test-group' }, el('p', {}, title), el('div', { class: 'test-buttons' }, buttons))));
}
