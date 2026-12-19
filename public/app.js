// RW Receiving front end. Scans are kept on this device (localStorage) until the goods
// receipt is saved, so a dropped connection or an expired SAP login loses nothing.

const $ = (id) => document.getElementById(id);
const GS = '\x1d';

const state = {
  me: null,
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

const key = (docEntry) => `rwscan:po:${docEntry}`;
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
  for (const v of ['login', 'pos', 'receive', 'done']) $(`view-${v}`).hidden = v !== view;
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
    $('title').textContent = 'Purchase orders';
    $('subtitle').textContent = state.me ? `${state.me.user} · ${state.me.company}` : '';
  }
  if (view === 'done') {
    $('title').textContent = 'RW Receiving';
    $('subtitle').textContent = '';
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
  $('po-list').replaceChildren(el('li', { class: 'empty' }, 'Loading purchase orders…'));
  const { pos } = await api('GET', '/api/pos');
  state.pos = pos;
  renderPos();
}

function formatDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${y}`;
}

function renderPos() {
  const q = $('po-search').value.trim().toLowerCase();
  const list = state.pos.filter((p) => !q || String(p.docNum).includes(q) || (p.vendorRef ?? '').toLowerCase().includes(q));
  $('po-empty').hidden = list.length > 0;
  $('po-list').replaceChildren(...list.map((p) => {
    const saved = loadScans(p.docEntry).scans.length;
    return el('li', {}, el('button', { class: 'po-card', onclick: () => openPo(p.docEntry) },
      el('div', { class: 'po-main' },
        el('strong', {}, `PO ${p.docNum}`),
        el('span', { class: 'meta' }, [formatDate(p.docDate), p.vendorRef ? `Ref ${p.vendorRef}` : null, p.cardCode].filter(Boolean).join(' · '))),
      saved ? el('span', { class: 'chip' }, `${saved} scanned`) : null,
      icon('chevron')));
  }));
}

$('po-search').addEventListener('input', renderPos);
$('po-reload').addEventListener('click', () => loadPos().catch(showPosError));
function showPosError(err) { $('po-list').replaceChildren(el('li', { class: 'empty' }, err.message)); }

// ---------- receiving ----------

async function openPo(docEntry) {
  const { po } = await api('GET', `/api/pos/${docEntry}`);
  state.po = po;
  const saved = loadScans(docEntry);
  state.scans = saved.scans;
  state.pending = saved.pending;
  $('title').textContent = `PO ${po.docNum}`;
  $('subtitle').textContent = `${po.cardName}${po.vendorRef ? ` · Ref ${po.vendorRef}` : ''}`;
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
  const rows = po.lines.filter((l) => l.openQty > 0).map((l) => {
    const take = Math.min(l.openQty, left.get(l.itemCode) ?? 0);
    left.set(l.itemCode, (left.get(l.itemCode) ?? 0) - take);
    return { l, take };
  });
  const totalOpen = rows.reduce((a, r) => a + r.l.openQty, 0);
  const totalTake = rows.reduce((a, r) => a + r.take, 0);
  $('po-progress').textContent = `${totalTake} of ${totalOpen} units`;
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
    : state.me?.postAs === 'document' ? `Post goods receipt · ${units}` : `Save goods receipt draft · ${units}`;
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
  if (!state.scans.length || !confirm(`Remove all ${state.scans.length} scans for PO ${state.po.docNum}?`)) return;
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
    const r = await api('POST', '/api/scan', { docEntry: state.po.docEntry, raw, pending: state.pending, scans: state.scans });
    if (r.status === 'added') {
      const id = crypto.randomUUID();
      state.scans.push({ id, ...r.line });
      freshId = id;
      state.pending = null;
      const what = `${r.line.itemCode}${r.line.serial ? ` · SN ${r.line.serial}` : ''}${r.line.batch ? ` · Batch ${r.line.batch}` : ''}`;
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
input.addEventListener('keydown', (e) => {
  if (e.ctrlKey && (e.key === ']' || e.code === 'BracketRight')) {
    e.preventDefault();
    const { selectionStart: a, selectionEnd: b, value } = input;
    input.value = value.slice(0, a) + GS + value.slice(b);
    input.setSelectionRange(a + 1, a + 1);
  }
});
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
  $('confirm-title').textContent = draft ? 'Save goods receipt draft?' : 'Post goods receipt?';
  $('confirm-text').textContent = `${units} units from ${state.scans.length} scans against PO ${state.po.docNum}.${state.pending ? ' The unfinished scan is left out.' : ''}`;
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
    const r = await api('POST', '/api/receive', { docEntry: state.po.docEntry, scans: state.scans });
    if (r.status === 'error') {
      setStatus('err', 'SAP check failed, nothing saved', r.problems.join(' · '));
      feedback('err');
      return;
    }
    localStorage.removeItem(key(state.po.docEntry));
    $('done-title').textContent = r.draft ? `Draft ${r.docNum} saved` : `Goods receipt ${r.docNum} posted`;
    $('done-text').textContent = r.draft
      ? `Draft goods receipt for PO ${r.poDocNum}, ${r.lines} lines. Open it in SAP (Drafts) to check and add it.`
      : `Goods receipt PO ${r.docNum} for PO ${r.poDocNum}, ${r.lines} lines.`;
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
  const hasTelescope = state.po.lines.some((l) => l.itemCode === 'HWPL20696');
  const hasCleanboard = state.po.lines.some((l) => l.itemCode === 'HWPL21350');

  const groups = [
    ['2D codes', [
      hasTelescope && btn('Telescope 2D code', 'GS1 Data Matrix with a new serial', () => gs1Telescope(newSerial())),
      hasTelescope && btn('Telescope already in SAP', 'The example label RW sent: serial 1101190502', gs1Telescope('1101190502')),
      hasCleanboard && btn('Mini Cleanboard code', 'RW part-number code (P)103823(S)…', `[)>\x1e06\x1dP103823\x1dS${newSerial()}\x1e\x04`),
      btn('Damaged code', 'GTIN with a wrong check digit', '010405520701983311260703211101190502'),
    ].filter(Boolean)],
    ['1D part-number barcodes (top left of label)', parts.map((l) => btn(l.partNumber.replace(/\./g, ''), `${l.itemCode} ${l.itemName}`, l.partNumber.replace(/\./g, '')))],
    ['1D serial / batch barcodes (bottom left)', [
      btn('New serial number', 'A serial that is not in SAP yet', () => newSerial()),
      btn('Batch B2026-11', 'A batch number', 'B2026-11'),
    ]],
  ];
  $('test-label-groups').replaceChildren(...groups.filter(([, b]) => b.length).map(([title, buttons]) =>
    el('div', { class: 'test-group' }, el('p', {}, title), el('div', { class: 'test-buttons' }, buttons))));
}

start();
