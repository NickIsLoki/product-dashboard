/* reLink Product Dashboard — engine (runs in the browser's worker; Node runs the same file for tests and seeding).
   One pass from Salesforce exports (or the Product Dashboard workbook itself) + the previous run state to
   everything the dashboard shows: stage / age / channel by hub, triage, materials, listing lines, week over week. */
(function (root) {
'use strict';
const ENGINE_VERSION = '1.0.0';

/* ---------- small helpers ---------- */
const NA = new Set(['', '#N/A', 'N/A', 'NA', 'NULL', 'NaN', 'None', 'n/a', 'nan', 'null', '#VALUE!', '#REF!']);
const blank = v => v == null || (typeof v === 'number' && Number.isNaN(v)) || (typeof v === 'string' && NA.has(v.trim()));
const txt = v => blank(v) ? '' : String(v).trim();
const num = v => { if (blank(v)) return NaN; if (typeof v === 'number') return v; if (typeof v === 'boolean') return v ? 1 : 0; const n = Number(String(v).replace(/[$,\s]/g, '')); return Number.isNaN(n) ? NaN : n; };
const n0 = v => { const n = num(v); return Number.isNaN(n) ? 0 : n; };
const bool = v => v === true || v === 1 || /^(true|yes|1)$/i.test(txt(v));
const r2 = v => Math.round(v * 100) / 100;
const norm = h => String(h == null ? '' : h).trim().toLowerCase().replace(/^lsc1__/, '').replace(/__c$/, '').replace(/__r\./g, '.').replace(/[^a-z0-9]/g, '');

/* ---------- CSV (RFC 4180: BOM, quotes, newlines inside quotes) ---------- */
function decode(buf) {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(u8); } catch { return new TextDecoder('windows-1252').decode(u8); }
}
function parseCSV(text) {
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  const rows = []; let row = [], f = '', q = false, i = 0; const n = text.length;
  while (i < n) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i += 2; continue; } q = false; i++; continue; } f += c; i++; continue; }
    if (c === '"' && f === '') { q = true; i++; continue; }
    if (c === ',') { row.push(f); f = ''; i++; continue; }
    if (c === '\r') { i++; continue; }
    if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; i++; continue; }
    f += c; i++;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  while (rows.length && rows[rows.length - 1].every(x => x === '')) rows.pop();
  return rows;                                   // array of arrays, first row = header
}

/* ---------- what each input looks like (Data Loader / Workbench API names or report labels) ---------- */
const FIELDS = {
  inv: {
    sku: ['name', 'inventoryinventorynumber', 'inventorynumber'], status: ['inventorystatus'], stage: ['stage'],
    acc: ['accessiblequantity'], hold: ['holdquantity'], cost: ['specificcost'], lp: ['inventorylistprice', 'listprice'],
    hub: ['warehousename', 'warehousewarehousename', 'warehouse'], plat: ['listingplatforms'], age: ['age', 'ageindays'],
    title: ['ecommtitle', 'title'], mat: ['materialname', 'materialmaterialname', 'material'], mod: ['materialmodality', 'modality'],
    mfr: ['manufacturer'], restr: ['materialebayrestricted', 'ebayrestricted'], pack: ['invpackaging', 'invexpectedpackaging', 'packaging'],
    coord: ['inventoryacquisitioncoordinator', 'acquisitioncoordinator'], id: ['id', 'recordid', 'inventoryid'], systype: ['relinkmaterialsystemtype', 'materialsystemtype']
  },
  mat: { name: ['name', 'materialname', 'materialmaterialname'], desc: ['materialdetaildescription', 'detaildescription', 'description'], id: ['id', 'materialid'] },
  ll: { name: ['name', 'tpsname', 'listinglinename'], status: ['status', 'tpsstatus'], type: ['rltpstype', 'tpstype', 'type'], mat: ['material.name', 'materialname', 'materialmaterialname', 'material'] }
};
const INPUTS = [
  { key: 'inv', label: 'Salesforce — Inventory (Finished Goods)', hint: 'The workbook’s “Inventory” sheet, or the same query exported as .csv', required: true },
  { key: 'mat', label: 'Salesforce — Materials', hint: 'The workbook’s “Material” sheet: Name + Material Detail Description (dimensions / ASP columns optional)' },
  { key: 'll', label: 'Salesforce — Listing Lines (TPS)', hint: 'The workbook’s “LL” sheet: Name, Status, TPS Type, Material name' }
];
function colIndex(header, aliases) {
  const H = header.map(h => norm(h));
  for (const a of aliases) { const i = H.indexOf(norm(a)); if (i >= 0) return i; }
  return -1;
}
function classify(header) {
  const H = header.map(norm);
  const has = a => a.some(x => H.includes(norm(x)));
  if (has(FIELDS.inv.stage) && has(FIELDS.inv.sku) && (has(FIELDS.inv.hub) || has(FIELDS.inv.acc))) return 'inv';
  if (has(FIELDS.ll.type) && has(FIELDS.ll.status) && has(FIELDS.ll.name) && !has(FIELDS.inv.stage)) return 'll';
  if (has(FIELDS.mat.desc) && has(FIELDS.mat.name) && !has(FIELDS.inv.stage)) return 'mat';
  return null;
}
const isWoW = aoa => aoa.slice(0, 80).some(r => r && txt(r[0]) === 'Available Inventory') && aoa[0] && aoa[0].slice(1).some(v => /^week\s*\d+/i.test(txt(v)));

