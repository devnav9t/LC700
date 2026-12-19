// LC750 tracker server — zero dependencies. The CSV is the single source of truth.
// unique_questions.csv holds every problem plus your progress; the LC750 plan CSV is a read-only
// ordering (waves / pattern families) layered on top of it.
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const CSV_PATH = path.resolve(process.env.CSV_PATH || path.join(__dirname, 'unique_questions.csv'));
const PLAN_PATH = path.resolve(process.env.PLAN_PATH || path.join(__dirname, 'Question_Bank_750_Ordered_5_Waves.csv'));
const PUBLIC_DIR = path.join(__dirname, 'public');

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

// Pick up edits made to the CSVs outside the website.
function refreshIfChanged() {
  try { if (fs.statSync(CSV_PATH).mtimeMs !== lastMtime) load(); } catch (_) { /* ignore */ }
  try { if (fs.statSync(PLAN_PATH).mtimeMs !== planMtime) loadPlan(); } catch (_) { /* ignore */ }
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
};

function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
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

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/problems' && req.method === 'GET') {
      refreshIfChanged();
      return sendJSON(res, 200, { columns, rows, plan });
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
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    sendJSON(res, e.status || 400, { error: e.message });
  }
});

load();
loadPlan();
server.listen(PORT, '127.0.0.1', () => {
  console.log(`LC750 tracker running at http://localhost:${PORT}`);
  console.log(`CSV: ${CSV_PATH} (${rows.length} problems)`);
  console.log(`Plan: ${PLAN_PATH} (${plan.length} problems)`);
});
