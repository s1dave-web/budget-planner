const test = require('node:test');
const assert = require('node:assert');
const C = require('../lib/core');

const dayList = (from, to) => { const o = []; for (let d = from; d <= to; d = C.addDays(d, 1)) o.push(d); return o; };
function budget(days) {
  return {
    settings: { payday: 21 }, debts: [], recurring: [],
    payees: { ENERGY: { name: 'Octopus Energy', category: 'Utilities' } },
    periods: {
      '2026-12': { payday: '2026-12-21', items: [{ id: 'e1', date: '2026-12-21', payee: 'ENERGY', amount: 80, kind: 'out', paid: false }] },
      '2027-01': { payday: '2027-01-21', items: [{ id: 'e2', date: '2027-01-21', payee: 'ENERGY', amount: 80, kind: 'out', paid: false }] },
      '2027-12': { payday: '2027-12-21', items: [{ id: 'e3', date: '2027-12-21', payee: 'ENERGY', amount: 80, kind: 'out', paid: false }] },
    },
    energy: { days },
  };
}

test('statement windows: the bill covers the last whole period before the payment', () => {
  assert.deepStrictEqual(C.statementWindow('2026-12-21', 1), { from: '2026-11-01', to: '2026-11-30' });
  assert.deepStrictEqual(C.statementWindow('2026-12-01', 1), { from: '2026-11-01', to: '2026-11-30' });
  assert.deepStrictEqual(C.statementWindow('2026-12-21', 15), { from: '2026-11-15', to: '2026-12-14' });
  assert.deepStrictEqual(C.statementWindow('2026-12-10', 15), { from: '2026-10-15', to: '2026-11-14' });
  assert.deepStrictEqual(C.statementWindow('2027-03-21', 31 > 28 ? 28 : 28), { from: '2027-01-28', to: '2027-02-27' });
});

test('complete, part-way and future estimates', (t) => {
  const today = C.today();
  const days = {};
  // a year ago to yesterday: £2 electricity, £4 gas, £0.50 export a day
  for (const d of dayList(C.addDays(today, -400), C.addDays(today, -1))) days[d] = [2, 4, 0.5];
  const D = budget(days);
  const from = C.addDays(today, -10), to = C.addDays(today, 19); // 30 days, 10 known
  const e = C.energyEstimate(D, from, to);
  assert.strictEqual(e.days, 30); assert.strictEqual(e.known_days, 10);
  assert.strictEqual(e.method, 'so_far_plus_recent');
  assert.strictEqual(e.total, 30 * (2 + 4 - 0.5));
  const done = C.energyEstimate(D, C.addDays(today, -30), C.addDays(today, -1));
  assert.strictEqual(done.method, 'actual'); assert.strictEqual(done.total, 30 * 5.5);
  // future: same dates last year
  const fut = C.energyEstimate(D, C.addDays(today, 30), C.addDays(today, 59));
  assert.strictEqual(fut.method, 'last_year'); assert.strictEqual(fut.total, 30 * 5.5);
  // export not deducted
  D.energy.settings = { net_export: false };
  assert.strictEqual(C.energyEstimate(D, C.addDays(today, -30), C.addDays(today, -1)).total, 30 * 6);
});

test('a missing gas reading is not counted as free', () => {
  const today = C.today(), days = {};
  for (const d of dayList(C.addDays(today, -20), C.addDays(today, -1))) days[d] = [2, 4, 0];
  days[C.addDays(today, -5)] = [2, null, 0];
  const e = C.energyEstimate(budget(days), C.addDays(today, -20), C.addDays(today, -1));
  assert.strictEqual(e.known_days, 19);
  assert.strictEqual(e.total, 20 * 6);
});

test('unpaid energy payments follow the estimate unless set by hand', () => {
  const today = C.today(), days = {};
  for (const d of dayList(C.addDays(today, -500), C.addDays(today, -1))) days[d] = [2.5, 5, 1];
  const D = budget(days);
  // move the items around today so they're inside the 40-day window
  const items = Object.values(D.periods).flatMap(p => p.items);
  items[0].date = C.addDays(today, 5); items[1].date = C.addDays(today, 36); items[2].date = C.addDays(today, 330);
  items[1].manual = true; items[1].amount = 150;
  const ch = C.applyEnergyEstimates(D);
  assert.ok(items[0].est && items[0].amount === items[0].est.total && items[0].amount > 100);
  assert.strictEqual(items[1].amount, 150); assert.ok(items[1].est);
  assert.ok(items[2].est); assert.strictEqual(items[2].est.method, 'last_year');
  assert.ok(ch.length >= 2);
  // paid payments keep what was paid
  items[0].paid = true; items[0].amount = 99; C.applyEnergyEstimates(D);
  assert.strictEqual(items[0].amount, 99);
  // auto off: nothing changes
  items[2].amount = 1; D.energy.settings = { auto: false }; C.applyEnergyEstimates(D);
  assert.strictEqual(items[2].amount, 1);
});

