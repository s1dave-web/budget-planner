const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const C = require('../lib/core');
const { createNotifier } = require('../lib/notify');

test('reminders: due today, not ticked the day after, payday, buttons and snooze', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-notify-'));
  const today = C.today(), yest = C.addDays(today, -1);
  const store = { rev: 1, data: { settings: { payday: 23 }, payees: { OCT: { name: 'Octopus Energy' }, NET: { name: 'netcup VPS' }, SALARY: { name: 'Salary' } }, recurring: [], debts: [], periods: {
    p: { payday: yest, items: [
      { id: 'due', date: today, payee: 'OCT', amount: 80, kind: 'out', paid: false },
      { id: 'late', date: yest, payee: 'NET', amount: 20.88, kind: 'out', paid: false },
      { id: 'done', date: yest, payee: 'OCT', amount: 5, kind: 'out', paid: true },
      { id: 'pay', date: today, payee: 'SALARY', amount: 3000, kind: 'in', paid: false } ] } } } };
  const n = createNotifier({ dataDir: dir, readStore: async () => store, mutate: async (fn) => fn(store.data), secret: 'x' });
  const plan = n.plan(store.data, today);
  assert.deepStrictEqual(plan.map(m => m.title), ['Octopus Energy £80 due today', 'Did netcup VPS £20.88 go out?', 'Payday 🎉']);
  assert.deepStrictEqual((await n.action(plan[0].token, 'paid')).status, 200);
  assert.strictEqual(store.data.periods.p.items[0].paid, true);
  await n.action(plan[1].token, 'snooze');
  assert.deepStrictEqual(n.plan(store.data, C.addDays(today, 1)).map(m => m.title), ['Did netcup VPS £20.88 go out?']);
  assert.strictEqual((await n.action(plan[1].token.slice(0, -2) + 'zz', 'paid')).status, 403);
  store.data.settings.notify = { overdue: false, payday: false };
  assert.deepStrictEqual(n.plan(store.data, today, true).map(m => m.title), []); // the bill due today is already paid
});
