// LC750 tracker server — zero dependencies. The CSV is the single source of truth.
// unique_questions.csv holds every problem plus your progress; the LC750 plan CSV is a read-only
// ordering (waves / pattern families) layered on top of it. The interview-test JSON holds the
// test bank and every recorded attempt.
const http = require('http');
const https = require('https');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const PORT = process.env.PORT || 3000;
const CSV_PATH = path.resolve(process.env.CSV_PATH || path.join(__dirname, 'unique_questions.csv'));
const PLAN_PATH = path.resolve(process.env.PLAN_PATH || path.join(__dirname, 'Question_Bank_750_Ordered_5_Waves.csv'));
const TESTS_PATH = path.resolve(process.env.TESTS_PATH || path.join(__dirname, 'LC_Interview_Tests_515.json'));
const SETS_PATH = path.resolve(process.env.SETS_PATH || path.join(__dirname, 'Problem_Sets.json'));
const MIN_DONE_SECONDS = 5 * 60;      // a test question can only be marked done after this long
const PUBLIC_DIR = path.join(__dirname, 'public');

// ---------- Network exposure ----------
// Default: loopback only. `--lan` (or LAN=1) listens on every interface so phones and tablets on the same
// network can connect; requests are then limited to private-network clients (see isPrivateAddr / hostAllowed).
// `--https` (or HTTPS=1) serves TLS from certs/cert.pem + certs/key.pem, which installing the PWA on Android needs.
const ARGS = process.argv.slice(2);
const flag = (name, env) => ARGS.includes('--' + name) || /^(1|true|yes)$/i.test(process.env[env] || '');
const LAN = flag('lan', 'LAN');
const USE_HTTPS = flag('https', 'HTTPS');
const HOST = process.env.HOST || (LAN ? '0.0.0.0' : '127.0.0.1');
const EXPOSED = !['127.0.0.1', 'localhost', '::1'].includes(HOST);
const CERT_PATH = path.resolve(process.env.HTTPS_CERT || path.join(__dirname, 'certs', 'cert.pem'));
const KEY_PATH = path.resolve(process.env.HTTPS_KEY || path.join(__dirname, 'certs', 'key.pem'));
const EXTRA_HOSTS = (process.env.ALLOWED_HOSTS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

// Loopback, RFC 1918, link-local, IPv6 ULA / link-local and the CGNAT range used by Tailscale.
function isPrivateAddr(addr = '') {
  addr = addr.replace(/^::ffff:/i, '').toLowerCase();
  if (net.isIPv4(addr)) {
    const [a, b] = addr.split('.').map(Number);
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  return addr === '::1' || /^f[cd]/.test(addr) || /^fe[89ab]/.test(addr);
}

// Blocks DNS-rebinding: a hostile site pointing its own domain at this machine would arrive with that domain in
// the Host header. Accept IP literals, single-label names (localhost, my-pc), *.local (mDNS) and ALLOWED_HOSTS.
function hostAllowed(hostHeader = '') {
  if (!hostHeader) return false;
  if (hostHeader.startsWith('[')) return true;                     // IPv6 literal
  const name = hostHeader.split(':')[0].toLowerCase();
  return !!name && (net.isIP(name) !== 0 || !name.includes('.') || name.endsWith('.local') || EXTRA_HOSTS.includes(name));
}

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) {
      if ((i.family === 'IPv4' || i.family === 4) && !i.internal && !i.address.startsWith('169.254.')) out.push(i.address);
    }
  }
  return out;
}

// Columns added by the tracker (appended to the CSV if missing).
const TRACKER_COLUMNS = ['Done', 'Revisit', 'Notes', 'Completed At'];
const EDITABLE = new Set(TRACKER_COLUMNS);

// ---------- CSV parse / stringify (RFC 4180, handles BOM, CRLF, quoted newlines) ----------
function parseCSV(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows = [];
  let row = [], field = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => !(r.length === 1 && r[0] === ''));
}

function esc(v) {
  v = v == null ? '' : String(v);
  return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
}

// ---------- In-memory store backed by the CSV ----------
let columns = [];
let rows = [];          // array of objects keyed by column name
let byLink = new Map();
let lastMtime = 0;
let eol = '\r\n';
let hadBom = false;
let backedUp = false;

function load() {
  const raw = fs.readFileSync(CSV_PATH, 'utf8');
  hadBom = raw.charCodeAt(0) === 0xfeff;
  eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const table = parseCSV(raw);
  columns = table[0].map(s => s.trim());
  let added = false;
  for (const c of TRACKER_COLUMNS) if (!columns.includes(c)) { columns.push(c); added = true; }
  rows = table.slice(1).map(r => {
    const o = {};
    columns.forEach((c, i) => { o[c] = r[i] != null ? r[i] : ''; });
    return o;
  });
  byLink = new Map(rows.map(r => [r.Link, r]));
  lastMtime = fs.statSync(CSV_PATH).mtimeMs;
  if (added) save();
}