/* ---------- hubs, stages, buckets, channels ---------- */
const NOWH = 'No warehouse';
const shortHub = h => { const t = txt(h); if (!t) return NOWH; return t.replace(/^re\s?link\s+/i, '').replace(/^(major|minor)\s+hub\s+/i, '').trim() || t; };
const hubRank = s => s === 'Twinsburg' ? 0 : s === NOWH ? 9 : 1;
const STAGES = ['Available', 'Hold for Order', 'Active Auction Hold', 'QC and Testing', 'ePHI Quarantine', 'Scanned to Ship Note', 'Shipping', 'Pending Recycling'];
const BUCKETS = ['0-30', '30-60', '60-120', '120+'];
const bucketOf = a => Number.isNaN(a) ? 'No age' : a < 30 ? '0-30' : a < 60 ? '30-60' : a < 120 ? '60-120' : '120+';
const TRIAGE = ['Awaiting Data Triage', 'Awaiting PM Triage', 'Rephotograph/Retriage', 'Awaiting Photo Retriage', 'Awaiting Identify', 'Awaiting Needs Retriage', 'Awaiting Value Assessment'];
const TRIAGE_IDS = { a0m8c00002pzfDOAAY: 'Awaiting Data Triage', a0m8c00002pzfDLAAY: 'Awaiting PM Triage', a0m8c00002qlYOOAA2: 'Rephotograph/Retriage' };
const parts = p => txt(p).split(';').map(x => x.trim()).filter(Boolean);
const PLATFORM_CHANNEL = { 'RON Standard': 'Shopify (reLink.com)', 'eBay reLink Standard': 'eBay reLink (owi)', 'eBay Surgical Standard': 'eBay Surgical', 'reLink Global': 'reLink Global', Telesales: 'Telesales', Proxibid: 'Proxibid', 'Online Manual Quantity Listing': 'Online manual qty listing' };
function family(plat) {
  const P = parts(plat);
  if (!P.length) return 'No listing platform';
  if (P.some(x => /proxibid|auction/i.test(x))) return 'Auction';
  if (P.some(x => /RON Standard|eBay .*Standard|reLink Global|Online Manual/i.test(x))) return 'Web';
  if (P.every(x => /telesales/i.test(x))) return 'Telesales only';
  return 'Other';
}
const FAMILIES = ['Web', 'Auction', 'Telesales only', 'Other', 'No listing platform'];

/* ---------- read inputs: CSV text or workbook sheets (array of arrays) ---------- */
function tableFrom(aoa) {
  let h = 0; while (h < aoa.length && h < 10 && !classify((aoa[h] || []).map(txt))) h++;
  if (h >= aoa.length || h >= 10) return null;
  const header = aoa[h].map(txt); const key = classify(header);
  return { key, header, rows: aoa.slice(h + 1).filter(r => r && r.some(v => !blank(v))) };
}
function pick(T, key) {
  const F = FIELDS[key]; const ix = {}; for (const k in F) ix[k] = colIndex(T.header, F[k]);
  return { ix, get: (r, k) => ix[k] >= 0 ? r[ix[k]] : undefined };
}

/* ---------- Week over Week sheet → seed history ---------- */
function parseWoW(aoa) {
  const head = aoa[0] || []; const cols = [];
  for (let c = 1; c < head.length; c++) { const l = txt(head[c]).replace(/\s+/g, ' '); if (/^week\s*\d+/i.test(l)) cols.push({ c, label: l.replace(/^week/i, 'Week') }); }
  const E = cols.map(x => ({ label: x.label, seed: true, hubs: {}, total: null, mat: {} }));
  let hub = null, sec = null, inMat = false;
  const SEC = { 'Available Inventory': 'avail', '90+ Days': 'd90', Channel: 'ch' };
  const MET = { Qty: 'q', Price: 'p', Cost: 'c' };
  const CH = { Web: 'web', Auction: 'auction', 'Awaiting Data Triage': 'triage', 'eBay Restricted': 'restricted' };
  const MATR = { 'No Descriptions': 'nodesc', 'With Descriptions': 'desc', 'Missing Dimensions': 'dims', 'Missing ASP': 'asp', Total: 'total' };
  for (let r = 1; r < aoa.length; r++) {
    const row = aoa[r] || []; const k = txt(row[0]); if (!k) continue;
    if (k === 'Materials') { inMat = true; hub = null; continue; }
    if (inMat) { const m = MATR[k]; if (m) cols.forEach((x, i) => { const v = num(row[x.c]); if (!Number.isNaN(v)) E[i].mat[m] = v; }); continue; }
    if (SEC[k]) { sec = SEC[k]; continue; }
    if (MET[k] && hub && (sec === 'avail' || sec === 'd90')) { cols.forEach((x, i) => { const v = num(row[x.c]); if (!Number.isNaN(v)) { const H = E[i].hubs[hub] = E[i].hubs[hub] || {}; H[sec + '_' + MET[k]] = r2(v); } }); continue; }
    if (CH[k] && hub && sec === 'ch') { cols.forEach((x, i) => { const v = num(row[x.c]); if (!Number.isNaN(v)) { const H = E[i].hubs[hub] = E[i].hubs[hub] || {}; H[CH[k]] = v; } }); continue; }
    hub = k === 'Total' ? 'Total' : shortHub(k); sec = null;
  }
  const out = [];
  E.forEach(e => { if (e.hubs.Total) { e.total = e.hubs.Total; delete e.hubs.Total; }
    const any = e.total && Object.values(e.total).some(v => v); const anyHub = Object.values(e.hubs).some(h => Object.values(h).some(v => v));
    if (any || anyHub) { if (!Object.keys(e.mat).length) delete e.mat; out.push(e); } });
  return out;
}

