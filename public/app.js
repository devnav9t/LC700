'use strict';
/* LC700 Tracker — front end. All state is persisted to the CSV through the server API. */

// ---------------------------------------------------------------- helpers
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYMD = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d, 12); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const today = () => ymd(new Date());
const fmtPct = (a, b) => b ? (100 * a / b).toFixed(1) + '%' : '–';
const DIFF_RANK = { EASY: 1, MEDIUM: 2, HARD: 3 };
const DIFF_COLOR = { EASY: 'var(--easy)', MEDIUM: 'var(--medium)', HARD: 'var(--hard)' };

function toast(msg, err) {
  const t = document.createElement('div');
  t.className = 'toast' + (err ? ' err' : '');
  t.textContent = msg;
  $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), err ? 5000 : 2200);
}

// ---------------------------------------------------------------- data
let problems = [];
let byLink = new Map();
let topicCounts = new Map();
let companyCounts = new Map();

const splitList = s => (s || '').split(',').map(x => x.trim()).filter(Boolean);

function prepare(r, order) {
  const topics = splitList(r.Topics), companies = splitList(r.Companies);
  return {
    order, link: r.Link, title: r.Title, difficulty: (r.Difficulty || '').toUpperCase(),
    acc: parseFloat(r['Acceptance Rate']) * 100, topics, companies,
    topicSet: new Set(topics), companySet: new Set(companies),
    cc: parseInt(r['Company Count'], 10) || companies.length, tc: topics.length,
    paid: r.Paid || '', done: r.Done === 'Yes', revisit: r.Revisit === 'Yes',
    notes: r.Notes || '', completedAt: r['Completed At'] || '',
    lower: r.Title.toLowerCase(),
  };
}

function applyRow(p, r) {
  p.paid = r.Paid || ''; p.done = r.Done === 'Yes'; p.revisit = r.Revisit === 'Yes';
  p.notes = r.Notes || ''; p.completedAt = r['Completed At'] || '';
}

async function loadData() {
  const res = await fetch('/api/problems');
  if (!res.ok) throw new Error('Failed to load problems');
  const { rows } = await res.json();
  problems = rows.map(prepare);
  byLink = new Map(problems.map(p => [p.link, p]));
  topicCounts = new Map(); companyCounts = new Map();
  for (const p of problems) {
    p.topics.forEach(t => topicCounts.set(t, (topicCounts.get(t) || 0) + 1));
    p.companies.forEach(c => companyCounts.set(c, (companyCounts.get(c) || 0) + 1));
  }
}

const COL = { paid: 'Paid', done: 'Done', revisit: 'Revisit', notes: 'Notes', completedAt: 'Completed At' };
const toCSV = (k, v) => (k === 'done' || k === 'revisit') ? (v ? 'Yes' : '') : v;

// Optimistic update; server is authoritative and rewrites the CSV.
async function update(p, changes, { silent } = {}) {
  const old = {};
  const body = {};
  for (const k of Object.keys(changes)) { old[k] = p[k]; p[k] = changes[k]; body[COL[k]] = toCSV(k, changes[k]); }
  if (!silent) render();
  try {
    const res = await fetch('/api/problem', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ link: p.link, changes: body }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Save failed');
    applyRow(p, data);
    if (!silent) render(); else refreshChrome();
  } catch (e) {
    Object.assign(p, old);
    toast('Could not save: ' + e.message, true);
    render();
  }
}

// ---------------------------------------------------------------- state
const LC700_QUOTA = { EASY: 200, MEDIUM: 350, HARD: 150 };
const DEFAULT_FILTERS = () => ({
  list: 'free', lc700: false,
  q: '', inTitle: true, inNotes: false, inTopics: false, inCompanies: false,
  diff: [], done: 'any', revisit: 'any', notes: 'any', paid: 'any', from: '', to: '',
  accMin: '', accMax: '', ccMin: '', ccMax: '', tcMin: '', tcMax: '',
  topics: {}, topicMode: 'any', companies: {}, companyMode: 'any',
});
let F = DEFAULT_FILTERS();
let sortSpec = [];            // [{key, dir: 1|-1}]
let page = 1, pageSize = 50, expanded = null;
let settings = { promptAfterOpen: true };
let pending = null;

try {
  const saved = JSON.parse(localStorage.getItem('lc700.state') || '{}');
  if (saved.F) F = Object.assign(DEFAULT_FILTERS(), saved.F);
  if (!['any', 'free', 'unchecked'].includes(F.paid)) F.paid = 'any';
  if (saved.sortSpec) sortSpec = saved.sortSpec;
  if (saved.pageSize) pageSize = saved.pageSize;
  if (saved.settings) settings = Object.assign(settings, saved.settings);
} catch (_) { /* ignore corrupt state */ }

const persist = () => localStorage.setItem('lc700.state', JSON.stringify({ F, sortSpec, pageSize, settings }));

// ---------------------------------------------------------------- filtering and sorting
const num = v => v === '' || v == null ? null : Number(v);

// Paid problems live in their own list; the free list holds everything else.
const inList = (p, list) => (p.paid === 'Yes') === (list === 'paid');

// LC700 = the top 200 Easy / 350 Medium / 150 Hard free problems, ranked by company count.
// Marking a problem as paid removes it from the set and the next free one takes its place.
let lc700Links = new Set();
function updateLC700() {
  lc700Links = new Set();
  for (const d of Object.keys(LC700_QUOTA)) {
    problems.filter(p => p.difficulty === d && p.paid !== 'Yes')
      .sort((a, b) => b.cc - a.cc || a.order - b.order)
      .slice(0, LC700_QUOTA[d]).forEach(p => lc700Links.add(p.link));
  }
}