function save() {
  if (!backedUp) {
    try { fs.copyFileSync(CSV_PATH, CSV_PATH + '.bak'); } catch (_) { /* ignore */ }
    backedUp = true;
  }
  const out = (hadBom ? '\ufeff' : '') +
    [columns.map(esc).join(','), ...rows.map(r => columns.map(c => esc(r[c])).join(','))].join(eol) + eol;
  const tmp = CSV_PATH + '.tmp';
  fs.writeFileSync(tmp, out, 'utf8');
  try {
    fs.renameSync(tmp, CSV_PATH);
  } catch (e) {            // e.g. file locked by another program on Windows
    fs.unlinkSync(tmp);
    throw e;
  }
  lastMtime = fs.statSync(CSV_PATH).mtimeMs;
}

// ---------- LC750 plan (read-only) ----------
let plan = [];
let planMtime = 0;

function loadPlan() {
  try {
    const table = parseCSV(fs.readFileSync(PLAN_PATH, 'utf8'));
    const h = table[0].map(s => s.trim());
    const at = name => h.indexOf(name);
    const [iLink, iOrder, iWave, iWaveName, iPOrder, iFamily] =
      ['Link', 'Question Order', 'Wave', 'Wave Plan', 'Pattern Order', 'Pattern Family'].map(at);
    plan = table.slice(1).map(r => ({
      link: r[iLink], order: Number(r[iOrder]), wave: Number(r[iWave]), waveName: r[iWaveName] || '',
      patternOrder: Number(r[iPOrder]), family: r[iFamily] || '',
    })).filter(p => p.link && p.order).sort((a, b) => a.order - b.order);
    planMtime = fs.statSync(PLAN_PATH).mtimeMs;
  } catch (e) {
    plan = []; planMtime = 0;
    console.warn(`LC750 plan not loaded (${PLAN_PATH}): ${e.message}`);
  }
}

// ---------- Interview tests + attempts (same JSON file) ----------
// Each test may carry `attempts: [{ id, startedAt, finishedAt, status, questions: [{ startedAt, endedAt, outcome, seconds }] }]`
// where questions[i] lines up with test.questions[i]. status: in_progress | completed | abandoned.
// outcome: done | timeout | abandoned | null (never started).
let testsDoc = null;
let testsMtime = 0;
let testsBackedUp = false;

function saveTests() {
  if (!testsBackedUp) {
    try { fs.copyFileSync(TESTS_PATH, TESTS_PATH + '.bak'); } catch (_) { /* ignore */ }
    testsBackedUp = true;
  }
  const tmp = TESTS_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(testsDoc, null, 2), 'utf8');
  try { fs.renameSync(tmp, TESTS_PATH); } catch (e) { fs.unlinkSync(tmp); throw e; }
  testsMtime = fs.statSync(TESTS_PATH).mtimeMs;
}

function settleAttempt(a) {
  if (a.status === 'in_progress' && a.questions.every(q => q.outcome)) {
    a.status = 'completed';
    a.finishedAt = a.questions.map(q => q.endedAt).sort().pop();
    return true;
  }
  return false;
}

// A running question whose time limit has passed is closed as a timeout, even if the browser was closed.
function resolveExpired(now = Date.now()) {
  let changed = false;
  for (const t of testsDoc.tests) for (const a of t.attempts || []) {
    if (a.status !== 'in_progress') continue;
    a.questions.forEach((q, i) => {
      if (!q.startedAt || q.endedAt) return;
      const limit = t.questions[i].time_minutes * 60000, end = Date.parse(q.startedAt) + limit;
      if (now >= end) { q.endedAt = new Date(end).toISOString(); q.outcome = 'timeout'; q.seconds = limit / 1000; changed = true; }
    });
    if (settleAttempt(a)) changed = true;
  }
  return changed;
}

function loadTests() {
  try {
    testsDoc = JSON.parse(fs.readFileSync(TESTS_PATH, 'utf8').replace(/^\uFEFF/, ''));
    if (!Array.isArray(testsDoc.tests)) throw new Error('missing "tests" array');
    testsMtime = fs.statSync(TESTS_PATH).mtimeMs;
    if (resolveExpired()) saveTests();
  } catch (e) {
    testsDoc = null; testsMtime = 0;
    console.warn(`Interview tests not loaded (${TESTS_PATH}): ${e.message}`);
  }
}