/* ---------- the run ---------- */
function run(inputs, prev, opts) {
  opts = opts || {}; const say = opts.log || (() => {});
  const problems = [], warnings = [];
  const T = inputs.tables || {};               // { inv, mat, ll } each { header, rows, name, source }
  if (!T.inv) return { ok: false, problems: ['No inventory data found. Add the workbook (with its “Inventory” sheet) or the Salesforce inventory export (.csv) — it needs Name, Stage and Warehouse columns.'] };
  const I = pick(T.inv, 'inv');
  for (const [k, lab] of [['sku', 'Name (inventory number)'], ['stage', 'Stage'], ['hub', 'Warehouse Name'], ['lp', 'Inventory List Price'], ['plat', 'Listing Platforms'], ['age', 'Age']])
    if (I.ix[k] < 0) problems.push(`The inventory data is missing the ${lab} column.`);
  if (problems.length) return { ok: false, problems };
  const dataDate = opts.data_date || inputs.data_date || new Date().toISOString().slice(0, 10);

  /* materials: name → description (to say which units' materials have descriptions) */
  let MAT = null; const descOf = new Map();
  if (T.mat) {
    const M = pick(T.mat, 'mat'); const dimI = T.mat.header.findIndex(h => /dimension/i.test(h)); const aspI = T.mat.header.findIndex(h => /(^|[^a-z])asp([^a-z]|$)|average.?sell/i.test(h));
    let total = 0, desc = 0, dims = 0, asp = 0;
    for (const r of T.mat.rows) { const nm = txt(M.get(r, 'name')); if (!nm) continue; total++; const d = !!txt(M.get(r, 'desc')); if (d) desc++;
      if (!descOf.has(nm) || d) descOf.set(nm, d); if (dimI >= 0 && !txt(r[dimI])) dims++; if (aspI >= 0 && !(n0(r[aspI]) > 0)) asp++; }
    MAT = { date: dataDate, total, desc, nodesc: total - desc, dims: dimI >= 0 ? dims : null, asp: aspI >= 0 ? asp : null, dims_col: dimI >= 0 ? T.mat.header[dimI] : null, asp_col: aspI >= 0 ? T.mat.header[aspI] : null };
  }

  /* inventory → units */
  say('Reading ' + T.inv.rows.length.toLocaleString('en-US') + ' inventory rows…');
  const units = []; let skipped = 0; const statuses = {};
  for (const r of T.inv.rows) {
    const sku = txt(I.get(r, 'sku')); if (!sku) continue;
    const status = txt(I.get(r, 'status'));
    if (I.ix.status >= 0) { statuses[status || '(blank)'] = (statuses[status || '(blank)'] || 0) + 1; if (status && status !== 'Finished Goods') { skipped++; continue; } }
    const acc = num(I.get(r, 'acc')), hold = num(I.get(r, 'hold'));
    const matRaw = txt(I.get(r, 'mat')); const isId = /^a0m[A-Za-z0-9]{12}([A-Za-z0-9]{3})?$/.test(matRaw);
    const title = txt(I.get(r, 'title')); const matName = isId ? title : (matRaw || title);
    const sys = txt(I.get(r, 'systype'));
    const tri = TRIAGE.find(t => t === matName || t === title || t === sys) || (isId && TRIAGE_IDS[matRaw]) || '';
    const u = { sku, stage: txt(I.get(r, 'stage')) || '(No stage)', hub: shortHub(I.get(r, 'hub')), hub_full: txt(I.get(r, 'hub')) || NOWH,
      acc: Number.isNaN(acc) ? (Number.isNaN(hold) ? 1 : 0) : acc, hold: Number.isNaN(hold) ? 0 : hold,
      lp: n0(I.get(r, 'lp')), cost: n0(I.get(r, 'cost')), age: num(I.get(r, 'age')), plat: txt(I.get(r, 'plat')),
      title, material: matName, mat_id: isId ? matRaw : '', mod: txt(I.get(r, 'mod')), mfr: txt(I.get(r, 'mfr')), restr: bool(I.get(r, 'restr')),
      pack: txt(I.get(r, 'pack')), coord: txt(I.get(r, 'coord')), id: txt(I.get(r, 'id')), triage: tri };
    u.desc = MAT ? (descOf.has(u.material) ? (descOf.get(u.material) ? 'Yes' : 'No') : 'Not in materials') : '';
    u.row = u.stage === 'Available' ? (u.acc > 0 || u.hold <= 0 ? 'Available' : 'Hold for Order') : u.stage;
    u.qty = u.stage === 'Available' ? (u.acc > 0 ? u.acc : u.hold) : Math.max(1, u.acc + u.hold);
    u.avail = u.stage === 'Available' && u.acc > 0;           // available stock: Stage Available with accessible quantity
    u.bucket = bucketOf(u.age); u.fam = family(u.plat); u.d90 = !Number.isNaN(u.age) && u.age >= 90;
    units.push(u);
    // a held unit with accessible qty too: its held part shows on the Hold for Order row
    if (u.stage === 'Available' && u.acc > 0 && u.hold > 0) units.push(Object.assign({}, u, { row: 'Hold for Order', qty: u.hold, avail: false, split: 1 }));
  }
  if (skipped) warnings.push(`${skipped.toLocaleString('en-US')} rows aren’t Finished Goods and were left out.`);
  if (!units.length) return { ok: false, problems: ['The inventory data has no Finished Goods rows.'] };

  /* hubs */
  const hubSet = new Map(); units.forEach(u => { if (!hubSet.has(u.hub)) hubSet.set(u.hub, u.hub_full); });
  const hubs = [...hubSet.keys()].sort((a, b) => hubRank(a) - hubRank(b) || a.localeCompare(b)).map(k => ({ key: k, full: hubSet.get(k) }));
  const H = hubs.map(h => h.key);
  const cellOf = () => ({ q: 0, p: 0, c: 0, n: 0 });
  function matrix(rowsOrder, rowOf, filter, qtyOf) {
    const M = new Map(); rowsOrder.forEach(k => M.set(k, {}));
    for (const u of units) { if (filter && !filter(u)) continue; const k = rowOf(u); if (k == null) continue; if (!M.has(k)) M.set(k, {});
      const row = M.get(k); const q = qtyOf ? qtyOf(u) : u.qty;
      for (const h of [u.hub, 'Total']) { const c = row[h] = row[h] || cellOf(); c.q += q; c.p += q * u.lp; c.c += q * u.cost; c.n += 1; } }
    return [...M.entries()].map(([k, row]) => { const o = { key: k, cells: {} }; for (const h of H.concat('Total')) { const c = row[h] || cellOf(); o.cells[h] = [c.q, r2(c.p), r2(c.c), c.n]; } return o; });
  }
  const isAvail = u => u.avail;
  say('Building the stage, age and channel tables…');
  const stage = matrix(STAGES, u => u.row);
  const age = matrix(BUCKETS, u => u.bucket, isAvail);
  const famM = matrix(FAMILIES, u => u.fam, isAvail);
  const combos = [...new Set(units.filter(isAvail).map(u => u.plat || '(Blank)'))];
  const comboOrder = combos.sort((a, b) => (a === '(Blank)') - (b === '(Blank)') || units.filter(u => u.avail && (u.plat || '(Blank)') === b).length - units.filter(u => u.avail && (u.plat || '(Blank)') === a).length);
  const chan = matrix(comboOrder, u => u.plat || '(Blank)', isAvail);
  const restricted = matrix(['eBay Restricted'], () => 'eBay Restricted', u => u.avail && u.restr);
  const triRows = TRIAGE.filter(t => units.some(u => u.triage === t)); ['Awaiting Data Triage', 'Awaiting PM Triage', 'Rephotograph/Retriage'].forEach(t => { if (!triRows.includes(t)) triRows.push(t); });
  const triage = matrix(triRows.sort((a, b) => TRIAGE.indexOf(a) - TRIAGE.indexOf(b)), u => u.triage || null, u => !u.split && u.stage !== 'Shipping');
  // platform assignment (one unit can carry several): "sent to" each channel in Salesforce
  const platSet = new Set(); units.forEach(u => parts(u.plat).forEach(p => platSet.add(p)));
  const platOrder = [...platSet].sort((a, b) => units.filter(u => u.avail && parts(u.plat).includes(b)).length - units.filter(u => u.avail && parts(u.plat).includes(a)).length);
  const platforms = platOrder.map(p => { const m = matrix([p], () => p, u => u.avail && parts(u.plat).includes(p))[0]; m.channel = PLATFORM_CHANNEL[p] || p; return m; });

  /* KPIs */
  const S = (f, g) => units.reduce((a, u) => a + (f(u) ? g(u) : 0), 0);
  const A = units.filter(isAvail);
  const kpi = {
    units: units.filter(u => !u.split).length, onhand_qty: S(u => u.stage !== 'Shipping', u => u.qty),
    avail_qty: S(isAvail, u => u.qty), avail_price: r2(S(isAvail, u => u.qty * u.lp)), avail_cost: r2(S(isAvail, u => u.qty * u.cost)),
    hold_qty: S(u => u.row === 'Hold for Order', u => u.qty), hold_price: r2(S(u => u.row === 'Hold for Order', u => u.qty * u.lp)),
    aged_qty: S(u => u.avail && u.bucket === '120+', u => u.qty), aged_price: r2(S(u => u.avail && u.bucket === '120+', u => u.qty * u.lp)),
    d90_qty: S(u => u.avail && u.d90, u => u.qty), d90_price: r2(S(u => u.avail && u.d90, u => u.qty * u.lp)),
    recycle_qty: S(u => u.row === 'Pending Recycling', u => u.qty), recycle_price: r2(S(u => u.row === 'Pending Recycling', u => u.qty * u.lp)),
    triage: S(u => !!u.triage && !u.split && u.stage !== 'Shipping', () => 1), triage_data: S(u => u.triage === 'Awaiting Data Triage' && !u.split && u.stage !== 'Shipping', () => 1),
    restricted_qty: S(u => u.avail && u.restr, u => u.qty), no_platform: S(u => u.avail && !u.plat, u => u.qty), zero_price: S(u => u.avail && !(u.lp > 0) && !u.triage, u => u.qty),
    web_qty: S(u => u.avail && u.fam === 'Web', u => u.qty), auction_qty: S(u => u.avail && u.fam === 'Auction', u => u.qty),
    nodesc_units: MAT ? S(u => u.avail && u.desc === 'No', u => u.qty) : null, ship_qty: S(u => u.stage === 'Shipping' || u.stage === 'Scanned to Ship Note', u => u.qty),
    median_age: (() => { const a = A.map(u => u.age).filter(v => !Number.isNaN(v)).sort((x, y) => x - y); return a.length ? r2(a[a.length >> 1]) : null; })()
  };

  /* per-hub summary for the Overview cards */
  const hubCards = H.map(h => { const f = u => u.hub === h; return { hub: h,
    avail_q: S(u => f(u) && u.avail, u => u.qty), avail_p: r2(S(u => f(u) && u.avail, u => u.qty * u.lp)), avail_c: r2(S(u => f(u) && u.avail, u => u.qty * u.cost)),
    hold_q: S(u => f(u) && u.row === 'Hold for Order', u => u.qty), aged_q: S(u => f(u) && u.avail && u.bucket === '120+', u => u.qty), aged_p: r2(S(u => f(u) && u.avail && u.bucket === '120+', u => u.qty * u.lp)),
    recycle_q: S(u => f(u) && u.row === 'Pending Recycling', u => u.qty), triage: S(u => f(u) && !!u.triage && !u.split && u.stage !== 'Shipping', () => 1),
    restricted: S(u => f(u) && u.avail && u.restr, u => u.qty), ship_q: S(u => f(u) && (u.stage === 'Shipping' || u.stage === 'Scanned to Ship Note'), u => u.qty), units: S(u => f(u) && !u.split, () => 1) }; });

  /* materials in stock */
  say('Materials and listing lines…');
  const byMat = new Map();
  for (const u of units) { if (u.split) continue; const k = u.material || '(No material)'; let m = byMat.get(k);
    if (!m) { m = { material: k, material_id: u.mat_id, modality: u.mod, manufacturer: u.mfr, units: 0, available: 0, value: 0, aged: 0, restricted: u.restr ? 'Yes' : 'No', description: u.desc || '—' }; byMat.set(k, m); }
    m.units++; if (u.avail) { m.available += u.qty; m.value += u.qty * u.lp; if (u.bucket === '120+') m.aged += u.qty; } }
  const matList = [...byMat.values()].map(m => Object.assign(m, { value: r2(m.value) })).sort((a, b) => b.value - a.value);
  const group = (key) => { const G = new Map(); for (const u of A) { const k = u[key] || '(blank)'; const g = G.get(k) || { name: k, available: 0, value: 0, cost: 0, aged: 0, materials: new Set() }; g.available += u.qty; g.value += u.qty * u.lp; g.cost += u.qty * u.cost; if (u.bucket === '120+') g.aged += u.qty; g.materials.add(u.material); G.set(k, g); }
    return [...G.values()].map(g => ({ name: g.name, materials: g.materials.size, available: g.available, value: r2(g.value), cost: r2(g.cost), aged: g.aged })).sort((a, b) => b.value - a.value); };
  const materials = { in_stock: matList.filter(m => m.material !== '(No material)').length, in_stock_nodesc: MAT ? matList.filter(m => m.description === 'No' && m.available > 0).length : null,
    list: matList, modality: group('mod'), manufacturer: group('mfr').slice(0, 300) };

  /* listing lines */
  let LL = null;
  if (T.ll) {
    const L = pick(T.ll, 'll'); const titles = new Map(); A.forEach(u => titles.set(u.material, (titles.get(u.material) || 0) + u.qty));
    const rows = T.ll.rows.map(r => ({ tps: txt(L.get(r, 'name')), status: txt(L.get(r, 'status')) || '(blank)', type: txt(L.get(r, 'type')) || '(blank)', material: txt(L.get(r, 'mat')) })).filter(r => r.tps);
    rows.forEach(r => { r.in_stock = titles.get(r.material) || 0; r.open = /^closed|inactive/i.test(r.status) ? 'Closed' : 'Open'; });
    const cnt = k => { const m = {}; rows.forEach(r => m[r[k]] = (m[r[k]] || 0) + 1); return Object.entries(m).sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ name, lines: n })); };
    const types = cnt('type').map(x => x.name);
    const matrixLL = cnt('status').map(s => { const o = { status: s.name, total: s.lines }; types.forEach(t => o[t] = rows.filter(r => r.status === s.name && r.type === t).length); return o; });
    LL = { date: dataDate, total: rows.length, open: rows.filter(r => r.open === 'Open').length, won: rows.filter(r => r.status === 'Closed Won').length, nosale: rows.filter(r => r.status === 'Closed No Sale').length,
      with_stock: rows.filter(r => r.in_stock > 0).length, status: cnt('status'), type: cnt('type'), types, matrix: matrixLL,
      lines: { cols: ['tps', 'status', 'type', 'material', 'in_stock', 'open'], rows: rows.map(r => [r.tps, r.status, r.type, r.material, r.in_stock, r.open]) } };
  }
  /* carry forward the last materials / listing lines when this update didn't include them */
  const last = (prev && prev.last) || {};
  if (!MAT && last.mat) { MAT = Object.assign({}, last.mat, { carried: true }); warnings.push(`No materials export in this update — the materials counts are from ${last.mat.date}.`); }
  if (!LL && last.ll) { LL = Object.assign({}, last.ll, { carried: true }); warnings.push(`No listing lines export in this update — listing lines are from ${last.ll.date}.`); }

  /* history: week over week (the workbook's W over W sheet seeds it once), then one entry per update */
  let history = ((prev && prev.history) || []).filter(e => e.date !== dataDate);
  if (inputs.wow && !history.some(e => e.seed)) { history = inputs.wow.concat(history); say('Loaded ' + inputs.wow.length + ' weeks from the W over W sheet.'); }
  const snapHub = f => { const B = units.filter(u => f(u)); const s = (g, h) => B.reduce((a, u) => a + (g(u) ? h(u) : 0), 0);
    return { avail_q: s(u => u.avail, u => u.qty), avail_p: r2(s(u => u.avail, u => u.qty * u.lp)), avail_c: r2(s(u => u.avail, u => u.qty * u.cost)),
      d90_q: s(u => u.avail && u.d90, u => u.qty), d90_p: r2(s(u => u.avail && u.d90, u => u.qty * u.lp)), d90_c: r2(s(u => u.avail && u.d90, u => u.qty * u.cost)),
      web: s(u => u.avail && u.fam === 'Web', u => u.qty), auction: s(u => u.avail && u.fam === 'Auction', u => u.qty),
      triage: s(u => u.triage === 'Awaiting Data Triage' && !u.split && u.stage !== 'Shipping', () => 1), restricted: s(u => u.avail && u.restr, u => u.qty),
      aged_q: s(u => u.avail && u.bucket === '120+', u => u.qty), recycle_q: s(u => u.row === 'Pending Recycling', u => u.qty) }; };
  const entry = { date: dataDate, label: dataDate, hubs: Object.fromEntries(H.map(h => [h, snapHub(u => u.hub === h)])), total: snapHub(() => true),
    mat: MAT && !MAT.carried ? { nodesc: MAT.nodesc, desc: MAT.desc, dims: MAT.dims, asp: MAT.asp, total: MAT.total } : undefined };
  history.push(entry);
  history.sort((a, b) => (a.seed ? 0 : 1) - (b.seed ? 0 : 1) || (a.seed ? 0 : String(a.date).localeCompare(String(b.date))));
  const prevEntry = history.filter(e => !e.seed && e.date < dataDate).slice(-1)[0] || history.filter(e => e.seed).slice(-1)[0] || null;

  /* the "Why?" counts */
  const why = {
    config: { data_date: dataDate, engine: ENGINE_VERSION },
    sources: [
      { key: 'inv', label: 'Salesforce — Inventory', file: T.inv.name || '', rows: T.inv.rows.length, statuses },
      { key: 'mat', label: 'Salesforce — Materials', file: T.mat ? T.mat.name || '' : (MAT && MAT.carried ? 'not in this update (from ' + MAT.date + ')' : 'not provided'), rows: T.mat ? T.mat.rows.length : null },
      { key: 'll', label: 'Salesforce — Listing Lines', file: T.ll ? T.ll.name || '' : (LL && LL.carried ? 'not in this update (from ' + LL.date + ')' : 'not provided'), rows: T.ll ? T.ll.rows.length : null },
      { key: 'wow', label: 'W over W sheet (history seed)', file: inputs.wow ? 'from the workbook' : (history.some(e => e.seed) ? 'loaded earlier' : 'not provided'), rows: history.filter(e => e.seed).length || null }
    ],
    steps: {
      rows: T.inv.rows.length, not_fg: skipped, units: kpi.units,
      stage_available: units.filter(u => u.stage === 'Available' && !u.split).length, avail_units: A.length, held_units: units.filter(u => u.row === 'Hold for Order').length,
      no_age: A.filter(u => Number.isNaN(u.age)).length, no_hub: units.filter(u => u.hub === NOWH && !u.split).length,
      triage_by_title: units.filter(u => u.triage && !u.split).length, zero_lp: A.filter(u => !(u.lp > 0)).length
    }
  };
  const meta = { data_date: dataDate, engine: ENGINE_VERSION, generated_at: new Date().toISOString(), warnings,
    snap: 'Salesforce data of ' + fmtDate(dataDate) + ' · ' + kpi.units.toLocaleString('en-US') + ' Finished Goods units', prev_label: prevEntry ? prevEntry.label : null };
  const appdata = { meta, kpi, hubs, stage, age, family: famM, channel: chan, platforms, restricted, triage, hub_cards: hubCards,
    materials, mat: MAT, ll: LL, history, why };
  const run_state = { version: 1, engine: ENGINE_VERSION, date: dataDate, history, last: { mat: MAT && !MAT.carried ? MAT : (last.mat || null), ll: LL && !LL.carried ? LL : (last.ll || null) } };
  return { ok: true, appdata, units: packUnits(units), run_state, summary: { units: kpi.units, avail: kpi.avail_qty } , _units: units };
}
function fmtDate(d) { const m = String(d).match(/^(\d{4})-(\d{2})-(\d{2})/); if (!m) return String(d); return ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+m[2] - 1] + ' ' + (+m[3]) + ', ' + m[1]; }

