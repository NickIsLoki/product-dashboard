/* Runs the engine off the main thread so the page stays responsive while the exports are processed. */
try { importScripts('https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js'); } catch (e) { /* CSV still works without it */ }
importScripts('/engine.js');
self.onmessage = e => {
  const { files, prev, data_date } = e.data;
  const say = m => self.postMessage({ type: 'log', message: m });
  try {
    say('Reading the files…');
    const inp = ENGINE.readFiles(files, self.XLSX || null, say);
    const found = Object.fromEntries(Object.entries(inp.tables).map(([k, t]) => [k, { name: t.name, rows: t.rows.length }]));
    const res = ENGINE.run(inp, prev, { log: say, data_date: data_date || null });
    if (!res.ok) { self.postMessage({ type: 'done', ok: false, problems: res.problems.concat(inp.extra.map(x => 'Skipped: ' + x)) }); return; }
    say('Building the workbook…');
    const wb = ENGINE.workbook(res);
    self.postMessage({ type: 'done', ok: true, appdata: res.appdata, units: res.units, run_state: res.run_state, workbook: wb, extra: inp.extra, found, wow: inp.wow ? inp.wow.length : 0, date_from: data_date ? 'you' : inp.date_from });
  } catch (err) { self.postMessage({ type: 'done', ok: false, problems: ['Processing stopped: ' + (err && err.message || err) + '. Nothing was published.'] }); }
};
