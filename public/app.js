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
  if (view !== 'receive') stopCamera();
  if (view === 'login') {
    $('title').textContent = 'RW Receiving';
    $('subtitle').textContent = 'HEALTHWARE · Richard Wolf goods receipt';
    setTimeout(() => document.querySelector('#login-form input[name=user]').focus(), 0);
  }
  if (view === 'pos') {
    $('title').textContent = 'Pick a purchase order';
    $('subtitle').textContent = state.me ? `${state.me.user} · ${state.me.company}` : '';
  }
  if (view === 'receive') focusScan();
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

// ---------- login ----------

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  $('login-error').hidden = true;
  const btn = e.target.querySelector('button');
  btn.disabled = true;
  try {
    await api('POST', '/api/login', { user: f.get('user'), password: f.get('password') });
    e.target.reset();
    await start();
  } catch (err) {
    $('login-error').textContent = err.message;
    $('login-error').hidden = false;
  } finally {
    btn.disabled = false;
  }
});

$('logout').addEventListener('click', async () => {
  await api('POST', '/api/logout', {}).catch(() => {});
  state.me = null;
  show('login');
});

// ---------- purchase orders ----------

async function loadPos() {
  $('po-list').replaceChildren(el('li', { class: 'hint' }, 'Loading…'));
  const { pos } = await api('GET', '/api/pos');
  state.pos = pos;
  renderPos();
}

function renderPos() {
  const q = $('po-search').value.trim().toLowerCase();
  const list = state.pos.filter((p) => !q || String(p.docNum).includes(q) || (p.vendorRef ?? '').toLowerCase().includes(q));
  $('po-empty').hidden = list.length > 0;
  $('po-list').replaceChildren(...list.map((p) => {
    const saved = loadScans(p.docEntry).scans.length;
    return el('li', {}, el('button', { class: 'po-item', onclick: () => openPo(p.docEntry) },
      el('div', {}, el('strong', {}, `PO ${p.docNum}`), el('br'), el('span', {}, `${p.docDate ?? ''}${p.vendorRef ? ` · ref ${p.vendorRef}` : ''}`)),
      el('span', {}, saved ? `${saved} scanned` : p.cardCode)));
  }));
}

$('po-search').addEventListener('input', renderPos);
$('po-reload').addEventListener('click', () => loadPos().catch(showPosError));
function showPosError(err) { $('po-list').replaceChildren(el('li', { class: 'error' }, err.message)); }

// ---------- receiving ----------

async function openPo(docEntry) {
  const { po } = await api('GET', `/api/pos/${docEntry}`);
  state.po = po;
  const saved = loadScans(docEntry);
  state.scans = saved.scans;
  state.pending = saved.pending;
  $('title').textContent = `PO ${po.docNum}`;
  $('subtitle').textContent = `${po.cardName}${po.vendorRef ? ` · ref ${po.vendorRef}` : ''}`;
  setStatus('idle', state.scans.length ? `${state.scans.length} scans kept from before. Carry on scanning.` : 'Scan the 2D code on a Richard Wolf label.');
  render();
  show('receive');
}

$('back').addEventListener('click', () => { show('pos'); renderPos(); });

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

  $('po-lines').replaceChildren(...rows.map(({ l, take }) => el('tr', { class: take >= l.openQty ? 'full' : '' },
    el('td', {},
      el('span', { class: 'code' }, l.itemCode),
      l.tracking === 'serial' ? el('span', { class: 'tag' }, 'serial') : l.tracking === 'batch' ? el('span', { class: 'tag' }, 'batch') : null,
      el('div', { class: 'sub' }, `${l.itemName ?? ''}${l.partNumber ? ` · ${l.partNumber}` : ''}`)),
    el('td', { class: 'num' }, `${take} / ${l.openQty}`))));

  $('scan-count').textContent = state.scans.length ? `${state.scans.length}` : '';
  $('scan-list').replaceChildren(...[...state.scans].reverse().map((s) => el('li', {},
    el('div', { class: 'what' },
      el('strong', {}, `${s.itemCode}${s.serial ? ` · SN ${s.serial}` : ''}${s.batch ? ` · batch ${s.batch}` : ''}`),
      el('span', {}, [s.itemName, s.quantity !== 1 ? `qty ${s.quantity}` : null, s.manufactureDate ? `made ${s.manufactureDate}` : null, s.expiryDate ? `expires ${s.expiryDate}` : null].filter(Boolean).join(' · '))),
    el('button', { class: 'link', 'aria-label': `Remove ${s.itemCode} ${s.serial ?? ''}`, onclick: () => removeScan(s.id) }, 'Remove'))));

  $('pending').hidden = !state.pending;
  if (state.pending) {
    $('pending-text').textContent = state.pending.type === 'part'
      ? `Waiting for the part-number barcode${state.pending.serial ? ` for serial ${state.pending.serial}` : ''}`
      : `Waiting for the ${state.pending.item.tracking} barcode of ${state.pending.item.itemCode}`;
  }

  $('post-btn').disabled = state.scans.length === 0 || state.busy;
  $('post-btn').textContent = state.me?.postAs === 'document'
    ? `Post goods receipt (${totalTake})`
    : `Save goods receipt draft (${totalTake})`;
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
  s.className = `status ${kind}`;
  s.replaceChildren(text, ...(detail ? [el('small', {}, detail)] : []));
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
      state.scans.push({ id: crypto.randomUUID(), ...r.line });
      state.pending = null;
      const what = `${r.line.itemCode}${r.line.serial ? ` · SN ${r.line.serial}` : ''}${r.line.batch ? ` · batch ${r.line.batch}` : ''}`;
      if (r.warnings?.length) { setStatus('warn', `Added ${what}`, r.warnings.join(' ')); feedback('warn'); } else { setStatus('ok', `Added ${what}`, r.line.itemName); feedback('ok'); }
    } else if (r.status === 'need') {
      state.pending = r.pending;
      setStatus('warn', r.message);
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
  $('keyboard-btn').textContent = typing ? 'Type' : 'Scanner';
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
  setStatus('idle', 'Saving in SAP…');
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

start();