/* units → compact, string-pooled table (gzipped by the caller) */
const UCOLS = ['sku', 'hub', 'stage', 'row', 'qty', 'acc', 'hold', 'lp', 'cost', 'age', 'bucket', 'plat', 'fam', 'restr', 'triage', 'material', 'mat_id', 'mod', 'mfr', 'pack', 'desc', 'coord', 'id', 'split'];
const STRCOLS = new Set(['hub', 'stage', 'row', 'bucket', 'plat', 'fam', 'triage', 'material', 'mat_id', 'mod', 'mfr', 'pack', 'desc', 'coord']);
function packUnits(units) {
  const S = [], idx = new Map(); const s = v => { v = v == null ? '' : String(v); let i = idx.get(v); if (i == null) { i = S.length; S.push(v); idx.set(v, i); } return i; };
  const R = units.map(u => UCOLS.map(c => c === 'restr' ? (u.restr ? 1 : 0) : c === 'split' ? (u.split ? 1 : 0) : STRCOLS.has(c) ? s(u[c]) : (typeof u[c] === 'number' ? (Number.isNaN(u[c]) ? null : r2(u[c])) : (u[c] || ''))));
  return { cols: UCOLS, strs: [...STRCOLS], s: S, r: R };
}

/* ---------- the Excel workbook, laid out like the original Product Dashboard ---------- */
function workbook(res) {
  const D = res.appdata; const H = D.hubs.map(h => h.key); const HC = H.concat('Total');
  const head = (label) => [label].concat(...HC.map(() => ['Qty', 'reLink List Price', 'Cost']));
  const line = (r, name) => [name || r.key].concat(...HC.map(h => { const c = r.cells[h]; return [c[0], c[1], c[2]]; }));
  const top = [D.meta.data_date].concat(...HC.map(h => [h === 'Total' ? 'Total' : (D.hubs.find(x => x.key === h) || {}).full || h, '', '']));
  const dash = [top, head('Stage'), ...D.stage.map(r => line(r)), [], head('Age (available stock)'), ...D.age.map(r => line(r)), [],
    head('Channel family (available stock)'), ...D.family.map(r => line(r)), [], head('Listing Platforms (available stock)'), ...D.channel.map(r => line(r)), [],
    head('Triage (units, any stage but Shipping)'), ...D.triage.map(r => line(r, 'In ' + r.key)), [], line(D.restricted[0])];
  const right = [['Materials', 'Qty']];
  if (D.mat) right.push(['Total', D.mat.total], ['No Descriptions', D.mat.nodesc], ['With Descriptions', D.mat.desc], ['Missing Dimension', D.mat.dims == null ? 'no column' : D.mat.dims], ['Missing ASP', D.mat.asp == null ? 'no column' : D.mat.asp]);
  right.push([], ['Listing Lines', 'Qty']);
  if (D.ll) { right.push(['Total', D.ll.total], ['Open', D.ll.open]); D.ll.status.forEach(s => right.push([s.name, s.lines])); }
  const off = 1 + HC.length * 3 + 1;
  right.forEach((r, i) => { while (dash.length <= i) dash.push([]); const row = dash[i]; while (row.length < off) row.push(''); row.push(...r); });
  // W over W: one block per hub, then Total, then Materials
  const Hs = D.history; const labels = Hs.map(e => e.label);
  const ww = [[D.meta.data_date].concat(labels)];
  const blk = (name, get) => { ww.push([name]); ww.push(['Available Inventory']); [['Qty', 'avail_q'], ['Price', 'avail_p'], ['Cost', 'avail_c']].forEach(([l, k]) => ww.push([l].concat(Hs.map(e => { const x = get(e); return x && x[k] != null ? x[k] : ''; }))));
    ww.push(['90+ Days']); [['Qty', 'd90_q'], ['Price', 'd90_p'], ['Cost', 'd90_c']].forEach(([l, k]) => ww.push([l].concat(Hs.map(e => { const x = get(e); return x && x[k] != null ? x[k] : ''; }))));
    ww.push(['Channel']); [['Web', 'web'], ['Auction', 'auction'], ['Awaiting Data Triage', 'triage'], ['eBay Restricted', 'restricted']].forEach(([l, k]) => ww.push([l].concat(Hs.map(e => { const x = get(e); return x && x[k] != null ? x[k] : ''; })))); };
  const allHubs = [...new Set([].concat(H, ...Hs.map(e => Object.keys(e.hubs || {}))))];
  allHubs.forEach(h => blk((D.hubs.find(x => x.key === h) || {}).full || h, e => (e.hubs || {})[h]));
  blk('Total', e => e.total);
  ww.push(['Materials']); [['No Descriptions', 'nodesc'], ['With Descriptions', 'desc'], ['Missing Dimensions', 'dims'], ['Missing ASP', 'asp'], ['Total', 'total']].forEach(([l, k]) => ww.push([l].concat(Hs.map(e => e.mat && e.mat[k] != null ? e.mat[k] : ''))));
  const U = res._units.filter(u => !u.split);
  const inv = [['Inventory Number', 'Warehouse', 'Stage', 'Dashboard row', 'Accessible Qty', 'Hold Qty', 'reLink List Price', 'Specific Cost', 'Age (days)', 'Age bucket', 'Listing Platforms', 'Channel family', 'eBay Restricted', 'Triage', 'Material', 'Modality', 'Manufacturer', 'Packaging', 'Material has description']]
    .concat(U.map(u => [u.sku, u.hub_full, u.stage, u.row, u.acc, u.hold, u.lp, u.cost, Number.isNaN(u.age) ? '' : u.age, u.bucket, u.plat, u.fam, u.restr ? 'Yes' : 'No', u.triage, u.material, u.mod, u.mfr, u.pack, u.desc]));
  const mats = [['Material', 'Modality', 'Manufacturer', 'Units (all stages)', 'Available qty', 'Available list value', 'Aged 120+ qty', 'eBay restricted', 'Has description']]
    .concat(D.materials.list.map(m => [m.material, m.modality, m.manufacturer, m.units, m.available, m.value, m.aged, m.restricted, m.description]));
  const sheets = [{ name: 'Product Dashboard', aoa: dash }, { name: 'W over W', aoa: ww }, { name: 'Inventory', aoa: inv }, { name: 'Materials', aoa: mats }];
  if (D.ll && D.ll.lines) sheets.push({ name: 'LL', aoa: [['Name', 'Status', 'TPS Type', 'Material', 'Available qty of this material', 'Open / closed']].concat(D.ll.lines.rows) });
  return { file: `reLink_Product_Dashboard_${D.meta.data_date}.xlsx`, sheets };
}