function testAction({ testId, action, index }) {
  if (!testsDoc) throw new Error('Interview tests are not loaded');
  const t = testsDoc.tests.find(x => x.test_id === testId);
  if (!t) throw Object.assign(new Error('Unknown test: ' + testId), { status: 404 });
  resolveExpired();
  t.attempts = t.attempts || [];
  const live = t.attempts.find(a => a.status === 'in_progress');
  const now = Date.now(), nowIso = new Date(now).toISOString();
  const question = () => {
    if (!live) throw new Error('No attempt in progress');
    const q = live.questions[index];
    if (!Number.isInteger(index) || !q) throw new Error('Invalid question');
    return q;
  };
  switch (action) {
    case 'sync': break;
    case 'start-test':
      if (live) throw new Error('This test already has an attempt in progress');
      t.attempts.push({
        id: 'a' + now.toString(36), startedAt: nowIso, finishedAt: null, status: 'in_progress',
        questions: t.questions.map(() => ({ startedAt: null, endedAt: null, outcome: null, seconds: null })),
      });
      break;
    case 'start-question': {
      const q = question();
      if (q.outcome || q.startedAt) throw new Error('Question already started');
      if (live.questions.some(x => x.startedAt && !x.endedAt)) throw new Error('Finish the running question first');
      q.startedAt = nowIso;
      break;
    }
    case 'finish-question': {
      const q = question();
      if (!q.startedAt || q.endedAt) throw new Error('Question is not running (time may be up)');
      const elapsed = Math.floor((now - Date.parse(q.startedAt)) / 1000);
      if (elapsed < MIN_DONE_SECONDS) throw new Error(`A question can be marked done after ${MIN_DONE_SECONDS / 60} minutes`);
      q.endedAt = nowIso; q.outcome = 'done'; q.seconds = elapsed;
      settleAttempt(live);
      break;
    }
    case 'abandon': {
      if (!live) throw new Error('No attempt in progress');
      for (const q of live.questions) {
        if (q.startedAt && !q.endedAt) { q.endedAt = nowIso; q.outcome = 'abandoned'; q.seconds = Math.floor((now - Date.parse(q.startedAt)) / 1000); }
      }
      live.status = 'abandoned'; live.finishedAt = nowIso;
      break;
    }
    default: throw new Error('Unknown action: ' + action);
  }
  saveTests();
  return t;
}

// ---------- Practice sets: LC350 / LC250 / ... (read-only; built by scripts/build_sets.js) ----------
let sets = [];
let setsMtime = 0;

function loadSets() {
  try {
    const doc = JSON.parse(fs.readFileSync(SETS_PATH, 'utf8').replace(/^\uFEFF/, ''));
    sets = (doc.sets || []).map(s => ({ id: s.id, name: s.name, mix: s.mix, links: s.links }));
    setsMtime = fs.statSync(SETS_PATH).mtimeMs;
  } catch (e) {
    sets = []; setsMtime = 0;
    console.warn(`Problem sets not loaded (${SETS_PATH}): ${e.message}`);
  }
}

// Pick up edits made to the data files outside the website.
function refreshIfChanged() {
  try { if (fs.statSync(SETS_PATH).mtimeMs !== setsMtime) loadSets(); } catch (_) { /* ignore */ }
  try { if (fs.statSync(CSV_PATH).mtimeMs !== lastMtime) load(); } catch (_) { /* ignore */ }
  try { if (fs.statSync(PLAN_PATH).mtimeMs !== planMtime) loadPlan(); } catch (_) { /* ignore */ }
  try { if (fs.statSync(TESTS_PATH).mtimeMs !== testsMtime) loadTests(); } catch (_) { /* ignore */ }
}

// ---------- Validation ----------
function normalize(col, v) {
  v = v == null ? '' : String(v);
  if (col === 'Done' || col === 'Revisit') {
    if (!['Yes', ''].includes(v)) throw new Error(col + ' must be Yes or empty');
  } else if (col === 'Completed At') {
    if (v !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error('Completed At must be YYYY-MM-DD');
  }
  return v;
}

function localToday() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// ---------- HTTP ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.png': 'image/png', '.webmanifest': 'application/manifest+json; charset=utf-8',
};