function matches(p, f) {
  if (!inList(p, f.list)) return false;
  if (f.lc700 && !lc700Links.has(p.link)) return false;
  if (f.diff.length && !f.diff.includes(p.difficulty)) return false;
  if (f.done !== 'any' && p.done !== (f.done === 'yes')) return false;
  if (f.revisit !== 'any' && p.revisit !== (f.revisit === 'yes')) return false;
  if (f.notes !== 'any' && !!p.notes.trim() !== (f.notes === 'yes')) return false;
  switch (f.paid) {
    case 'free': if (p.paid !== 'No') return false; break;
    case 'unchecked': if (p.paid !== '') return false; break;
  }
  if (f.from && (!p.completedAt || p.completedAt < f.from)) return false;
  if (f.to && (!p.completedAt || p.completedAt > f.to)) return false;
  const rng = (v, lo, hi) => (lo === null || v >= lo) && (hi === null || v <= hi);
  if (!rng(p.acc, num(f.accMin), num(f.accMax))) return false;
  if (!rng(p.cc, num(f.ccMin), num(f.ccMax))) return false;
  if (!rng(p.tc, num(f.tcMin), num(f.tcMax))) return false;

  const inc = (map, set) => Object.keys(map).filter(k => map[k] === 'inc');
  const exc = map => Object.keys(map).filter(k => map[k] === 'exc');
  for (const [map, set, mode] of [[f.topics, p.topicSet, f.topicMode], [f.companies, p.companySet, f.companyMode]]) {
    const i = inc(map), e = exc(map);
    if (e.some(x => set.has(x))) return false;
    if (i.length && !(mode === 'all' ? i.every(x => set.has(x)) : i.some(x => set.has(x)))) return false;
  }

  const words = f.q.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length) {
    const hay = [];
    if (f.inTitle) hay.push(p.lower);
    if (f.inNotes) hay.push(p.notes.toLowerCase());
    if (f.inTopics) hay.push(p.topics.join(' ').toLowerCase());
    if (f.inCompanies) hay.push(p.companies.join(' ').toLowerCase());
    const text = hay.join('\n');
    if (!words.every(w => text.includes(w))) return false;
  }
  return true;
}

const SORTS = {
  order: { label: 'CSV order', get: p => p.order, def: 1 },
  title: { label: 'Title', get: p => p.lower, def: 1 },
  difficulty: { label: 'Difficulty', get: p => DIFF_RANK[p.difficulty] || 9, def: 1 },
  acc: { label: 'Acceptance', get: p => p.acc, def: -1 },
  cc: { label: 'Company count', get: p => p.cc, def: -1 },
  tc: { label: 'Topic count', get: p => p.tc, def: -1 },
  paid: { label: 'Paywall', get: p => p.paid === 'Yes' ? 2 : p.paid === 'No' ? 1 : 0, def: -1 },
  done: { label: 'Done', get: p => p.done ? 1 : 0, def: -1 },
  revisit: { label: 'Revisit', get: p => p.revisit ? 1 : 0, def: -1 },
  notes: { label: 'Notes length', get: p => p.notes.length, def: -1 },
  completedAt: { label: 'Completed date', get: p => p.completedAt, def: -1 },
};

function compare(a, b) {
  for (const { key, dir } of sortSpec) {
    const g = SORTS[key].get;
    const x = g(a), y = g(b);
    if (key === 'completedAt') {                 // blanks always last
      if (!x && !y) continue;
      if (!x) return 1; if (!y) return -1;
    }
    if (x < y) return -dir;
    if (x > y) return dir;
  }
  return a.order - b.order;
}

let filtered = [];
function computeFiltered() {
  filtered = problems.filter(p => matches(p, F));
  if (sortSpec.length) filtered.sort(compare);
}

// ---------------------------------------------------------------- filter panel
function syncFilterControls() {
  $('#f-q').value = F.q;
  for (const k of ['inTitle', 'inNotes', 'inTopics', 'inCompanies']) $('#f-' + k).checked = F[k];
  $$('#f-diff button').forEach(b => b.classList.toggle('on', F.diff.includes(b.dataset.d)));
  for (const k of ['done', 'revisit', 'notes', 'paid', 'topicMode', 'companyMode']) $('#f-' + k).value = F[k];
  for (const k of ['from', 'to', 'accMin', 'accMax', 'ccMin', 'ccMax', 'tcMin', 'tcMax']) $('#f-' + k).value = F[k];
  $('#pageSize').value = String(pageSize);
  $('#promptAfterOpen').checked = settings.promptAfterOpen;
}

function bindFilters() {
  const onChange = () => { page = 1; persist(); render(); };
  $('#f-q').addEventListener('input', e => { F.q = e.target.value; onChange(); });
  for (const k of ['inTitle', 'inNotes', 'inTopics', 'inCompanies'])
    $('#f-' + k).addEventListener('change', e => { F[k] = e.target.checked; onChange(); });
  $('#f-diff').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    const d = b.dataset.d;
    F.diff = F.diff.includes(d) ? F.diff.filter(x => x !== d) : [...F.diff, d];
    syncFilterControls(); onChange();
  });
  for (const k of ['done', 'revisit', 'notes', 'paid', 'topicMode', 'companyMode', 'from', 'to', 'accMin', 'accMax', 'ccMin', 'ccMax', 'tcMin', 'tcMax'])
    $('#f-' + k).addEventListener('input', e => { F[k] = e.target.value; if (k.endsWith('Mode')) renderPickers(); onChange(); });
  $('#quickDates').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    F.from = ymd(addDays(new Date(), -Number(b.dataset.days))); F.to = today();
    syncFilterControls(); onChange();
  });
  $('#resetFilters').addEventListener('click', () => { const list = F.list; F = DEFAULT_FILTERS(); F.list = list; syncFilterControls(); renderPickers(); onChange(); });
  $('#listTabs').addEventListener('click', e => {
    const b = e.target.closest('button[data-list]'); if (!b) return;
    F.list = b.dataset.list; if (F.list === 'paid') { F.paid = 'any'; $('#f-paid').value = 'any'; F.lc700 = false; }
    expanded = null; onChange();
  });
  // LC700: reset every other filter and show the 200 Easy / 350 Medium / 150 Hard set. Click again to clear.
  $('#lc700Btn').addEventListener('click', () => {
    const on = !F.lc700;
    F = DEFAULT_FILTERS(); F.lc700 = on;
    syncFilterControls(); renderPickers(); if (view !== 'problems') setView('problems'); onChange();
    if (on) toast(`LC700: ${lc700Links.size} problems (200 Easy · 350 Medium · 150 Hard)`);
  });
  $('#topicSearch').addEventListener('input', renderPickers);
  $('#companySearch').addEventListener('input', renderPickers);
  for (const [id, key] of [['topicList', 'topics'], ['companyList', 'companies']]) {
    $('#' + id).addEventListener('click', e => {
      const b = e.target.closest('button[data-n]'); if (!b) return;
      const n = b.dataset.n, cur = F[key][n];
      if (!cur) F[key][n] = 'inc'; else if (cur === 'inc') F[key][n] = 'exc'; else delete F[key][n];
      renderPickers(); onChange();
    });
  }
}