/* ---------- re-pack an uncompressed .xlsx with a real deflate (SheetJS's own is weak: 8 MB → under 3 MB) ---------- */
const CRCT = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b) { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRCT[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
async function rezip(u8, deflateRaw) {                      // u8 = a zip whose entries are stored; deflateRaw(Uint8Array) -> Uint8Array | Promise
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength); let e = u8.length - 22; while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('not a zip'); const n = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true);
  const enc = new TextEncoder(), dec = new TextDecoder(); const parts = [], cen = []; let off = 0;
  for (let i = 0; i < n; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('bad zip directory');
    const method = dv.getUint16(p + 10, true), csz = dv.getUint32(p + 20, true), usz = dv.getUint32(p + 24, true), nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lo = dv.getUint32(p + 42, true);
    if (method !== 0) throw new Error('entry already compressed');
    const name = enc.encode(dec.decode(u8.subarray(p + 46, p + 46 + nl))); const st = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true);
    const raw = u8.subarray(st, st + csz); const crc = crc32(raw); const z = await deflateRaw(raw);
    const h = new DataView(new ArrayBuffer(30)); h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 8, true); h.setUint16(12, 0x21, true); h.setUint32(14, crc, true); h.setUint32(18, z.length, true); h.setUint32(22, usz, true); h.setUint16(26, name.length, true);
    parts.push(new Uint8Array(h.buffer), name, z);
    const c = new DataView(new ArrayBuffer(46)); c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 8, true); c.setUint16(14, 0x21, true); c.setUint32(16, crc, true); c.setUint32(20, z.length, true); c.setUint32(24, usz, true); c.setUint16(28, name.length, true); c.setUint32(42, off, true);
    cen.push(new Uint8Array(c.buffer), name); off += 30 + name.length + z.length; p += 46 + nl + xl + cl;
  }
  const cs = cen.reduce((a, b) => a + b.length, 0); const end = new DataView(new ArrayBuffer(22)); end.setUint32(0, 0x06054b50, true); end.setUint16(8, n, true); end.setUint16(10, n, true); end.setUint32(12, cs, true); end.setUint32(16, off, true);
  const all = parts.concat(cen, [new Uint8Array(end.buffer)]); const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0)); let q = 0; for (const b of all) { out.set(b, q); q += b.length; } return out;
}

