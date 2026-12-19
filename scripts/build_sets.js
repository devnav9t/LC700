// Builds Problem_Sets.json: the LC350 / LC250 / LC150 / LC75 practice sets that sit beside the LC750 plan.
//
// Rules
//  - Only free problems (Paid != "Yes").
//  - ~45% of each set (per difficulty) comes from LC750, the rest from free problems outside LC750.
//  - Sets never share a problem with each other (including LC750 ones, as the pools are large enough).
//  - Variety: candidates are interleaved round-robin across primary patterns (higher company count first
//    within a pattern) and dealt out to the sets in proportion to their size, so every set gets a spread
//    of patterns and popularity instead of one set taking all the best problems.
//  - Output order is the CSV order ("default order"); no waves or pattern ordering.
//
// Usage: node scripts/build_sets.js      (deterministic: same inputs -> same output)
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const CSV = path.join(ROOT, 'unique_questions.csv');
const PLAN = path.join(ROOT, 'Question_Bank_750_Ordered_5_Waves.csv');
const OUT = path.join(ROOT, 'Problem_Sets.json');

const SETS = [
  { id: 'lc350', name: 'LC350', mix: { EASY: 100, MEDIUM: 175, HARD: 75 } },
  { id: 'lc250', name: 'LC250', mix: { EASY: 75, MEDIUM: 125, HARD: 50 } },
  { id: 'lc150', name: 'LC150', mix: { EASY: 35, MEDIUM: 70, HARD: 45 } },
  { id: 'lc75', name: 'LC75', mix: { EASY: 20, MEDIUM: 40, HARD: 15 } },
];
const PLAN_SHARE = 0.45;           // target share from LC750 (must land in 40-50%)

function parseCSV(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows = []; let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; } else field += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(field); field = ''; rows.push(row); row = []; }
    else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => !(r.length === 1 && r[0] === ''));
}
const readTable = file => {
  const t = parseCSV(fs.readFileSync(file, 'utf8')), h = t[0].map(s => s.trim());
  return t.slice(1).map(r => Object.fromEntries(h.map((c, i) => [c, r[i] == null ? '' : r[i]])));
};

const problems = readTable(CSV).map((r, order) => ({
  order, link: r.Link, diff: r.Difficulty.toUpperCase(), paid: r.Paid === 'Yes',
  cc: parseInt(r['Company Count'], 10) || 0, pattern: r['Primary Pattern'] || '(none)',
}));
const planLinks = new Set(readTable(PLAN).map(r => r.Link));

// Interleave candidates across patterns: round 1 takes the best of every pattern, round 2 the next best, ...
function roundRobin(list) {
  const byPattern = new Map();
  for (const p of list) { if (!byPattern.has(p.pattern)) byPattern.set(p.pattern, []); byPattern.get(p.pattern).push(p); }
  const queues = [...byPattern.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([, q]) => q.sort((a, b) => b.cc - a.cc || a.order - b.order));
  const out = [];
  for (let round = 0; queues.some(q => round < q.length); round++) for (const q of queues) if (round < q.length) out.push(q[round]);
  return out;
}

// Deal items to sets in proportion to their remaining quota (largest remaining share first).
function deal(items, quotas) {
  const left = { ...quotas }, got = Object.fromEntries(Object.keys(quotas).map(k => [k, []]));
  for (const item of items) {
    const open = Object.keys(left).filter(k => left[k] > 0);
    if (!open.length) break;
    open.sort((a, b) => left[b] / quotas[b] - left[a] / quotas[a] || quotas[b] - quotas[a]);
    got[open[0]].push(item); left[open[0]]--;
  }
  const short = Object.entries(left).filter(([, n]) => n > 0);
  if (short.length) throw new Error('Not enough candidates: ' + JSON.stringify(short));
  return got;
}

const chosen = Object.fromEntries(SETS.map(s => [s.id, []]));
const fromPlan = Object.fromEntries(SETS.map(s => [s.id, 0]));
for (const diff of ['EASY', 'MEDIUM', 'HARD']) {
  const free = problems.filter(p => p.diff === diff && !p.paid);
  const pools = { plan: roundRobin(free.filter(p => planLinks.has(p.link))), other: roundRobin(free.filter(p => !planLinks.has(p.link))) };
  const planQuota = {}, otherQuota = {};
  for (const s of SETS) { planQuota[s.id] = Math.round(s.mix[diff] * PLAN_SHARE); otherQuota[s.id] = s.mix[diff] - planQuota[s.id]; }
  const a = deal(pools.plan, planQuota), b = deal(pools.other, otherQuota);
  for (const s of SETS) { chosen[s.id].push(...a[s.id], ...b[s.id]); fromPlan[s.id] += a[s.id].length; }
}

// ---- validate ----
const seen = new Map();
for (const s of SETS) {
  const list = chosen[s.id], size = Object.values(s.mix).reduce((x, y) => x + y, 0);
  if (list.length !== size) throw new Error(`${s.name}: ${list.length} != ${size}`);
  for (const d of Object.keys(s.mix)) if (list.filter(p => p.diff === d).length !== s.mix[d]) throw new Error(`${s.name}: ${d} mix wrong`);
  const share = fromPlan[s.id] / size;
  if (share < 0.4 || share > 0.5) throw new Error(`${s.name}: LC750 share ${share}`);
  for (const p of list) {
    if (p.paid) throw new Error('paid problem in ' + s.name);
    if (seen.has(p.link)) throw new Error(`${p.link} appears in ${seen.get(p.link)} and ${s.name}`);
    seen.set(p.link, s.name);
  }
}

const doc = {
  metadata: {
    name: 'LC practice sets (beside LC750)',
    rules: [
      'Free problems only.',
      'About 45% of each set comes from LC750 and the rest from free problems outside LC750.',
      'No problem appears in more than one of these sets.',
      'Problems are interleaved across primary patterns so every set gets a spread of patterns; there is no wave or pattern ordering, the default order is the CSV order.',
    ],
    generated_by: 'scripts/build_sets.js',
  },
  sets: SETS.map(s => {
    const list = chosen[s.id].sort((a, b) => a.order - b.order);
    return {
      id: s.id, name: s.name, size: list.length,
      mix: { easy: s.mix.EASY, medium: s.mix.MEDIUM, hard: s.mix.HARD },
      from_lc750: fromPlan[s.id], from_other: list.length - fromPlan[s.id],
      links: list.map(p => p.link),
    };
  }),
};
fs.writeFileSync(OUT, JSON.stringify(doc, null, 2) + '\n', 'utf8');
for (const s of doc.sets) {
  const pats = new Set(s.links.map(l => problems.find(p => p.link === l).pattern));
  console.log(`${s.name}: ${s.size} (E${s.mix.easy}/M${s.mix.medium}/H${s.mix.hard}) · ${s.from_lc750} from LC750 (${(100 * s.from_lc750 / s.size).toFixed(1)}%) · ${pats.size} patterns`);
}
console.log(`${seen.size} distinct problems across the sets -> ${path.relative(ROOT, OUT)}`);