function renderPicker(listId, searchId, counts, map, selId) {
  const q = $('#' + searchId).value.toLowerCase().trim();
  const names = [...counts.keys()].sort((a, b) => (map[a] ? 0 : 1) - (map[b] ? 0 : 1) || counts.get(b) - counts.get(a) || a.localeCompare(b));
  const shown = names.filter(n => map[n] || !q || n.toLowerCase().includes(q));
  const LIMIT = 150;
  $('#' + listId).innerHTML = shown.slice(0, LIMIT).map(n =>
    `<button data-n="${esc(n)}" class="${map[n] || ''}">${esc(n)}<em>${counts.get(n)}</em></button>`).join('') +
    (shown.length > LIMIT ? `<span class="more">+${shown.length - LIMIT} more — search to narrow</span>` : '') +
    (!shown.length ? '<span class="more">No matches</span>' : '');
  const inc = Object.values(map).filter(v => v === 'inc').length, exc = Object.values(map).filter(v => v === 'exc').length;
  $('#' + selId).textContent = inc || exc ? `(+${inc} −${exc})` : '';
}
function renderPickers() {
  renderPicker('topicList', 'topicSearch', topicCounts, F.topics, 'topicSel');
  renderPicker('companyList', 'companySearch', companyCounts, F.companies, 'companySel');
}

// ---------------------------------------------------------------- sort bar
function bindSort() {
  $('#addSort').innerHTML = '<option value="">+ Add sort…</option>' +
    Object.entries(SORTS).map(([k, s]) => `<option value="${k}">${s.label}</option>`).join('');
  $('#addSort').addEventListener('change', e => {
    const k = e.target.value; e.target.value = '';
    if (!k) return;
    if (!sortSpec.some(s => s.key === k)) sortSpec.push({ key: k, dir: SORTS[k].def });
    page = 1; persist(); render();
  });
  $('#clearSort').addEventListener('click', () => { sortSpec = []; persist(); render(); });
  $('#sortChips').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    const i = Number(b.dataset.i);
    if (b.dataset.act === 'rm') sortSpec.splice(i, 1);
    else if (b.dataset.act === 'dir') sortSpec[i].dir *= -1;
    else if (b.dataset.act === 'up' && i > 0) [sortSpec[i - 1], sortSpec[i]] = [sortSpec[i], sortSpec[i - 1]];
    persist(); render();
  });
  $('#table thead').addEventListener('click', e => {
    const th = e.target.closest('th[data-sort]'); if (!th) return;
    const k = th.dataset.sort, i = sortSpec.findIndex(s => s.key === k);
    if (e.shiftKey) {
      if (i >= 0) sortSpec[i].dir *= -1; else sortSpec.push({ key: k, dir: SORTS[k].def });
    } else if (i === 0 && sortSpec.length === 1) sortSpec[0].dir *= -1;
    else sortSpec = [{ key: k, dir: i === 0 ? -sortSpec[0].dir : SORTS[k].def }];
    page = 1; persist(); render();
  });
}

function renderSortBar() {
  $('#sortChips').innerHTML = sortSpec.length
    ? sortSpec.map((s, i) => `<span class="chip">${i + 1}. ${SORTS[s.key].label}
        <button data-act="dir" data-i="${i}" title="Toggle direction">${s.dir > 0 ? '▲' : '▼'}</button>
        ${i > 0 ? `<button data-act="up" data-i="${i}" title="Make higher priority">⇧</button>` : ''}
        <button data-act="rm" data-i="${i}" title="Remove">×</button></span>`).join('')
    : '<span class="muted">CSV order (shift-click headers to combine sorts)</span>';
  $$('#table th[data-sort]').forEach(th => {
    const i = sortSpec.findIndex(s => s.key === th.dataset.sort);
    th.querySelector('.ind')?.remove();
    if (i >= 0) th.insertAdjacentHTML('beforeend', `<span class="ind">${sortSpec[i].dir > 0 ? '▲' : '▼'}${sortSpec.length > 1 ? i + 1 : ''}</span>`);
  });
}

// ---------------------------------------------------------------- table
function paidCell(p) {
  if (p.paid === 'Yes') return `<span class="badge paid">PAID</span> <button class="btn small" data-act="free" title="This is actually free">Unmark</button>`;
  const badge = p.paid === 'No' ? '<span class="badge free" title="Verified free">free</span>' : '<span class="muted" title="Not checked yet">–</span>';
  return `${badge} <button class="btn small" data-act="paid" title="Behind a paywall? Mark as Paid">Mark paid</button>`;
}

function detailRow(p) {
  const tags = (arr, kind) => arr.map(x => `<span class="tag" data-kind="${kind}" data-n="${esc(x)}">${esc(x)}</span>`).join('');
  return `<tr class="detail" data-link="${esc(p.link)}"><td colspan="10"><div class="detail-grid">
    <div>
      <h4>Topics (${p.tc})</h4><div class="taglist">${tags(p.topics, 'topics')}</div>
      <h4>Companies (${p.cc})</h4><div class="taglist">${tags(p.companies, 'companies')}</div>
    </div>
    <div class="fields">
      <div><label>Notes</label><textarea data-field="notes" placeholder="Approach, pitfalls, complexity…">${esc(p.notes)}</textarea></div>
      <div><label>Completed on</label><input type="date" data-field="completedAt" value="${esc(p.completedAt)}"></div>
      <div class="actions">
        <button class="btn small" data-act="done">${p.done ? 'Mark not done' : 'Mark done'}</button>
        <button class="btn small" data-act="revisit">${p.revisit ? 'Remove revisit flag' : 'Flag for revisit'}</button>
      </div>
    </div></div></td></tr>`;
}

