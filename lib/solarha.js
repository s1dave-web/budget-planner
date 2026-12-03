'use strict';
// Solar readings from Home Assistant: polls two lifetime kWh counters (generation and export) every hour and adds the
// difference to this month's entry. The HA URL and token live in /data/solar-ha.json, not in the budget data.
const fs = require('fs'), fsp = fs.promises, path = require('path');
const C = require('./core');

function createSolarHA({ dataDir, mutate }) {
  const file = path.join(dataDir, 'solar-ha.json');
  let cfg = {}; try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const save = () => fsp.writeFile(file, JSON.stringify(cfg, null, 1), { mode: 0o600 });

  async function state(entity, c = cfg) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 15000);
    try {
      const r = await fetch(c.url.replace(/\/+$/, '') + '/api/states/' + encodeURIComponent(entity), { signal: ctl.signal, headers: { Authorization: 'Bearer ' + c.token } });
      if (r.status === 401) throw new Error('Home Assistant rejected the token');
      if (r.status === 404) throw new Error(`Home Assistant has no entity ${entity}`);
      if (!r.ok) throw new Error('Home Assistant HTTP ' + r.status);
      const j = await r.json(), v = parseFloat(j.state);
      if (!isFinite(v)) throw new Error(`${entity} is ${j.state}`);
      const unit = (j.attributes || {}).unit_of_measurement || 'kWh';
      return unit === 'Wh' ? v / 1000 : unit === 'MWh' ? v * 1000 : unit === 'GBX' || unit === 'p' ? v / 100 : v;
    } finally { clearTimeout(timer); }
  }
  async function poll() {
    if (!cfg.url || !cfg.token || !cfg.generated) return null;
    try {
      const opt = async (id) => id ? state(id) : null;
      const now = { g: await state(cfg.generated), e: await opt(cfg.exported), c: await opt(cfg.consumption), ic: await opt(cfg.import_cost), ev: await opt(cfg.export_value) };
      const last = cfg.last, month = C.today().slice(0, 7);
      cfg.last = { ...now, at: new Date().toISOString() }; cfg.lastError = null;
      if (last) {
        // each counter's change since the last poll; ignore resets/glitches (going backwards or jumping implausibly)
        const d = {}, cap = { g: 100, e: 100, c: 100, ic: 50, ev: 50 };
        for (const k of Object.keys(now)) { const v = now[k] != null && last[k] != null ? now[k] - last[k] : 0; d[k] = v >= 0 && v < cap[k] ? v : 0; }
        if (Object.values(d).some(v => v > 0)) {
          await mutate((D) => {
            D.solar ||= { entries: [] }; D.solar.entries ||= [];
            let en = D.solar.entries.find(x => x.month === month);
            if (!en) { en = { month, generated: 0, exported: 0, source: 'ha' }; if (cfg.consumption && cfg.import_cost) { en.consumption = 0; en.import_cost = 0; en.export_value = 0; if (D.solar.baseline_rate) en.baseline_rate = D.solar.baseline_rate; } D.solar.entries.push(en); }
            const add = (f, v, dp = 2) => { if (v || en[f] != null) en[f] = Math.round(((+en[f] || 0) + v) * 10 ** dp) / 10 ** dp; };
            add('generated', d.g); add('exported', d.e);
            if (en.consumption != null || cfg.consumption) { add('consumption', d.c); add('import_cost', d.ic, 4); add('export_value', d.ev, 4); }
            if (en.source !== 'ha') en.source = 'ha+manual';
          });
        }
      }
      await save(); return cfg.last;
    } catch (err) { cfg.lastError = err.message; await save(); throw err; }
  }
  return {
    status: () => ({ configured: !!(cfg.url && cfg.token && cfg.generated), url: cfg.url || '', generated: cfg.generated || '', exported: cfg.exported || '', consumption: cfg.consumption || '', import_cost: cfg.import_cost || '', export_value: cfg.export_value || '', last: cfg.last || null, lastError: cfg.lastError || null }),
    async configure({ url, token, generated, exported, consumption, import_cost, export_value }) {
      if (!/^https?:\/\//.test(url || '')) throw new Error('Enter your Home Assistant address, e.g. https://ha.example.com');
      const c = { url: String(url).trim(), token: String(token || cfg.token || '').trim(), generated: String(generated || '').trim(), exported: String(exported || '').trim(), consumption: String(consumption || '').trim(), import_cost: String(import_cost || '').trim(), export_value: String(export_value || '').trim() };
      if (!c.token || !c.generated) throw new Error('Enter a long-lived access token and the solar generation (total kWh) sensor');
      const g = await state(c.generated, c); for (const k of ['exported', 'consumption', 'import_cost', 'export_value']) if (c[k]) await state(c[k], c);
      cfg = { ...c, last: null }; await save(); await poll();
      return { ok: true, generated_now: g };
    },
    async remove() { cfg = {}; await fsp.rm(file, { force: true }); },
    poll,
    start() { setTimeout(() => poll().catch(e => console.log('Solar poll failed:', e.message)), 20000).unref(); setInterval(() => poll().catch(e => console.log('Solar poll failed:', e.message)), 3600e3).unref(); },
  };
}
module.exports = { createSolarHA };
