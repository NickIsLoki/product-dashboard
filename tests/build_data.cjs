// Seeds or rebuilds the published data from a workbook or exports, the same way "Update data" does in the browser.
//   npm i --no-save xlsx@0.18.5
//   node tests/build_data.cjs <workbook.xlsb|xlsx or .csv files…> [--date YYYY-MM-DD] [--fresh]
// Writes data/, files/run_state.json, files/history/ and files/Product_Dashboard.xlsx. Uses files/run_state.json as the previous run unless --fresh.
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const ROOT = path.join(__dirname, '..');
const XLSX = require('xlsx');
const H = {}; new Function('self', fs.readFileSync(path.join(ROOT, 'engine.js'), 'utf8'))(H); const E = H.ENGINE;
const args = process.argv.slice(2); let date = null, fresh = false; const files = [];
for (let i = 0; i < args.length; i++) { if (args[i] === '--date') date = args[++i]; else if (args[i] === '--fresh') fresh = true; else files.push(args[i]); }
if (!files.length) { console.error('Give the workbook or exports.'); process.exit(1); }
const inp = E.readFiles(files.map(f => ({ name: path.basename(f), buf: new Uint8Array(fs.readFileSync(f)), lastModified: fs.statSync(f).mtimeMs })), XLSX, console.log);
const prevPath = path.join(ROOT, 'files/run_state.json');
const prev = !fresh && fs.existsSync(prevPath) ? JSON.parse(fs.readFileSync(prevPath, 'utf8')) : null;
const res = E.run(inp, prev, { log: console.log, data_date: date });
if (!res.ok) { console.error(res.problems); process.exit(1); }
const d = res.appdata.meta.data_date;
const w = (p, b) => { fs.mkdirSync(path.dirname(path.join(ROOT, p)), { recursive: true }); fs.writeFileSync(path.join(ROOT, p), b); console.log('wrote', p, (b.length / 1024).toFixed(0) + ' KB'); };
w('data/appdata.json', JSON.stringify(res.appdata));
w('data/units.b64', zlib.gzipSync(Buffer.from(JSON.stringify(res.units))).toString('base64'));
w('files/run_state.json', JSON.stringify(res.run_state));
w(`files/history/run_state_${d}.json`, JSON.stringify(res.run_state));
const wbk = E.workbook(res); const wb = XLSX.utils.book_new();
wbk.sheets.forEach(s => { const ws = XLSX.utils.aoa_to_sheet(s.aoa); ws['!cols'] = (s.aoa[1] || s.aoa[0] || []).map((h, i) => ({ wch: i ? 14 : 34 })); XLSX.utils.book_append_sheet(wb, ws, s.name.slice(0, 31)); });
const stored = new Uint8Array(XLSX.write(wb, { bookType: 'xlsx', type: 'array', compression: false, bookSST: true }));
E.rezip(stored, u => new Uint8Array(zlib.deflateRawSync(u, { level: 6 }))).then(x => {
w('files/Product_Dashboard.xlsx', Buffer.from(x));
w('data/latest.json', JSON.stringify({ date: d, data_date: d, kit: E.ENGINE_VERSION, published_at: new Date().toISOString(), published_by: process.env.PUBLISHED_BY || 'Seed from workbook', note: 'built by tests/build_data.cjs', files: [], shipped: [] }, null, 2));
console.log('Data date', d, '·', res.summary);
});