function renderTable() {
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  page = Math.min(page, pages);
  const slice = filtered.slice((page - 1) * pageSize, page * pageSize);
  $('#count').textContent = `${filtered.length.toLocaleString()} of ${problems.length.toLocaleString()} problems` +
    ` · ${filtered.filter(p => p.done).length} done`;
  if (!slice.length) {
    $('#tbody').innerHTML = '<tr><td colspan="10" class="empty">No problems match the current filters.</td></tr>';
  } else {
    $('#tbody').innerHTML = slice.map(p => `<tr class="row ${p.done ? 'done' : ''}" data-link="${esc(p.link)}">
      <td class="c-done"><input type="checkbox" data-act="done" ${p.done ? 'checked' : ''} title="Mark done"></td>
      <td class="num" data-act="expand" style="cursor:pointer">${p.order + 1}</td>
      <td><span class="diff ${p.difficulty}">${p.difficulty[0] + p.difficulty.slice(1).toLowerCase()}</span></td>
      <td class="title"><a class="plink" href="${esc(p.link)}" target="_blank" rel="noopener">${p.paid === 'Yes' ? '<span class="lock" title="Paid">🔒</span>' : ''}${esc(p.title)}</a>
        <div class="topics">${p.topics.map(t => `<span class="tag" data-kind="topics" data-n="${esc(t)}">${esc(t)}</span>`).join('')}</div></td>
      <td class="num">${isNaN(p.acc) ? '–' : p.acc.toFixed(2)}</td>
      <td class="num">${p.cc}</td>
      <td class="paycell">${paidCell(p)}</td>
      <td class="c-rev"><button class="iconbtn ${p.revisit ? 'on' : ''}" data-act="revisit" title="Toggle revisit">⚑</button></td>
      <td class="c-rev"><button class="iconbtn note ${p.notes.trim() ? 'on' : ''}" data-act="expand" title="${p.notes.trim() ? esc(p.notes.slice(0, 120)) : 'Details and notes'}">✎</button></td>
      <td>${esc(p.completedAt) || '<span class="muted">–</span>'}</td>
    </tr>` + (expanded === p.link ? detailRow(p) : '')).join('');
  }
  // pager
  const btn = (label, pg, dis, cls = '') => `<button class="btn small pg ${cls}" data-pg="${pg}" ${dis ? 'disabled' : ''}>${label}</button>`;
  let nums = [];
  for (let i = Math.max(1, page - 2); i <= Math.min(pages, page + 2); i++) nums.push(btn(i, i, false, i === page ? 'primary' : ''));
  $('#pager').innerHTML = pages > 1
    ? btn('«', 1, page === 1) + btn('‹', page - 1, page === 1) + nums.join('') + btn('›', page + 1, page === pages) + btn('»', pages, page === pages) +
      `<span class="muted">page ${page} / ${pages}</span>`
    : '';
}

function bindTable() {
  $('#tbody').addEventListener('click', e => {
    const tag = e.target.closest('.tag[data-kind]');
    if (tag) {
      const map = F[tag.dataset.kind];
      map[tag.dataset.n] = 'inc'; page = 1; persist(); renderPickers(); render();
      return;
    }
    const plink = e.target.closest('a.plink');
    if (plink) { const p = byLink.get(plink.closest('tr').dataset.link); pending = p; return; }
    const el = e.target.closest('[data-act]'); if (!el) return;
    const tr = el.closest('tr'); const p = byLink.get(tr.dataset.link);
    switch (el.dataset.act) {
      case 'expand': expanded = expanded === p.link ? null : p.link; renderTable(); break;
      case 'done': {
        const done = el.type === 'checkbox' ? el.checked : !p.done;
        update(p, done ? { done: true, completedAt: p.completedAt || today() } : { done: false, completedAt: '' });
        break;
      }
      case 'revisit': update(p, { revisit: !p.revisit }); break;
      case 'paid': update(p, { paid: 'Yes' }); toast(`Marked "${p.title}" as Paid`); break;
      case 'free': update(p, { paid: 'No' }); toast(`Unmarked "${p.title}"`); break;
    }
  });
  $('#tbody').addEventListener('change', e => {
    const f = e.target.dataset.field; if (!f) return;
    const p = byLink.get(e.target.closest('tr').dataset.link);
    if (f === 'notes') {
      update(p, { notes: e.target.value }, { silent: true });
      $(`tr.row[data-link="${CSS.escape(p.link)}"] .note`)?.classList.toggle('on', !!p.notes.trim());
    } else if (f === 'completedAt') {
      update(p, e.target.value ? { completedAt: e.target.value, done: true } : { completedAt: '' });
    }
  });
  $('#pager').addEventListener('click', e => {
    const b = e.target.closest('button[data-pg]'); if (!b || b.disabled) return;
    page = Number(b.dataset.pg); renderTable(); window.scrollTo({ top: 0 });
  });
  $('#pageSize').addEventListener('change', e => { pageSize = Number(e.target.value); page = 1; persist(); renderTable(); });
  $('#randomBtn').addEventListener('click', () => {
    const pool = filtered.filter(p => !p.done);
    if (!pool.length) return toast('No unsolved problems in the current results');
    const p = pool[Math.floor(Math.random() * pool.length)];
    pending = p; window.open(p.link, '_blank', 'noopener');
  });
  const setFilters = open => {
    $('#filters').classList.toggle('open', open);
    $('#backdrop').classList.toggle('show', open);
    $('#toggleFilters').setAttribute('aria-expanded', String(open));
  };
  $('#toggleFilters').addEventListener('click', () => setFilters(!$('#filters').classList.contains('open')));
  $('#closeFilters').addEventListener('click', () => setFilters(false));
  $('#backdrop').addEventListener('click', () => setFilters(false));
  document.addEventListener('keydown', e => { if (e.key === 'Escape') setFilters(false); });
}

