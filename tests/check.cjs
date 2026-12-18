// Checks the engine against an independent recount of the workbook, and that the CSV route gives the same numbers.
//   node tests/check.cjs <workbook.xlsb|xlsx>
const fs = require('fs'), path = require('path'), assert = require('assert');
const XLSX = require('xlsx');
const H = {}; new Function('self', fs.readFileSync(path.join(__dirname, '..', 'engine.js'), 'utf8'))(H); const E = H.ENGINE;
const file = process.argv[2]; const buf = new Uint8Array(fs.readFileSync(file));
const wb = XLSX.read(buf, { type: 'array', dense: true });
const sheet = n => XLSX.utils.sheet_to_json(wb.Sheets[n], { defval: null });
const invName = wb.SheetNames.find(n => /^inventory$/i.test(n.trim()));
const inv = sheet(invName).filter(r => r.LSC1__Inventory_Status__c === 'Finished Goods');
const res = E.run(E.readFiles([{ name: path.basename(file), buf, lastModified: 0 }], XLSX), null, { data_date: '2000-01-01' });
assert(res.ok, res.problems && res.problems.join('; '));
const K = res.appdata.kpi; let n = 0; const eq = (a, b, m) => { assert(Math.abs(a - b) < 0.02, `${m}: engine ${a} vs recount ${b}`); n++; };
const av = inv.filter(r => r.LSC1__Stage__c === 'Available' && r.LSC1__Accessible_Quantity__c > 0);
eq(K.units, inv.length, 'Finished Goods units');
eq(K.avail_qty, av.reduce((a, r) => a + r.LSC1__Accessible_Quantity__c, 0), 'available qty');
eq(K.avail_price, Math.round(av.reduce((a, r) => a + r.LSC1__Accessible_Quantity__c * (r.Inventory_List_Price__c || 0), 0) * 100) / 100, 'available list value');
eq(K.hold_qty, inv.filter(r => r.LSC1__Stage__c === 'Available').reduce((a, r) => a + (r.LSC1__Hold_Quantity__c || 0), 0), 'held qty');
eq(K.aged_qty, av.filter(r => r.Age__c >= 120).reduce((a, r) => a + r.LSC1__Accessible_Quantity__c, 0), 'aged 120+');
eq(K.restricted_qty, av.filter(r => r.Material_eBay_Restricted__c === true).reduce((a, r) => a + r.LSC1__Accessible_Quantity__c, 0), 'eBay restricted');
const D = res.appdata; const tot = rows => rows.reduce((a, r) => a + r.cells.Total[0], 0);
eq(tot(D.age), K.avail_qty, 'age buckets add up to available'); eq(tot(D.family), K.avail_qty, 'families add up to available'); eq(tot(D.channel), K.avail_qty, 'platform combos add up to available');
const q = r => { const a = r.LSC1__Accessible_Quantity__c || 0, h = r.LSC1__Hold_Quantity__c || 0; return r.LSC1__Stage__c === 'Available' ? (a > 0 ? a + Math.max(0, h) : h) : Math.max(1, a + h); };
for (const h of D.hubs) eq(D.stage.reduce((a, r) => a + r.cells[h.key][0], 0), inv.filter(r => E.shortHub(r['Warehouse.Name']) === h.key).reduce((a, r) => a + q(r), 0), 'stage qty per hub, ' + h.key);
// CSV route: each sheet as CSV gives the same KPIs
const csv = ['Inventory', 'Material', 'LL'].map(k => wb.SheetNames.find(n => n.trim().toLowerCase() === k.toLowerCase())).filter(Boolean)
  .map(n => ({ name: n.trim() + '.csv', text: XLSX.utils.sheet_to_csv(wb.Sheets[n]), lastModified: 0 }));
const r2 = E.run(E.readFiles(csv, null), null, { data_date: '2000-01-01' });
assert(r2.ok, r2.problems && r2.problems.join('; '));
for (const k of Object.keys(K)) if (K[k] != null) eq(r2.appdata.kpi[k], K[k], 'CSV route: ' + k);
eq(r2.appdata.mat.total, D.mat.total, 'CSV route: materials'); eq(r2.appdata.ll.total, D.ll.total, 'CSV route: listing lines');
console.log(`All ${n} checks passed.`);