test('Home Assistant sync fills energy days from the Octopus sensors', async () => {
  const fs = require('fs'), os = require('os'), path = require('path');
  const { createSolarHA, londonDate } = require('../lib/solarha');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-energy-'));
  const yday = (n) => londonDate(new Date(Date.now() - n * 86400e3).toISOString());
  const ms = (d) => Date.parse(d + 'T00:00:00Z');
  const E = 'sensor.octopus_energy_electricity_1_2_current_accumulative_cost', Ep = 'sensor.octopus_energy_electricity_1_2_previous_accumulative_cost';
  const G = 'sensor.octopus_energy_gas_3_4_current_accumulative_cost', Gp = 'sensor.octopus_energy_gas_3_4_previous_accumulative_cost';
  const X = 'sensor.octopus_energy_electricity_1_9_export_previous_accumulative_cost';
  const rows = (vals) => vals.map(([d, v]) => ({ start: ms(d), change: v }));
  const stats = {
    [E]: rows([[yday(5), 2.1], [yday(4), 0], [yday(3), 2.3], [yday(2), 2.4], [yday(1), 2.5], [yday(0), 1.0]]),
    [Ep]: rows([[yday(2), 2.2]]), // the missing day's figure arrives two days later
    [G]: rows([[yday(5), 4], [yday(4), 4.1], [yday(3), 4.2], [yday(2), 4.3], [yday(1), 4.4]]),
    [Gp]: rows([]),
    [X]: rows([[yday(3), 0.6], [yday(1), 0.7]]),
  };
  const states = [E, Ep, G, Gp, X, 'sensor.lux_solar_output_total'].map(entity_id => ({ entity_id, attributes: {} }));
  const realFetch = global.fetch, realWS = global.WebSocket;
  global.fetch = async (url) => ({ ok: true, json: async () => /\/api\/states$/.test(url) ? states : { entity_id: 'x', attributes: { unit_of_measurement: 'kWh' } } });
  global.WebSocket = class { constructor() { setTimeout(() => this.onmessage({ data: JSON.stringify({ type: 'auth_required' }) })); }
    send(raw) { const m = JSON.parse(raw); const reply = (o) => setTimeout(() => this.onmessage({ data: JSON.stringify(o) }));
      if (m.type === 'auth') return reply({ type: 'auth_ok' });
      if (m.type === 'energy/get_prefs') return reply({ id: 1, type: 'result', success: true, result: { energy_sources: [] } });
      if (m.type === 'recorder/statistics_during_period') { const out = {}; for (const id of m.statistic_ids) if (stats[id]) out[id] = stats[id]; return reply({ id: 1, type: 'result', success: true, result: m.period === 'day' ? out : {} }); }
    } close() {} };
  try {
    let D = budget({}); D.energy = undefined;
    const mutate = async (fn) => fn(D);
    const ha = createSolarHA({ dataDir: dir, mutate });
    fs.writeFileSync(path.join(dir, 'solar-ha.json'), JSON.stringify({ url: 'http://ha', token: 't' }));
    const ha2 = createSolarHA({ dataDir: dir, mutate });
    ha2.start(async () => D); // start only schedules; call poll directly
    const r = await ha2.poll();
    assert.ok(r.energy_days >= 4, JSON.stringify(r));
    const days = D.energy.days;
    assert.deepStrictEqual(days[yday(5)], [2.1, 4, 0.6]);
    assert.deepStrictEqual(days[yday(4)], [2.2, 4.1, 0]); // electricity gap filled from the "previous" sensor
    assert.strictEqual(days[yday(0)], undefined); // today isn't finished
    assert.strictEqual(ha2.status().energy.export, X);
    void ha;
  } finally { global.fetch = realFetch; global.WebSocket = realWS; }
});