// ---------------------------------------------------------------- paywall prompt after opening a link
function showBanner() {
  if (!pending || !settings.promptAfterOpen) { pending = null; return; }
  const p = pending; pending = null;
  if (p.paid !== '') return;       // already classified
  const b = $('#banner');
  b.innerHTML = `<span>Was <b>${esc(p.title)}</b> behind a paywall?</span>
    <button class="btn danger" data-a="paid">Yes, mark Paid</button>
    <button class="btn" data-a="free">No, it's free</button>
    <button class="btn" data-a="skip">Dismiss</button>`;
  b.classList.remove('hidden');
  b.onclick = e => {
    const a = e.target.dataset.a; if (!a) return;
    b.classList.add('hidden');
    if (a === 'paid') update(p, { paid: 'Yes' });
    if (a === 'free') update(p, { paid: 'No' });
  };
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(showBanner, 200); });
window.addEventListener('focus', () => setTimeout(showBanner, 200));

// ---------------------------------------------------------------- overall progress bar (top)
function refreshChrome() {
  updateLC700();
  const pool = problems.filter(p => p.paid !== 'Yes');       // paid problems are tracked separately
  const done = pool.filter(p => p.done);
  const by = d => done.filter(p => p.difficulty === d).length;
  $('#overall').innerHTML = `<span><b>${done.length}</b> / ${pool.length} (${fmtPct(done.length, pool.length)})</span>
    <span class="bar"><i style="width:${100 * by('EASY') / pool.length}%;background:var(--easy)"></i><i style="width:${100 * by('MEDIUM') / pool.length}%;background:var(--medium)"></i><i style="width:${100 * by('HARD') / pool.length}%;background:var(--hard)"></i></span>
    <span>E ${by('EASY')} · M ${by('MEDIUM')} · H ${by('HARD')}</span>`;
  const lcDone = problems.filter(p => p.done && lc700Links.has(p.link)).length;
  $('#lc700Sub').textContent = `${lcDone}/${lc700Links.size}`;
  $('#lc700Btn').classList.toggle('on', F.lc700);
  $('#cntFree').textContent = `(${pool.length})`;
  $('#cntPaid').textContent = `(${problems.length - pool.length})`;
  $$('#listTabs button').forEach(b => b.classList.toggle('active', b.dataset.list === F.list));
  $('#f-paid').disabled = F.list === 'paid';
}

// ---------------------------------------------------------------- analytics
const an = { scope: 'all', gran: 'day', range: '90', tSort: 'total', tMin: '5', tLimit: '30', cSort: 'total', cMin: '5', cLimit: '30', cumRange: 'all' };

function svgBars(data, { color = 'var(--accent)', h = 200, labelEvery = 1, fmt = v => v } = {}) {
  const W = 760, padL = 30, padB = 22, padT = 8, n = data.length || 1;
  const max = Math.max(1, ...data.map(d => d.value));
  const step = Math.pow(10, Math.floor(Math.log10(max))); const top = Math.ceil(max / step) * step;
  const bw = (W - padL) / n, ih = h - padB - padT;
  let s = `<svg viewBox="0 0 ${W} ${h}" width="100%" role="img">`;
  for (let i = 0; i <= 4; i++) {
    const y = padT + ih - ih * i / 4;
    s += `<line class="grid" x1="${padL}" x2="${W}" y1="${y}" y2="${y}"/><text x="${padL - 4}" y="${y + 4}" text-anchor="end">${Math.round(top * i / 4 * 10) / 10}</text>`;
  }
  data.forEach((d, i) => {
    const bh = ih * d.value / top, x = padL + i * bw;
    s += `<rect x="${x + bw * .12}" y="${padT + ih - bh}" width="${bw * .76}" height="${bh}" fill="${color}" rx="1"><title>${esc(d.label)}: ${fmt(d.value)}</title></rect>`;
    if (i % labelEvery === 0) s += `<text x="${x + bw / 2}" y="${h - 6}" text-anchor="middle">${esc(d.short || d.label)}</text>`;
  });
  return s + '</svg>';
}

function svgLine(data, { color = 'var(--accent)', h = 200, labelEvery = 1 } = {}) {
  const W = 760, padL = 36, padB = 22, padT = 8, n = data.length;
  if (!n) return '<div class="empty">No data</div>';
  const max = Math.max(1, ...data.map(d => d.value));
  const step = Math.pow(10, Math.floor(Math.log10(max))); const top = Math.ceil(max / step) * step;
  const ih = h - padB - padT, iw = W - padL - 6;
  const X = i => padL + (n === 1 ? iw / 2 : iw * i / (n - 1)), Y = v => padT + ih - ih * v / top;
  let s = `<svg viewBox="0 0 ${W} ${h}" width="100%" role="img">`;
  for (let i = 0; i <= 4; i++) {
    const y = padT + ih - ih * i / 4;
    s += `<line class="grid" x1="${padL}" x2="${W}" y1="${y}" y2="${y}"/><text x="${padL - 4}" y="${y + 4}" text-anchor="end">${Math.round(top * i / 4)}</text>`;
  }
  const pts = data.map((d, i) => `${X(i)},${Y(d.value)}`).join(' ');
  s += `<polygon points="${X(0)},${padT + ih} ${pts} ${X(n - 1)},${padT + ih}" fill="${color}" opacity=".15"/>
        <polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2"/>`;
  data.forEach((d, i) => {
    if (n <= 60) s += `<circle cx="${X(i)}" cy="${Y(d.value)}" r="2.5" fill="${color}"><title>${esc(d.label)}: ${d.value}</title></circle>`;
    if (i % labelEvery === 0) s += `<text x="${X(i)}" y="${h - 6}" text-anchor="middle">${esc(d.short || d.label)}</text>`;
  });
  return s + '</svg>';
}

