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
      return unit === 'Wh' ? v / 1000 : unit === 'MWh' ? v * 1000 : v;
    } finally { clearTimeout(timer); }
  }
  async function poll() {
    if (!cfg.url || !cfg.token || !cfg.generated) return null;
    try {
      const g = await state(cfg.generated), e = cfg.exported ? await state(cfg.exported) : null;
      const last = cfg.last, month = C.today().slice(0, 7);
      cfg.last = { g, e, at: new Date().toISOString() }; cfg.lastError = null;
      if (last) {
        const dg = g - last.g, de = e != null && last.e != null ? e - last.e : 0;
        // ignore meter resets/glitches (a counter going backwards or jumping by more than a big day's worth an hour)
        if (dg >= 0 && dg < 100 && de >= 0 && de < 100 && (dg > 0 || de > 0)) {
          await mutate((D) => {
            D.solar ||= { entries: [] }; D.solar.entries ||= [];
            let en = D.solar.entries.find(x => x.month === month);
            if (!en) { en = { month, generated: 0, exported: 0, source: 'ha' }; D.solar.entries.push(en); }
            en.generated = Math.round(((+en.generated || 0) + dg) * 100) / 100; en.exported = Math.round(((+en.exported || 0) + de) * 100) / 100;
            if (en.source !== 'ha') en.source = 'ha+manual';
          });
        }
      }
      await save(); return cfg.last;
    } catch (err) { cfg.lastError = err.message; await save(); throw err; }
  }
  return {
    status: () => ({ configured: !!(cfg.url && cfg.token && cfg.generated), url: cfg.url || '', generated: cfg.generated || '', exported: cfg.exported || '', last: cfg.last || null, lastError: cfg.lastError || null }),
    async configure({ url, token, generated, exported }) {
      if (!/^https?:\/\//.test(url || '')) throw new Error('Enter your Home Assistant address, e.g. https://ha.example.com');
      const c = { url: String(url).trim(), token: String(token || cfg.token || '').trim(), generated: String(generated || '').trim(), exported: String(exported || '').trim() };
      if (!c.token || !c.generated) throw new Error('Enter a long-lived access token and the solar generation (total kWh) sensor');
      const g = await state(c.generated, c); if (c.exported) await state(c.exported, c);
      cfg = { ...c, last: null }; await save(); await poll();
      return { ok: true, generated_now: g };
    },
    async remove() { cfg = {}; await fsp.rm(file, { force: true }); },
    poll,
    start() { setTimeout(() => poll().catch(e => console.log('Solar poll failed:', e.message)), 20000).unref(); setInterval(() => poll().catch(e => console.log('Solar poll failed:', e.message)), 3600e3).unref(); },
  };
}
module.exports = { createSolarHA };