/* ---------- inputs from files: CSV text, or a workbook read by SheetJS (XLSX global) ---------- */
function readFiles(files, XLSXlib, say) {
  say = say || (() => {});
  const tables = {}, extra = []; let wow = null; let newest = 0; let wbDate = null;
  for (const f of files) {
    if (f.lastModified > newest) newest = f.lastModified;
    if (/\.(xlsx|xlsm|xlsb|xls)$/i.test(f.name)) {
      if (!XLSXlib) { extra.push(f.name + ' — the Excel reader didn’t load; export the sheets as .csv'); continue; }
      say('Opening ' + f.name + '…');
      const wb = XLSXlib.read(f.buf, { type: 'array', dense: true, cellDates: false, cellFormula: false, cellHTML: false, cellText: false });
      let used = 0; const pm = wb.Props && wb.Props.ModifiedDate; if (pm && !Number.isNaN(new Date(pm).getTime())) wbDate = new Date(pm).toISOString().slice(0, 10);
      for (const sn of wb.SheetNames) {
        const aoa = XLSXlib.utils.sheet_to_json(wb.Sheets[sn], { header: 1, raw: true, defval: null, blankrows: false });
        if (isWoW(aoa)) { wow = parseWoW(aoa); used++; continue; }
        const t = tableFrom(aoa); if (!t || tables[t.key]) continue;
        t.name = f.name + ' › ' + sn; tables[t.key] = t; used++;
      }
      if (!used) extra.push(f.name + ' — no Inventory, Material, LL or W over W sheet found');
      continue;
    }
    const aoa = parseCSV(f.text != null ? f.text : decode(f.buf));
    const t = tableFrom(aoa);
    if (!t) { extra.push(f.name + ' — not an inventory, materials or listing lines export'); continue; }
    t.name = f.name; tables[t.key] = t;
  }
  const d = newest ? new Date(newest) : null;
  const local = d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : null;
  return { tables, wow, extra, data_date: wbDate || local, date_from: wbDate ? 'workbook' : local ? 'file' : null };
}

const ENGINE = { ENGINE_VERSION, INPUTS, FIELDS, parseCSV, decode, classify, parseWoW, readFiles, run, workbook, rezip, crc32, shortHub, family, bucketOf, STAGES, BUCKETS, FAMILIES, TRIAGE, fmtDate };
if (typeof module !== 'undefined' && module.exports) module.exports = ENGINE; else root.ENGINE = ENGINE;
})(typeof self !== 'undefined' ? self : this);
