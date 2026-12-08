'use strict';
// Solar and energy figures from Home Assistant, plus the standard tariff to compare against.
//
// Every hour the server asks Home Assistant's long-term statistics for each month's change in a few lifetime counters
// (solar generated, exported, house consumption, grid import cost, export earnings) and rewrites those months in
// D.solar.entries. Because it reads whole-month statistics, history back to the install date fills in by itself and
// nothing is double counted.
//
// The "without the system" price is Octopus's standard variable tariff (Flexible Octopus, Direct Debit) for your
// region, fetched from Octopus's public API — it follows the Ofgem price cap, so it updates every quarter on its own.
// The HA URL and token live in /data/solar-ha.json, never in the budget data.
const fs = require('fs'), fsp = fs.promises, path = require('path');
const C = require('./core');

const OCTOPUS = process.env.OCTOPUS_API || 'https://api.octopus.energy/v1';
const londonMonth = (ms) => { const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit' }).formatToParts(new Date(ms)); return `${p.find(x => x.type === 'year').value}-${p.find(x => x.type === 'month').value}`; };
const londonDate = (iso) => { const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(iso)); const g = (t) => p.find(x => x.type === t).value; return `${g('year')}-${g('month')}-${g('day')}`; };

async function getJson(url, headers = {}, ms = 20000) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), ms);
  try { const r = await fetch(url, { signal: ctl.signal, headers: { Accept: 'application/json', ...headers } }); if (!r.ok) { const e = new Error(`HTTP ${r.status}`); e.status = r.status; throw e; } return await r.json(); }
  finally { clearTimeout(timer); }
}

// Octopus standard variable tariff history for a region (letter A–P), Direct Debit, pence/kWh incl. VAT.
async function fetchStandardRates(region) {
  let code = 'VAR-22-11-01';
  try {
    const list = await getJson(`${OCTOPUS}/products/?is_variable=true&brand=OCTOPUS_ENERGY`);
    const flex = (list.results || []).filter(p => /^flexible octopus$/i.test(p.display_name) && p.direction === 'IMPORT').sort((a, b) => String(b.available_from).localeCompare(String(a.available_from)))[0];
    if (flex) code = flex.code;
  } catch {}
  let url = `${OCTOPUS}/products/${code}/electricity-tariffs/E-1R-${code}-${region}/standard-unit-rates/?period_from=2020-01-01T00:00:00Z&page_size=200`;
  const rows = [];
  for (let i = 0; url && i < 10; i++) { const j = await getJson(url); rows.push(...(j.results || [])); url = j.next; }
  const dd = rows.filter(r => !r.payment_method || r.payment_method === 'DIRECT_DEBIT');
  const rates = dd.map(r => ({ from: londonDate(r.valid_from), to: r.valid_to ? londonDate(r.valid_to) : null, rate: Math.round(r.value_inc_vat * 1000) / 1000 })).sort((a, b) => a.from.localeCompare(b.from));
  if (!rates.length) throw new Error('Octopus returned no rates');
  return { source: 'octopus', product: code, region, rates, fetched: new Date().toISOString() };
}