// X-Server-Time lets a phone with a drifting clock keep the test timers in step with the server's timestamps.
function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Server-Time': String(Date.now()) });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', ch => { data += ch; if (data.length > 5e6) { reject(new Error('Body too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch (e) { reject(new Error('Invalid JSON')); } });
    req.on('error', reject);
  });
}

function applyChanges(link, changes) {
  const row = byLink.get(link);
  if (!row) throw Object.assign(new Error('Unknown problem: ' + link), { status: 404 });
  const next = {};
  for (const [k, v] of Object.entries(changes || {})) {
    if (!EDITABLE.has(k)) throw new Error('Column not editable: ' + k);
    next[k] = normalize(k, v);
  }
  // Keep Completed At consistent with Done unless explicitly provided.
  if ('Done' in next && !('Completed At' in next)) {
    next['Completed At'] = next.Done === 'Yes' ? (row['Completed At'] || localToday()) : '';
  }
  Object.assign(row, next);
  return row;
}

const handler = async (req, res) => {
  try {
    // Only reachable-from-network checks matter when we listen beyond loopback.
    if (EXPOSED) {
      if (!isPrivateAddr(req.socket.remoteAddress)) { res.writeHead(403); return res.end('Forbidden: private networks only'); }
      if (!hostAllowed(req.headers.host)) { res.writeHead(421); return res.end('Unrecognised Host header (set ALLOWED_HOSTS to permit it)'); }
    }
    // Writes must come from this site itself, so another web page can't post to the tracker from a browser.
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.origin) {
      let same = false;
      try { same = new URL(req.headers.origin).host === req.headers.host; } catch (_) { /* malformed Origin */ }
      if (!same) return sendJSON(res, 403, { error: 'Cross-origin request blocked' });
    }
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/problems' && req.method === 'GET') {
      refreshIfChanged();
      return sendJSON(res, 200, { columns, rows, plan, sets });
    }
    if (url.pathname === '/api/tests' && req.method === 'GET') {
      refreshIfChanged();
      if (testsDoc && resolveExpired()) saveTests();
      return sendJSON(res, 200, { metadata: testsDoc && testsDoc.metadata, tests: testsDoc ? testsDoc.tests : [], minDoneSeconds: MIN_DONE_SECONDS });
    }
    if (url.pathname === '/api/test-action' && req.method === 'POST') {
      refreshIfChanged();
      return sendJSON(res, 200, testAction(await readBody(req)));
    }
    if (url.pathname === '/api/problem' && req.method === 'PATCH') {
      refreshIfChanged();
      const { link, changes } = await readBody(req);
      const row = applyChanges(link, changes);
      save();
      return sendJSON(res, 200, row);
    }
    if (url.pathname === '/api/bulk' && req.method === 'PATCH') {
      refreshIfChanged();
      const { links, changes } = await readBody(req);
      if (!Array.isArray(links)) throw new Error('links must be an array');
      const out = links.map(l => applyChanges(l, changes));
      save();
      return sendJSON(res, 200, out);
    }
    if (req.method !== 'GET') return sendJSON(res, 405, { error: 'Method not allowed' });

    let rel = decodeURIComponent(url.pathname);
    if (rel === '/') rel = '/index.html';
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); return res.end('Not found');
    }
    const headers = { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' };
    if (path.basename(file) === 'sw.js') headers['Service-Worker-Allowed'] = '/';
    res.writeHead(200, headers);
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    sendJSON(res, e.status || 400, { error: e.message });
  }
};

let useTls = USE_HTTPS;
let server;
if (useTls) {
  try {
    server = https.createServer({ cert: fs.readFileSync(CERT_PATH), key: fs.readFileSync(KEY_PATH) }, handler);
  } catch (e) {
    console.error(`HTTPS requested but the certificate could not be loaded (${e.message}).`);
    console.error(`Expected ${CERT_PATH} and ${KEY_PATH}. See "HTTPS" in the README (mkcert / openssl).`);
    process.exit(1);
  }
} else server = http.createServer(handler);

load();
loadPlan();
loadSets();
loadTests();
server.on('error', e => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. Set PORT to another value.` : `Server error: ${e.message}`);
  process.exit(1);
});
server.listen(PORT, HOST, () => {
  const scheme = useTls ? 'https' : 'http';
  console.log(`LC750 tracker running at ${scheme}://localhost:${PORT}`);
  if (EXPOSED) {
    const ips = lanAddresses();
    console.log(`Network access (same Wi-Fi / LAN only):${ips.length ? '' : ' no LAN address found'}`);
    for (const ip of ips) console.log(`  ${scheme}://${ip}:${PORT}`);
    if (!useTls) console.log('  Note: phones can browse over http, but "Install app" on Android needs HTTPS (run with --https).');
  }
  console.log(`CSV: ${CSV_PATH} (${rows.length} problems)`);
  console.log(`Plan: ${PLAN_PATH} (${plan.length} problems)`);
  console.log(`Tests: ${TESTS_PATH} (${testsDoc ? testsDoc.tests.length : 0} tests)`);
});