function svgDonut(parts, size = 150) {
  const total = parts.reduce((a, b) => a + b.value, 0), r = 56, C = 2 * Math.PI * r;
  let off = 0, s = `<svg viewBox="0 0 150 150" width="${size}" height="${size}"><circle cx="75" cy="75" r="${r}" fill="none" stroke="var(--surface2)" stroke-width="20"/>`;
  if (total) for (const p of parts) {
    const len = C * p.value / total;
    s += `<circle cx="75" cy="75" r="${r}" fill="none" stroke="${p.color}" stroke-width="20" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-off}" transform="rotate(-90 75 75)"><title>${esc(p.label)}: ${p.value}</title></circle>`;
    off += len;
  }
  return s + `<text x="75" y="73" text-anchor="middle" style="font-size:22px;font-weight:700;fill:var(--text)">${total}</text><text x="75" y="90" text-anchor="middle">solved</text></svg>`;
}

function svgHeatmap(counts) {
  const end = new Date(); const endDow = (end.getDay() + 6) % 7;     // Monday = 0
  const start = addDays(end, -(52 * 7 + endDow));
  const cell = 12, gap = 3, W = 53 * (cell + gap) + 30, H = 7 * (cell + gap) + 20;
  let s = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img">`;
  ['Mon', 'Wed', 'Fri'].forEach((d, i) => s += `<text x="0" y="${20 + i * 2 * (cell + gap) + 10}">${d}</text>`);
  let lastMonth = -1;
  for (let w = 0; w < 53; w++) for (let d = 0; d < 7; d++) {
    const date = addDays(start, w * 7 + d); if (date > end) continue;
    const key = ymd(date), c = counts.get(key) || 0;
    const x = 30 + w * (cell + gap), y = 14 + d * (cell + gap);
    if (d === 0 && date.getMonth() !== lastMonth) { lastMonth = date.getMonth(); s += `<text x="${x}" y="10">${date.toLocaleString('en', { month: 'short' })}</text>`; }
    const op = c === 0 ? 0 : Math.min(1, .3 + c * .17);
    s += `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" rx="2" fill="${c ? 'var(--ok)' : 'var(--surface2)'}" ${c ? `fill-opacity="${op}"` : ''}><title>${key}: ${c} solved</title></rect>`;
  }
  return s + '</svg>';
}