function createSolarHA({ dataDir, mutate }) {
  const file = path.join(dataDir, 'solar-ha.json');
  let cfg = {}; try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const save = () => fsp.writeFile(file, JSON.stringify(cfg, null, 1), { mode: 0o600 });
  const SENSORS = ['generated', 'exported', 'consumption', 'import_cost', 'export_value'];

  async function state(entity, c = cfg) {
    try { return await getJson(c.url.replace(/\/+$/, '') + '/api/states/' + encodeURIComponent(entity), { Authorization: 'Bearer ' + c.token }, 15000); }
    catch (e) { if (e.status === 401) throw new Error('Home Assistant rejected the token'); if (e.status === 404) throw new Error(`Home Assistant has no entity ${entity}`); throw new Error('Home Assistant: ' + e.message); }
  }
  // Octopus region letter from the Octopus Energy integration's tariff code (e.g. E-1R-INTELLI-VAR-24-10-29-D → D)
  async function detectRegion(c = cfg) {
    try {
      const all = await getJson(c.url.replace(/\/+$/, '') + '/api/states', { Authorization: 'Bearer ' + c.token }, 30000);
      for (const s of all) { const t = s.attributes && s.attributes.tariff; if (typeof t === 'string' && !s.attributes.is_export && /^E-[12]R-.+-([A-P])$/.test(t)) return t.slice(-1); }
    } catch {}
    return null;
  }
  // Fill in sensors left blank from Home Assistant's Energy dashboard settings. Grid sources come in two shapes:
  // older {flow_from:[...], flow_to:[...]} and newer {stat_energy_from, stat_energy_to, stat_cost, stat_compensation}.
  // When the dashboard prices the grid with a rate entity, Home Assistant keeps the costs in <meter>_cost and
  // <meter>_compensation sensors, so those are used.
  async function energyPrefsSensors(c) {
    let p; try { p = await wsRequest({ type: 'energy/get_prefs' }, c); } catch { return {}; }
    const out = {};
    for (const s of p.energy_sources || []) {
      if (s.type === 'solar' && !out.generated) out.generated = s.stat_energy_from;
      if (s.type === 'home' && s.stat_energy_to) out.consumption = s.stat_energy_to;
      if (s.type === 'grid') {
        const fin = (s.flow_from || [])[0] || s, fout = (s.flow_to || [])[0] || s;
        if (fout.stat_energy_to) out.exported = fout.stat_energy_to;
        if (fin.stat_energy_from) out.import_cost = fin.stat_cost || ((fin.entity_energy_price || fin.number_energy_price != null) ? fin.stat_energy_from + '_cost' : null);
        if (fout.stat_energy_to) out.export_value = fout.stat_compensation || ((fout.entity_energy_price_export || fout.number_energy_price_export != null || s.entity_energy_price_export) ? fout.stat_energy_to + '_compensation' : null);
      }
    }
    return out;
  }
  async function fromEnergyPrefs(c) {
    const p = await energyPrefsSensors(c);
    for (const k of SENSORS) if (!c[k] && p[k]) c[k] = p[k];
    if (!c.consumption) {
      try {
        const all = await getJson(c.url.replace(/\/+$/, '') + '/api/states', { Authorization: 'Bearer ' + c.token }, 30000);
        const hit = all.find(s => /home_consumption_total|house_consumption_total|load_energy_total|consumption_total$/.test(s.entity_id) && /kWh/i.test(s.attributes?.unit_of_measurement || '') && !/octopus|gas/.test(s.entity_id));
        if (hit) c.consumption = hit.entity_id;
      } catch {}
    }
  }
  // Money sensors must be in a currency, not kWh — a kWh meter in a cost slot would make every month look like a loss.
  async function fixCostSensors(c) {
    let changed = false, p = null;
    for (const k of ['import_cost', 'export_value']) {
      if (!c[k]) continue;
      let unit = '';
      try { const st = await getJson(c.url.replace(/\/+$/, '') + '/api/states/' + encodeURIComponent(c[k]), { Authorization: 'Bearer ' + c.token }, 15000); unit = (st.attributes || {}).unit_of_measurement || ''; } catch { continue; }
      if (/wh$/i.test(unit)) {
        p ||= await energyPrefsSensors(c);
        console.log(`Solar: ${c[k]} is in ${unit}, not money — using ${p[k] || 'nothing'} for ${k}`);
        c[k] = p[k] || ''; changed = true;
      }
    }
    return changed;
  }
  function wsRequest(msg, c = cfg) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(c.url.replace(/^http/, 'ws').replace(/\/+$/, '') + '/api/websocket');
      const timer = setTimeout(() => { try { ws.close(); } catch {} reject(new Error('Home Assistant timed out')); }, 45000);
      const done = (fn, v) => { clearTimeout(timer); try { ws.close(); } catch {} fn(v); };
      ws.onerror = () => done(reject, new Error('Couldn’t open a WebSocket to Home Assistant'));
      ws.onmessage = (ev) => {
        let m; try { m = JSON.parse(ev.data); } catch { return; }
        if (m.type === 'auth_required') ws.send(JSON.stringify({ type: 'auth', access_token: c.token }));
        else if (m.type === 'auth_invalid') done(reject, new Error('Home Assistant rejected the token'));
        else if (m.type === 'auth_ok') ws.send(JSON.stringify({ id: 1, ...msg }));
        else if (m.id === 1 && m.type === 'result') m.success ? done(resolve, m.result) : done(reject, new Error('Home Assistant: ' + (m.error && m.error.message || 'request failed')));
      };
    });
  }
  // Monthly change of each statistic, via the WebSocket API (REST has no statistics endpoint)
  function monthlyStats(ids, start, c = cfg) {
    return wsRequest({ type: 'recorder/statistics_during_period', start_time: start, period: 'month', statistic_ids: ids, types: ['change'] }, c).then(r => r || {});
  }

  // Octopus Energy integration cost sensors (they include the standing charge). "current" comes from the Home Mini
  // and fills each day as it goes; "previous" is the smart meter's figure a day or two later, used to fill gaps.
  async function detectEnergySensors(c = cfg) {
    const all = await getJson(c.url.replace(/\/+$/, '') + '/api/states', { Authorization: 'Bearer ' + c.token }, 30000);
    const ids = all.map(s => s.entity_id), pick = (re) => ids.filter(i => re.test(i)).sort()[0] || null;
    return {
      elec: pick(/^sensor\.octopus_energy_electricity_(?!.*_export_).+_current_accumulative_cost$/),
      elec_prev: pick(/^sensor\.octopus_energy_electricity_(?!.*_export_).+_previous_accumulative_cost$/),
      gas: pick(/^sensor\.octopus_energy_gas_.+_current_accumulative_cost$/),
      gas_prev: pick(/^sensor\.octopus_energy_gas_.+_previous_accumulative_cost$/),
      export: pick(/^sensor\.octopus_energy_electricity_.+_export_(current|previous)_accumulative_cost$/),
      found: new Date().toISOString(),
    };
  }
  async function energyDays(c = cfg) {
    const s = c.energy || {}, ids = ['elec', 'elec_prev', 'gas', 'gas_prev', 'export'].map(k => s[k]).filter(Boolean);
    if (!s.elec && !s.elec_prev) return null;
    const start = new Date(Date.now() - 735 * 86400e3).toISOString();
    const r = await wsRequest({ type: 'recorder/statistics_during_period', start_time: start, period: 'day', statistic_ids: ids, types: ['change'] }, c) || {};
    const byDay = (id) => { const m = {}; for (const row of (id && r[id]) || []) if (row.change != null) m[londonDate(row.start)] = Math.max(0, row.change); return m; };
    const E = byDay(s.elec), Ep = byDay(s.elec_prev), G = byDay(s.gas), Gp = byDay(s.gas_prev), X = byDay(s.export);
    const ahead = (m, d, n) => { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return m[t.toISOString().slice(0, 10)]; };
    // a day's own reading if there is one, else the "previous day" figure, which lands in the statistics two days later
    const val = (cur, prev, d) => cur[d] > 0.005 ? cur[d] : ahead(prev, d, 2) > 0.005 ? ahead(prev, d, 2) : null;
    const today = londonDate(new Date().toISOString()), days = {};
    const all = new Set([...Object.keys(E), ...Object.keys(Ep), ...Object.keys(G)]);
    for (const d of [...all].sort()) {
      if (d >= today) continue; // today isn't finished
      const e = val(E, Ep, d); if (e == null) continue;
      const g = s.gas || s.gas_prev ? val(G, Gp, d) : 0;
      const x = s.export ? (/_current_/.test(s.export) ? X[d] : ahead(X, d, 2)) : 0;
      days[d] = [Math.round(e * 100) / 100, g == null ? null : Math.round(g * 100) / 100, Math.round((x || 0) * 100) / 100];
    }
    return days;
  }
  async function refreshTariff(D) {
    const region = cfg.region || (D.solar && D.solar.region);
    if (!region) return null;
    const t = D.solar && D.solar.tariff;
    if (t && t.region === region && t.fetched && Date.now() - Date.parse(t.fetched) < 20 * 3600e3) return null;
    try { return await fetchStandardRates(region); } catch (e) { cfg.tariffError = e.message; return null; }
  }

  async function sync(readD) {
    const D0 = readD ? await readD() : null;
    let stats = null, tariff = null;
    if (cfg.url && cfg.token && cfg.generated) {
      try {
        if (!cfg.region) { cfg.region = await detectRegion(); }
        if (!cfg.filled && (!cfg.consumption || !cfg.import_cost || !cfg.export_value)) { await fromEnergyPrefs(cfg); cfg.filled = true; }
        if (!cfg.checked2) { await fixCostSensors(cfg); cfg.checked2 = true; }
        const ids = SENSORS.map(k => cfg[k]).filter(Boolean);
        const from = (D0 && D0.solar && D0.solar.installed) || C.addDays(C.today(), -3 * 365);
        stats = await monthlyStats(ids, new Date(from + 'T00:00:00').toISOString());
        cfg.lastError = null; cfg.lastSync = new Date().toISOString();
      } catch (e) { cfg.lastError = e.message; }
    }
    if (D0) tariff = await refreshTariff(D0);
    let edays = null;
    if (cfg.url && cfg.token) {
      try {
        if (!cfg.energy || (!cfg.energy.elec && Date.now() - Date.parse(cfg.energy.found || 0) > 86400e3)) cfg.energy = await detectEnergySensors();
        edays = await energyDays();
        cfg.energyError = null;
      } catch (e) { cfg.energyError = e.message; }
    }
    await save();
    if (!stats && !tariff && !edays) { if (cfg.lastError) throw new Error(cfg.lastError); return { months: 0 }; }
    let months = 0, bills = [];
    await mutate((D) => {
      if (edays && Object.keys(edays).length) {
        D.energy ||= {};
        D.energy.days = { ...(D.energy.days || {}), ...edays };
        const cut = londonDate(new Date(Date.now() - 800 * 86400e3).toISOString());
        for (const d of Object.keys(D.energy.days)) if (d < cut) delete D.energy.days[d];
        D.energy.synced = new Date().toISOString();
        bills = C.applyEnergyEstimates(D);
      }
      D.solar ||= { entries: [] }; D.solar.entries ||= [];
      if (tariff) D.solar.tariff = tariff;
      if (cfg.region) D.solar.region = cfg.region;
      if (!stats) return;
      const by = {};
      for (const k of SENSORS) for (const row of (cfg[k] && stats[cfg[k]]) || []) {
        if (row.change == null) continue;
        const mo = londonMonth(row.start); (by[mo] ||= {})[k] = Math.round(row.change * 1000) / 1000;
      }
      for (const [mo, v] of Object.entries(by)) {
        if (v.generated == null) continue;
        const e = { month: mo, generated: Math.round(v.generated * 10) / 10, exported: Math.round((v.exported || 0) * 10) / 10, source: 'ha' };
        if (v.consumption != null && v.import_cost != null) { e.consumption = Math.round(v.consumption * 10) / 10; e.import_cost = Math.round(v.import_cost * 100) / 100; if (v.export_value != null) e.export_value = Math.round(v.export_value * 100) / 100; }
        D.solar.entries = D.solar.entries.filter(x => x.month !== mo);
        D.solar.entries.push(e); months++;
      }
      D.solar.entries.sort((a, b) => a.month.localeCompare(b.month));
      D.solar.synced = new Date().toISOString();
    });
    return { months, region: cfg.region || null, energy_days: edays ? Object.keys(edays).length : 0, energy_bills: bills };
  }

  let reader = null;
  return {
    status: () => ({ configured: !!(cfg.url && cfg.token && cfg.generated), connected: !!(cfg.url && cfg.token), energy: cfg.energy || null, energyError: cfg.energyError || null, url: cfg.url || '', ...Object.fromEntries(SENSORS.map(k => [k, cfg[k] || ''])), region: cfg.region || null, lastSync: cfg.lastSync || null, lastError: cfg.lastError || null, tariffError: cfg.tariffError || null }),
    async configure(b) {
      if (!/^https?:\/\//.test(b.url || '')) throw new Error('Enter your Home Assistant address, e.g. https://ha.example.com');
      const c = { url: String(b.url).trim(), token: String(b.token || cfg.token || '').trim() };
      for (const k of SENSORS) c[k] = String(b[k] || '').trim();
      if (!c.token) throw new Error('Enter a long-lived access token');
      if (!c.generated) await fromEnergyPrefs(c);
      if (!c.generated) throw new Error('Enter the solar generation (total kWh) sensor — it isn’t in your Energy dashboard settings');
      for (const k of SENSORS) if (c[k]) await state(c[k], c);
      await fromEnergyPrefs(c); await fixCostSensors(c); c.filled = true; c.checked2 = true;
      c.region = (b.region && /^[A-P]$/i.test(b.region) ? b.region.toUpperCase() : null) || await detectRegion(c);
      cfg = c; await save();
      const r = await sync(reader);
      return { ok: true, ...r };
    },
    async remove() { cfg = {}; await fsp.rm(file, { force: true }); },
    poll: () => sync(reader),
    sync: () => sync(reader),
    start(readD) {
      reader = readD;
      const run = () => sync(reader).catch(e => console.log('Solar sync failed:', e.message));
      setTimeout(run, 20000).unref(); setInterval(run, 3600e3).unref();
    },
  };
}
module.exports = { createSolarHA, fetchStandardRates, londonMonth, londonDate };