function bucketStart(d, gran) {
  if (gran === 'day') return ymd(d);
  if (gran === 'week') return ymd(addDays(d, -((d.getDay() + 6) % 7)));
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-01`;
}
function nextBucket(d, gran) {
  if (gran === 'day') return addDays(d, 1);
  if (gran === 'week') return addDays(d, 7);
  return new Date(d.getFullYear(), d.getMonth() + 1, 1, 12);
}

function activitySeries(rows, gran, range) {
  const counts = new Map();
  rows.forEach(p => { if (p.done && p.completedAt) counts.set(p.completedAt, (counts.get(p.completedAt) || 0) + 1); });
  const dates = [...counts.keys()].sort();
  const end = new Date();
  let start = range === 'all' ? (dates.length ? parseYMD(dates[0]) : end) : addDays(end, -Number(range) + 1);
  const buckets = new Map();
  for (let d = parseYMD(bucketStart(start, gran)); d <= end; d = nextBucket(d, gran)) buckets.set(ymd(d), 0);
  for (const [date, c] of counts) { const k = bucketStart(parseYMD(date), gran); if (buckets.has(k)) buckets.set(k, buckets.get(k) + c); }
  return [...buckets].map(([k, v]) => {
    const d = parseYMD(k);
    const short = gran === 'month' ? d.toLocaleString('en', { month: 'short', year: '2-digit' }) : `${d.getMonth() + 1}/${d.getDate()}`;
    return { label: gran === 'week' ? `Week of ${k}` : gran === 'month' ? k.slice(0, 7) : k, short, value: v };
  });
}

function cumulativeSeries(rows, range) {
  const dated = rows.filter(p => p.done && p.completedAt).map(p => p.completedAt).sort();
  if (!dated.length) return [];
  const before = range === 'all' ? 0 : dated.filter(d => d < ymd(addDays(new Date(), -Number(range) + 1))).length;
  const counts = new Map(); dated.forEach(d => counts.set(d, (counts.get(d) || 0) + 1));
  const start = range === 'all' ? parseYMD(dated[0]) : addDays(new Date(), -Number(range) + 1);
  const out = []; let run = before;
  for (let d = start; ymd(d) <= today(); d = addDays(d, 1)) {
    run += counts.get(ymd(d)) || 0;
    out.push({ label: ymd(d), short: `${d.getMonth() + 1}/${d.getDate()}`, value: run });
  }
  return out;
}

function streaks(rows) {
  const set = new Set(rows.filter(p => p.done && p.completedAt).map(p => p.completedAt));
  let cur = 0, d = new Date();
  if (!set.has(ymd(d))) d = addDays(d, -1);
  while (set.has(ymd(d))) { cur++; d = addDays(d, -1); }
  let best = 0, run = 0, prev = null;
  for (const s of [...set].sort()) {
    run = prev && ymd(addDays(parseYMD(prev), 1)) === s ? run + 1 : 1;
    best = Math.max(best, run); prev = s;
  }
  return { cur, best, days: set.size };
}

function groupStats(rows, field) {
  const m = new Map();
  for (const p of rows) for (const k of p[field]) {
    let s = m.get(k); if (!s) m.set(k, s = { name: k, total: 0, done: 0, revisit: 0 });
    s.total++; if (p.done) s.done++; if (p.revisit) s.revisit++;
  }
  return [...m.values()];
}

function groupCard(title, rows, field, p, filterKey) {
  const sortBy = an[p + 'Sort'], min = Number(an[p + 'Min']), limit = an[p + 'Limit'];
  const pctOf = s => s.done / s.total;
  const sorters = {
    total: (a, b) => b.total - a.total,
    done: (a, b) => b.done - a.done || b.total - a.total,
    remaining: (a, b) => (b.total - b.done) - (a.total - a.done),
    lowest: (a, b) => pctOf(a) - pctOf(b) || b.total - a.total,
    highest: (a, b) => pctOf(b) - pctOf(a) || b.total - a.total,
    revisit: (a, b) => b.revisit - a.revisit,
  };
  let list = groupStats(rows, field).filter(s => s.total >= min).sort((a, b) => sorters[sortBy](a, b) || a.name.localeCompare(b.name));
  const all = list.length;
  if (limit !== 'all') list = list.slice(0, Number(limit));
  const opt = (v, cur, l) => `<option value="${v}" ${String(cur) === String(v) ? 'selected' : ''}>${l}</option>`;
  return `<div class="card s6"><div class="card-head"><h3>${title} <span class="muted">(${all})</span></h3><div class="ctl">
    <select data-an="${p}Sort">${[['total', 'Most problems'], ['done', 'Most solved'], ['remaining', 'Most remaining'], ['lowest', 'Lowest completion'], ['highest', 'Highest completion'], ['revisit', 'Most revisit']].map(([v, l]) => opt(v, sortBy, l)).join('')}</select>
    min <select data-an="${p}Min">${[1, 3, 5, 10, 25, 50].map(v => opt(v, an[p + 'Min'], v)).join('')}</select>
    show <select data-an="${p}Limit">${[10, 30, 50, 100, 'all'].map(v => opt(v, limit, v)).join('')}</select></div></div>
    <div class="scroll">${list.map(s => `<div class="prow"><div class="nm" data-go="${filterKey}" data-n="${esc(s.name)}" title="Show these problems">${esc(s.name)}</div>
      <div class="bar"><i style="width:${100 * s.done / s.total}%;background:var(--ok)"></i></div>
      <div class="val">${s.done}/${s.total} · ${fmtPct(s.done, s.total)}</div></div>`).join('') || '<div class="empty">Nothing matches</div>'}</div></div>`;
}

function renderAnalytics() {
  const rows = an.scope === 'all' ? problems
    : an.scope === 'filtered' ? filtered
    : an.scope === 'lc700' ? problems.filter(p => lc700Links.has(p.link))
    : problems.filter(p => p.paid !== 'Yes');
  const done = rows.filter(p => p.done);
  const st = streaks(rows);
  const d7 = ymd(addDays(new Date(), -6)), d30 = ymd(addDays(new Date(), -29));
  const in7 = done.filter(p => p.completedAt >= d7).length, in30 = done.filter(p => p.completedAt >= d30).length;
  const undated = done.filter(p => !p.completedAt).length;
  const paidCt = problems.filter(p => p.paid === 'Yes').length, freeCt = problems.filter(p => p.paid === 'No').length;
  const opt = (v, cur, l) => `<option value="${v}" ${String(cur) === String(v) ? 'selected' : ''}>${l}</option>`;

  const diffRows = ['EASY', 'MEDIUM', 'HARD'].map(d => {
    const all = rows.filter(p => p.difficulty === d), dn = all.filter(p => p.done);
    return { d, total: all.length, done: dn.length, revisit: all.filter(p => p.revisit).length };
  });

  const act = activitySeries(rows, an.gran, an.range);
  const cum = cumulativeSeries(rows, an.cumRange);
  const wd = [0, 0, 0, 0, 0, 0, 0];
  done.forEach(p => { if (p.completedAt) wd[(parseYMD(p.completedAt).getDay() + 6) % 7]++; });
  const wdLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const heat = new Map(); done.forEach(p => { if (p.completedAt) heat.set(p.completedAt, (heat.get(p.completedAt) || 0) + 1); });

  const revisit = rows.filter(p => p.revisit).sort((a, b) => (a.done - b.done) || a.order - b.order);
  const recent = done.filter(p => p.completedAt).sort((a, b) => b.completedAt.localeCompare(a.completedAt) || b.order - a.order).slice(0, 12);
  const noted = rows.filter(p => p.notes.trim()).length;

  // average acceptance and company count of solved vs unsolved
  const avg = (arr, f) => arr.length ? arr.reduce((a, p) => a + f(p), 0) / arr.length : 0;
  const rem = rows.filter(p => !p.done);

  $('#view-analytics').innerHTML = `
    <div class="scopebar"><b>Scope:</b>
      <select data-an="scope">${opt('free', an.scope, 'Free list')}${opt('lc700', an.scope, 'LC700 set')}${opt('all', an.scope, 'Free + paid')}${opt('filtered', an.scope, `Current filtered set (${filtered.length})`)}</select>
      <span>${rows.length} problems</span></div>

    <div class="kpis">
      <div class="kpi"><div class="l">Solved</div><div class="v">${done.length}</div><div class="s">${fmtPct(done.length, rows.length)} of ${rows.length}</div></div>
      <div class="kpi"><div class="l">Remaining</div><div class="v">${rows.length - done.length}</div><div class="s">${fmtPct(rows.length - done.length, rows.length)} of scope</div></div>
      <div class="kpi"><div class="l">Current streak</div><div class="v">${st.cur}<small class="muted"> d</small></div><div class="s">best ${st.best} d · ${st.days} active days</div></div>
      <div class="kpi"><div class="l">Last 7 / 30 days</div><div class="v">${in7} / ${in30}</div><div class="s">${(in30 / 30).toFixed(2)} per day (30d)</div></div>
      <div class="kpi"><div class="l">To revisit</div><div class="v">${rows.filter(p => p.revisit).length}</div><div class="s">${rows.filter(p => p.revisit && !p.done).length} not yet done</div></div>
      <div class="kpi"><div class="l">With notes</div><div class="v">${noted}</div><div class="s">${fmtPct(noted, done.length)} of solved</div></div>
      <div class="kpi"><div class="l">Paywall</div><div class="v">${paidCt}</div><div class="s">${freeCt} verified free · ${rows.length - paidCt - freeCt} unchecked</div></div>
    </div>

    <div class="card s6"><div class="card-head"><h3>Progress by difficulty</h3></div>
      ${diffRows.map(r => `<div class="prow"><div class="nm" style="cursor:default"><span class="diff ${r.d}">${r.d[0] + r.d.slice(1).toLowerCase()}</span></div>
        <div class="bar"><i style="width:${r.total ? 100 * r.done / r.total : 0}%;background:${DIFF_COLOR[r.d]}"></i></div>
        <div class="val">${r.done}/${r.total} · ${fmtPct(r.done, r.total)}</div></div>`).join('')}
      <div class="legend" style="margin-top:12px"><span>Avg. acceptance — solved: <b>${avg(done, p => p.acc).toFixed(2)}</b>, remaining: <b>${avg(rem, p => p.acc).toFixed(2)}</b></span>
      <span>Avg. companies — solved: <b>${avg(done, p => p.cc).toFixed(0)}</b>, remaining: <b>${avg(rem, p => p.cc).toFixed(0)}</b></span></div>
    </div>

    <div class="card s6"><div class="card-head"><h3>Solved by difficulty</h3></div>
      <div class="donutwrap">${svgDonut(diffRows.map(r => ({ label: r.d, value: r.done, color: DIFF_COLOR[r.d] })))}
      <div class="legend" style="flex-direction:column;gap:6px">${diffRows.map(r => `<span><i style="background:${DIFF_COLOR[r.d]}"></i>${r.d[0] + r.d.slice(1).toLowerCase()}: ${r.done}</span>`).join('')}
        <span><i style="background:var(--surface2);border:1px solid var(--border)"></i>Remaining: ${rows.length - done.length}</span></div></div>
    </div>

    <div class="card"><div class="card-head"><h3>Activity (last year)</h3><span class="muted">${undated ? undated + ' solved without a date are not shown' : ''}</span></div>
      <div style="overflow-x:auto"><div style="min-width:700px">${svgHeatmap(heat)}</div></div></div>

    <div class="card s8"><div class="card-head"><h3>Problems solved</h3><div class="ctl">
      <select data-an="gran">${opt('day', an.gran, 'per day')}${opt('week', an.gran, 'per week')}${opt('month', an.gran, 'per month')}</select>
      <select data-an="range">${opt('30', an.range, 'last 30 days')}${opt('90', an.range, 'last 90 days')}${opt('365', an.range, 'last year')}${opt('all', an.range, 'all time')}</select></div></div>
      ${svgBars(act, { labelEvery: Math.ceil(act.length / 14) })}</div>

    <div class="card s4"><div class="card-head"><h3>By weekday</h3></div>
      ${svgBars(wd.map((v, i) => ({ label: wdLabels[i], value: v })), { color: 'var(--secondary, #7c5cd8)', h: 200 })}</div>

    <div class="card"><div class="card-head"><h3>Cumulative solved</h3><div class="ctl">
      <select data-an="cumRange">${opt('30', an.cumRange, 'last 30 days')}${opt('90', an.cumRange, 'last 90 days')}${opt('365', an.cumRange, 'last year')}${opt('all', an.cumRange, 'all time')}</select></div></div>
      ${svgLine(cum, { color: 'var(--ok)', labelEvery: Math.ceil(cum.length / 14) })}</div>

    ${groupCard('Topics', rows, 'topics', 't', 'topics')}
    ${groupCard('Companies', rows, 'companies', 'c', 'companies')}

    <div class="card s6"><div class="card-head"><h3>Revisit queue <span class="muted">(${revisit.length})</span></h3></div>
      <div class="scroll"><ul class="list">${revisit.map(p => `<li><span><a class="plink" data-pl="${esc(p.link)}" href="${esc(p.link)}" target="_blank" rel="noopener">${esc(p.title)}</a>
        <span class="diff ${p.difficulty}">${p.difficulty[0]}</span></span><span class="m">${p.done ? 'done ' + esc(p.completedAt) : 'not done'}</span></li>`).join('') || '<li class="muted">Flag problems with ⚑ to build a revisit list.</li>'}</ul></div></div>

    <div class="card s6"><div class="card-head"><h3>Recently solved</h3></div>
      <ul class="list">${recent.map(p => `<li><span><a class="plink" data-pl="${esc(p.link)}" href="${esc(p.link)}" target="_blank" rel="noopener">${esc(p.title)}</a>
        <span class="diff ${p.difficulty}">${p.difficulty[0]}</span></span><span class="m">${esc(p.completedAt)}</span></li>`).join('') || '<li class="muted">Nothing solved yet.</li>'}</ul></div>`;
}

function bindAnalytics() {
  const v = $('#view-analytics');
  v.addEventListener('change', e => {
    const k = e.target.dataset.an; if (!k) return;
    an[k] = e.target.value; renderAnalytics();
  });
  v.addEventListener('click', e => {
    const pl = e.target.closest('a.plink[data-pl]');
    if (pl) { pending = byLink.get(pl.dataset.pl); return; }
    const go = e.target.closest('[data-go]'); if (!go) return;
    F[go.dataset.go][go.dataset.n] = 'inc';
    page = 1; persist(); setView('problems'); renderPickers(); render();
  });
}

// ---------------------------------------------------------------- views
let view = 'problems';
function setView(v) {
  view = v;
  $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.view === v));
  $('#view-problems').classList.toggle('hidden', v !== 'problems');
  $('#view-analytics').classList.toggle('hidden', v !== 'analytics');
  render();
}

function render() {
  refreshChrome();
  computeFiltered();
  if (view === 'problems') { renderSortBar(); renderTable(); }
  else renderAnalytics();
}

// ---------------------------------------------------------------- init
async function init() {
  $$('.tab').forEach(t => t.addEventListener('click', () => setView(t.dataset.view)));
  $('#promptAfterOpen').addEventListener('change', e => { settings.promptAfterOpen = e.target.checked; persist(); });
  $('#reloadBtn').addEventListener('click', async () => {
    try { await loadData(); renderPickers(); render(); toast('Reloaded from CSV'); } catch (e) { toast(e.message, true); }
  });
  bindFilters(); bindSort(); bindTable(); bindAnalytics();
  try { await loadData(); } catch (e) { $('#tbody').innerHTML = `<tr><td colspan="10" class="empty">${esc(e.message)} — is the server running?</td></tr>`; return; }
  syncFilterControls(); renderPickers(); render();
}
init();
