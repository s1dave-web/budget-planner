const test = require('node:test');
const assert = require('node:assert');
const C = require('../lib/core');

const NATIONWIDE = `"Account Name:","FlexDirect ****1234"
"Account Balance:","£1,000.00"
"Available Balance: ","£1,000.00"

"Date","Transaction type","Description","Paid out","Paid in","Balance"
"23 Nov 2026","Bank credit","ACME PAYROLL LTD","","£3,000.00","£4,000.00"
"01 Dec 2026","Direct debit","OCTOPUS ENERGY","£92.40","","£3,907.60"
"02 Dec 2026","Visa purchase","TESCO STORES 1234","£23.10","","£3,884.50"
"05 Dec 2026","Direct debit","WARRINGTON BC CTAX","£150.00","","£3,734.50"`;

const budget = () => ({
  settings: { payday: 23 }, debts: [],
  payees: { SALARY: { name: 'Acme Salary', category: 'Income' }, ENERGY: { name: 'Octopus Energy', category: 'Utilities', logo: 'octopus.energy' }, CTAX: { name: 'Warrington Council', category: 'Housing' } },
  periods: { '2026-11': { payday: '2026-11-23', items: [
    { id: 'a', date: '2026-11-23', payee: 'SALARY', amount: 3000, kind: 'in', paid: false },
    { id: 'b', date: '2026-12-01', payee: 'ENERGY', amount: 85, kind: 'out', paid: false },
    { id: 'c', date: '2026-12-05', payee: 'CTAX', amount: 150, kind: 'out', paid: false },
  ] } },
});

test('Nationwide CSV statement is read', () => {
  const s = C.parseStatement(NATIONWIDE);
  assert.strictEqual(s.account, 'FlexDirect ****1234');
  assert.strictEqual(s.rows.length, 4);
  assert.deepStrictEqual(s.rows.map(r => r.amount), [3000, -92.4, -23.1, -150]);
  assert.strictEqual(s.rows[1].date, '2026-12-01');
});

test('OFX statement is read', () => {
  const s = C.parseStatement('<OFX><BANKACCTFROM><ACCTID>12345678</BANKACCTFROM><STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261201120000<TRNAMT>-92.40<NAME>OCTOPUS ENERGY</STMTTRN></OFX>');
  assert.strictEqual(s.rows[0].amount, -92.4); assert.strictEqual(s.rows[0].date, '2026-12-01'); assert.strictEqual(s.account, '12345678');
});

test('statement rows match planned bills by name, amount and date; the rest are unplanned', () => {
  const D = budget(), rows = C.matchStatement(D, C.parseStatement(NATIONWIDE).rows);
  const by = Object.fromEntries(rows.map(r => [r.description, r]));
  assert.strictEqual(by['ACME PAYROLL LTD'].payment.id, 'a');
  assert.strictEqual(by['OCTOPUS ENERGY'].payment.id, 'b'); assert.ok(by['OCTOPUS ENERGY'].changed); assert.strictEqual(by['OCTOPUS ENERGY'].diff, 7.4);
  assert.strictEqual(by['WARRINGTON BC CTAX'].payment.id, 'c'); // name words + exact amount
  assert.strictEqual(by['TESCO STORES 1234'].status, 'unplanned');
  const res = C.applyStatement(D, rows, rows.map(r => r.status === 'match' ? { id: r.id, action: 'tick', update_amount: true } : { id: r.id, action: 'add', category: 'Food' }));
  assert.deepStrictEqual(res, { ticked: 3, updated: 1, added: 1, skipped: 0 });
  const it = D.periods['2026-11'].items;
  assert.ok(it.find(i => i.id === 'b').paid); assert.strictEqual(it.find(i => i.id === 'b').amount, 92.4); assert.strictEqual(it.find(i => i.id === 'b').planned, 85);
  assert.ok(it.find(i => i.unplanned && i.amount === 23.1));
  // importing the same file again changes nothing
  const again = C.matchStatement(D, C.parseStatement(NATIONWIDE).rows);
  assert.ok(again.every(r => r.status === 'imported'));
});

test('overpaying shortens the term and saves interest', () => {
  const D = { periods: {}, payees: {}, settings: {}, debts: [] };
  const d = { id: 'm', name: 'Mortgage', balance: 50000, balanceDate: '2026-12-01', apr: 4.5, payment: 700, payDay: 1 };
  const r = C.overpayWhatIf(D, d, C.BASE_RATE_FALLBACK, { monthly: 200, from: '2026-12-01', growth: 5 });
  assert.ok(r.what_if.payoff < r.plan.payoff);
  assert.ok(r.interest_saved > 1000);
  assert.ok(r.months_sooner > 12);
  assert.ok(r.invest_instead.invest_extra > 0 && r.invest_instead.overpay_then_invest > 0);
  const none = C.overpayWhatIf(D, d, C.BASE_RATE_FALLBACK, {});
  assert.strictEqual(none.interest_saved, 0);
});

test('retirement projection in today\'s money', () => {
  const D = { payslips: [], settings: { retire: { birth_year: 1993, retire_age: 60, growth: 5, inflation: 2.5, workplace_monthly: 500 } },
    savings: { accounts: [{ id: 'p', name: 'SIPP', type: 'sipp', balances: [{ date: C.today(), value: 80000 }] }] } };
  const R = C.retirementProjection(D);
  assert.ok(R.at_retirement.pot > 300000 && R.at_retirement.pot < 1000000, String(R.at_retirement.pot));
  assert.strictEqual(R.at_retirement.tax_free_lump, Math.round(Math.min(R.at_retirement.pot * 0.25, C.LUMP_SUM_ALLOWANCE)));
  assert.ok(R.with_state_pension.yearly > R.at_retirement.yearly_income);
  assert.strictEqual(C.retirementProjection({ settings: {}, payslips: [] }).needs, 'birth_year');
});

test('solar payback', () => {
  const D = { solar: { cost: 9000, import_rate: 25, export_rate: 15, entries: [{ month: '2026-06', generated: 600, exported: 300 }, { month: '2026-07', generated: 500, exported: 200, saving: 100 }] } };
  const S = C.solarSummary(D);
  assert.strictEqual(S.months[0].saving, 120); // 300 × 25p + 300 × 15p
  assert.strictEqual(S.saved, 220);
  assert.strictEqual(S.left, 8780);
  assert.ok(S.payback_month > '2026');
});

test('Trading 212 tickers are tidied', () => {
  assert.strictEqual(C.t212Ticker('VWRPl_EQ'), 'VWRP'); assert.strictEqual(C.t212Ticker('VFEMl_EQ'), 'VFEM'); assert.strictEqual(C.t212Ticker('AAPL_US_EQ'), 'AAPL');
});

test('solar saving from bills counts the battery: house use at the standard rate minus the real grid cost', () => {
  const D = { solar: { cost: 10000, baseline_rate: 26.32, entries: [{ month: '2026-11', generated: 154.6, exported: 113.2, consumption: 606, import_cost: 54.34, export_value: 13.58 }] } };
  const m = C.solarSummary(D).months[0];
  assert.strictEqual(m.method, 'bills'); assert.strictEqual(m.without_system, 159.5); assert.strictEqual(m.actual_cost, 40.76); assert.strictEqual(m.saving, 118.74);
});

test('pay breakdown: overtime, bonus and other extra pay from payslips', () => {
  const D = { payslips: [
    { id: 'a', payDate: '2026-06-23', gross: 5078.46, pension: 169.6, pensionSacrifice: true, basic: 3392.08, overtime: 985 },
    { id: 'b', payDate: '2026-05-23', gross: 3728.8, pension: 169.6, pensionSacrifice: true, basic: 3392.08, overtime: 443.4 },
    { id: 'd', payDate: '2026-08-23', gross: 3285.4, pension: 169.6, pensionSacrifice: true, basic: 3392.08, overtime: null, holidaySold: 62.92 },
    { id: 'c', payDate: '2026-07-23', gross: 3500, pension: 169.6, pensionSacrifice: true, basic: 3392.08, overtime: null, bonus: 277.52 },
  ] };
  const P = C.payBreakdown(D);
  const jun = P.months.find(m => m.id === 'a');
  assert.strictEqual(jun.extra, 870.98); // Sharing in Success-style extra pay
  assert.strictEqual(P.months.find(m => m.id === 'b').extra, 62.92); // a small monthly allowance
  assert.strictEqual(P.months.find(m => m.id === 'c').bonus, 277.52);
  const y = P.years[0];
  assert.strictEqual(y.overtime, 1428.4); assert.strictEqual(y.overtime_months, 2);
  assert.ok(y.overtime_net > 1428.4 * 0.5 && y.overtime_net < 1428.4 * 0.75);
  assert.deepStrictEqual(P.extras.map(e => e.id), ['a', 'c']);
  assert.strictEqual(P.months.find(m => m.id === 'd').extra, 0); assert.strictEqual(y.holiday_sold, 62.92);
});

test('standard tariff per month is the day-weighted fetched rate', () => {
  const S = { tariff: { rates: [{ from: '2026-07-01', to: '2026-10-01', rate: 27.66 }, { from: '2026-10-01', to: null, rate: 27.86 }] } };
  assert.strictEqual(C.monthRate(S, '2026-08'), 27.66);
  assert.strictEqual(C.monthRate(S, '2026-12'), 27.86);
  const D = { solar: { cost: 10000, ...S, entries: [{ month: '2026-11', generated: 154.6, exported: 113.2, consumption: 606, import_cost: 54.34, export_value: 13.58 }] } };
  assert.strictEqual(C.solarSummary(D).months[0].without_system, 168.83);
});

test('current account: ticking bills moves the balance; setting the real balance logs the difference', () => {
  const D = { settings: { payday: 23 }, debts: [], payees: { SALARY: { name: 'Salary', category: 'Income' }, ENERGY: { name: 'Octopus', category: 'Utilities' }, AMZ: { name: 'Amazon', category: 'Subscriptions', from: 'other' } },
    periods: {
      '2026-11': { payday: '2026-11-23', items: [{ id: 's1', date: '2026-11-23', payee: 'SALARY', amount: 3000, kind: 'in', paid: true }, { id: 'e1', date: '2026-12-01', payee: 'ENERGY', amount: 90, kind: 'out', paid: false }, { id: 'a1', date: '2026-12-10', payee: 'AMZ', amount: 9, kind: 'out', paid: false }, { id: 'x1', date: '2026-12-15', payee: 'ENERGY', amount: 50, kind: 'out', paid: false }] },
      '2026-12': { payday: '2026-12-18', items: [{ id: 's2', date: '2026-12-18', payee: 'SALARY', amount: 3100, kind: 'in', paid: false }] },
    } };
  C.setCurrentBalance(D, 1265, { date: '2026-12-05', alreadyPaid: ['e1'] });
  let A = C.currentAccount(D, '2026-12-05');
  assert.strictEqual(A.balance, 1265); // the energy bill was already in the balance
  assert.strictEqual(A.before_payday.balance, 1215); // x1 still to go; Amazon is paid from another card
  assert.strictEqual(A.after_payday, 4315);
  D.periods['2026-11'].items.find(i => i.id === 'x1').paid = true;
  D.current.moves.push({ id: 'm', date: '2026-12-06', amount: -40, note: 'Tesco' });
  A = C.currentAccount(D, '2026-12-06');
  assert.strictEqual(A.balance, 1175);
  D.current.moves.push({ id: 'f', date: '2026-12-10', amount: -32.99, note: 'iD Mobile' });
  assert.strictEqual(C.currentAccount(D, '2026-12-06').balance, 1175); // future-dated: not yet
  assert.strictEqual(C.currentAccount(D, '2026-12-06').before_payday.balance, 1175 - 32.99);
  D.current.moves = D.current.moves.filter(m => m.id !== 'f');
  const r = C.setCurrentBalance(D, 1150, { date: '2026-12-07' });
  assert.strictEqual(r.difference, -25); assert.strictEqual(C.currentAccount(D, '2026-12-07').balance, 1150);
});

test('statement closing balance', () => {
  const s = C.parseStatement(`"Date","Transaction type","Description","Paid out","Paid in","Balance"\n"05 Dec 2026","Direct debit","OCTOPUS","£92.40","","£1,265.00"\n"04 Dec 2026","Visa","TESCO","£10.00","","£1,357.40"`);
  assert.deepStrictEqual(s.closing, { date: '2026-12-05', balance: 1265 });
});

test('contracts: end from start + months, reminder window and status', () => {
  const D = { payees: { IDMOBILE: { name: 'iD Mobile', logo: 'idmobile.co.uk' } }, debts: [{ id: 'm', name: 'Mortgage' }], contracts: [
    { id: 'a', payee: 'IDMOBILE', kind: 'phone', start: '2026-12-18', months: 24 },
    { id: 'b', debt: 'm', kind: 'mortgage', name: 'Tracker', start: '2027-02-01', months: 24 },
  ] };
  const L = C.contractList(D, '2028-11-20');
  const a = L.find(c => c.id === 'a'), b = L.find(c => c.id === 'b');
  assert.strictEqual(a.end, '2028-12-17'); assert.strictEqual(a.remind_on, '2028-11-17'); assert.strictEqual(a.status, 'shop-around'); assert.strictEqual(a.name, 'iD Mobile');
  assert.strictEqual(b.end, '2029-01-31'); assert.strictEqual(b.remind_on, '2028-11-02'); assert.strictEqual(b.remind_days, 90);
  assert.strictEqual(C.contractList(D, '2029-02-05').find(c => c.id === 'b').status, 'ended');
});

test('yearly bills in a pay period', () => {
  const D = { recurring: [{ payee: 'MOT', freq: 'annual', months: [1] }, { payee: 'NET', freq: 'monthly' }], payees: { MOT: { name: 'MOT' }, NET: { name: 'Netflix' } },
    periods: { '2026-12': { items: [{ id: '1', date: '2027-01-12', payee: 'MOT', amount: 54.85, kind: 'out' }, { id: '2', date: '2027-01-02', payee: 'NET', amount: 9, kind: 'out' }] } } };
  assert.deepStrictEqual(C.yearlyBillsIn(D, '2026-12').map(x => x.name), ['MOT']);
});

test('recurring bill price changes: today\'s price and new months use the right one', () => {
  const r = { payee: 'ID', amount: 32.99, freq: 'monthly', day: 18, kind: 'out', prices: [{ from: '2027-04-01', amount: 34.79 }, { from: '2028-04-01', amount: 36.59 }] };
  assert.strictEqual(C.recurringAmount(r, '2026-12-06'), 32.99);
  assert.strictEqual(C.recurringAmount(r, '2027-04-18'), 34.79);
  assert.strictEqual(C.recurringAmount(r, '2028-05-18'), 36.59);
  const D = { settings: { payday: 23 }, recurring: [r], periods: { '2027-03': { payday: '2027-03-23', items: [] } }, payees: {} };
  assert.strictEqual(C.recurringFor(D, '2027-03')[0].amount, 34.79); // 18 April falls in the March period
});

test('payday plan: keep £1,200 in the current account and the spending account, the rest to ISAs', () => {
  const D = { settings: { payday: 21 }, debts: [], payees: { SALARY: { name: 'Salary', category: 'Income' }, BILL: { name: 'Bills', category: 'Housing' } },
    recurring: [], periods: {
      '2026-12': { payday: '2026-12-21', items: [{ id: 's', date: '2026-12-21', payee: 'SALARY', amount: 3300, kind: 'in' }, { id: 'b1', date: '2026-12-23', payee: 'BILL', amount: 1500, kind: 'out' }, { id: 'b2', date: '2027-01-10', payee: 'BILL', amount: 300, kind: 'out' }] },
      '2027-01': { payday: '2027-01-22', items: [{ id: 's2', date: '2027-01-22', payee: 'SALARY', amount: 3300, kind: 'in' }] },
    },
    savings: { accounts: [
      { id: 'inv', name: 'T212 Invest', type: 'invest', balances: [{ date: '2026-12-01', value: 900 }] },
      { id: 'c', name: 'Cash ISA', type: 'cash_isa', balances: [{ date: '2026-12-01', value: 5000 }] },
      { id: 'st', name: 'Stocks ISA', type: 'stocks_isa', balances: [{ date: '2026-12-01', value: 10000 }] },
    ] } };
  C.setCurrentBalance(D, 1265, { date: '2026-12-06' });
  const P = C.paydayPlan(D, '2026-12-06');
  assert.strictEqual(P.payday, '2026-12-21');
  assert.strictEqual(P.current.lowest_before_next_payday, 1265 + 3300 - 1800);
  assert.strictEqual(P.current.spare, 2765 - 1200);
  assert.strictEqual(P.invest.top_up, 300);
  // emergency target 6 × £1,800 = £10,800; cash ISA has £5,000, so the rest goes to cash first
  assert.deepStrictEqual(P.moves.map(m => [m.to, m.amount]), [['invest', 300], ['cash_isa', 1265]]);
  C.recordPlan(D, P.moves, '2026-12-21');
  assert.strictEqual(C.currentAccount(D, '2026-12-21').balance, 1265 - 1565);
});

test('payday plan with no ISAs sends the spare money to a savings account', () => {
  const D = { settings: { payday: 31 }, debts: [], payees: { SALARY: { name: 'Salary', category: 'Income' }, BILL: { name: 'Bills', category: 'Housing' } },
    recurring: [], periods: {
      '2026-12': { payday: '2026-12-31', items: [{ id: 's', date: '2026-12-31', payee: 'SALARY', amount: 2035, kind: 'in' }, { id: 'b', date: '2027-01-05', payee: 'BILL', amount: 900, kind: 'out' }] },
      '2027-01': { payday: '2027-01-29', items: [{ id: 's2', date: '2027-01-29', payee: 'SALARY', amount: 2035, kind: 'in' }, { id: 'b2', date: '2027-02-05', payee: 'BILL', amount: 900, kind: 'out' }] },
    },
    savings: { accounts: [{ id: 'fs', name: 'Flexible Saver', type: 'savings', balances: [{ date: '2026-12-21', value: 1500 }] }] } };
  C.setCurrentBalance(D, 1200, { date: '2026-12-21' });
  const P = C.paydayPlan(D, '2026-12-21');
  assert.deepStrictEqual(P.moves.map(m => [m.to, m.account, m.amount]), [['cash_isa', 'fs', 1135]]);
  const A = C.projectAccounts(D, '2026-12-21');
  assert.strictEqual(A.transfers['2026-12'].cash_isa, 1135);
  assert.strictEqual(A.transfers['2026-12'].stocks_isa, 0);
  C.applyPlanTransfers(D, '2026-12-21');
  assert.strictEqual(D.periods['2026-12'].items.find(i => i.plan === 'cash_isa').payee, 'TOCASH');
  assert.strictEqual(D.payees.TOCASH.name, 'Flexible Saver');
});

test('balance left after each debt payment', () => {
  const D = { settings: { payday: 21 }, recurring: [], payees: { VERY: { name: 'Very', category: 'Debt' } },
    debts: [{ id: 'v', name: 'Very', payee: 'VERY', balance: 400, balanceDate: '2026-12-01', apr: 0, payment: 150 }],
    periods: {
      '2026-12': { payday: '2026-12-21', items: [{ id: 'a', date: '2026-12-21', payee: 'VERY', amount: 150, kind: 'out' }] },
      '2027-01': { payday: '2027-01-21', items: [{ id: 'b', date: '2027-01-21', payee: 'VERY', amount: 150, kind: 'out' }] },
      '2027-02': { payday: '2027-02-19', items: [{ id: 'c', date: '2027-02-19', payee: 'VERY', amount: 150, kind: 'out' }] },
      '2027-03': { payday: '2027-03-19', items: [{ id: 'd', date: '2027-03-19', payee: 'VERY', amount: 150, kind: 'out' }] },
    } };
  const at = (k) => C.debtAfterPayment(D, D.periods[k].items[0]);
  assert.strictEqual(at('2026-12').balance_after, 250);
  assert.strictEqual(at('2027-01').balance_after, 100);
  assert.ok(at('2027-02').cleared);
  assert.strictEqual(at('2027-03').already_cleared, '2027-02-19');
});

test('bills move off weekends and bank holidays; income moves earlier; the mortgage stays put', () => {
  const D = { settings: { payday: 21 }, debts: [], payees: {},
    recurring: [
      { id: 'm', payee: 'RENT', amount: 750, freq: 'monthly', day: 23, kind: 'out', workday: 'none' },
      { id: 'b', payee: 'BB', amount: 30, freq: 'monthly', day: 23, kind: 'out' },
      { id: 'x', payee: 'XMAS', amount: 10, freq: 'annual', months: [12], day: 25, kind: 'out' },
      { id: 'i', payee: 'RENTIN', amount: 100, freq: 'monthly', day: 23, kind: 'in' },
      { id: 's', payee: 'SALARY', amount: 3000, freq: 'monthly', day: 'payday', kind: 'in' },
    ],
    periods: { '2026-12': { payday: '2026-12-21', items: [] }, '2027-01': { payday: '2027-01-21', items: [] } } };
  const jan = C.recurringFor(D, '2027-01');
  const on = (list, p) => list.find(i => i.payee === p).date;
  // 23 Jan 2027 is a Saturday
  assert.strictEqual(on(jan, 'RENT'), '2027-01-23');
  assert.strictEqual(on(jan, 'BB'), '2027-01-25');
  assert.strictEqual(on(jan, 'RENTIN'), '2027-01-22');
  assert.strictEqual(on(jan, 'SALARY'), '2027-01-21');
  // Christmas Day 2026 (Fri) → Boxing Day substitute Mon 28 → Tue 29
  assert.strictEqual(on(C.recurringFor(D, '2026-12'), 'XMAS'), '2026-12-29');
  // existing payments made before the rules: re-dated, but hand-moved ones left alone
  D.periods['2027-01'].items = [{ id: '1', payee: 'BB', amount: 30, kind: 'out', date: '2027-01-23' }, { id: '2', payee: 'RENT', amount: 750, kind: 'out', date: '2027-01-23' }];
  D.periods['2026-12'].items = [{ id: '3', payee: 'BB', amount: 30, kind: 'out', date: '2026-12-29' }];
  const moved = C.redateRecurring(D, '2026-12');
  assert.deepStrictEqual(moved.map(m => [m.payee, m.to]), [['BB', '2027-01-25']]);
  assert.strictEqual(D.periods['2026-12'].items[0].date, '2026-12-29');
  // switching the mortgage to "next" moves it; back to "none" moves it back
  D.recurring[0].workday = 'next'; C.redateRecurring(D, '2026-12');
  assert.strictEqual(D.periods['2027-01'].items.find(i => i.payee === 'RENT').date, '2027-01-25');
  D.recurring[0].workday = 'none'; C.redateRecurring(D, '2026-12');
  assert.strictEqual(D.periods['2027-01'].items.find(i => i.payee === 'RENT').date, '2027-01-23');
});

test('payday plan transfers and running balances', () => {
  const t = C.today(), pd1 = C.addDays(t, 5), pd2 = C.addDays(pd1, 30);
  const k1 = pd1.slice(0, 7) === t.slice(0, 7) ? C.nextKey(t.slice(0, 7)) : pd1.slice(0, 7);
  const k0 = C.prevKey(k1), k2 = C.nextKey(k1);
  const D = { settings: { payday: 21, plan: { invest_spend: 300 } }, debts: [], recurring: [],
    payees: { SALARY: { name: 'Salary', category: 'Income' }, RENT: { name: 'Mortgage' }, PRIME: { name: 'Prime', from: 'other' } },
    current: { name: 'Nationwide FlexDirect', balance: 1500, date: t, paidIds: [] },
    savings: { accounts: [
      { id: 'inv', name: 'Trading 212 Invest', type: 'invest', balances: [{ date: t, value: 900 }] },
      { id: 'cash', name: 'Trading 212 Cash ISA', type: 'cash_isa', balances: [{ date: t, value: 50000 }] },
      { id: 'stk', name: 'Trading 212 Stocks ISA', type: 'stocks_isa', balances: [{ date: t, value: 1000 }] },
    ] },
    periods: {
      [k0]: { payday: C.addDays(t, -25), items: [{ id: 'b0', date: C.addDays(t, 2), payee: 'RENT', amount: 200, kind: 'out' }] },
      [k1]: { payday: pd1, items: [
        { id: 's1', date: pd1, payee: 'SALARY', amount: 3000, kind: 'in' },
        { id: 'r1', date: C.addDays(pd1, 2), payee: 'RENT', amount: 1000, kind: 'out' },
        { id: 'p1', date: C.addDays(pd1, 3), payee: 'PRIME', amount: 9, kind: 'out' } ] },
      [k2]: { payday: pd2, items: [
        { id: 's2', date: pd2, payee: 'SALARY', amount: 3000, kind: 'in' },
        { id: 'r2', date: C.addDays(pd2, 2), payee: 'RENT', amount: 1000, kind: 'out' } ] },
    } };
  C.applyPlanTransfers(D);
  const mv = (k) => Object.fromEntries(D.periods[k].items.filter(i => i.plan).map(i => [i.plan, i.amount]));
  // k1: 1500 − 200 + 3000 − 1000 = 3300 lowest → 2100 spare; invest 900 → top up 300; stocks 1800 (cash ISA already over target)
  assert.deepStrictEqual(mv(k1), { invest: 300, stocks_isa: 1800 });
  // k2: start 1200, +3000 −1000 → spare 2000; invest 1200 − 9 prime − 300 spending → top up 309
  assert.deepStrictEqual(mv(k2), { invest: 309, stocks_isa: 1691 });
  const P = C.projectAccounts(D);
  assert.strictEqual(P.balances.b0.after, 1300);
  assert.strictEqual(P.balances.r1.after, 1200);
  assert.strictEqual(P.balances.p1.after, 1191); // the spending account after the T212 bill
  assert.strictEqual(P.balances.r2.after, 1200);
  // the plan's own figure for the next payday matches, and isn't eaten by its own transfers
  const plan = C.paydayPlan(D);
  assert.strictEqual(plan.total_to_move, 2100);
  // ticking the transfer keeps it and stops recalculating that month
  D.periods[k1].items.find(i => i.plan === 'stocks_isa').paid = true;
  D.periods[k1].items.find(i => i.plan === 'stocks_isa').amount = 1500;
  C.applyPlanTransfers(D);
  assert.strictEqual(mv(k1).stocks_isa, 1500);
  // turned off: unpaid transfers go
  D.settings.plan.add_transfers = false; C.applyPlanTransfers(D);
  assert.deepStrictEqual(mv(k2), {});
});

test('card spending from the spending account history', () => {
  const t = C.today();
  const D = { settings: { payday: 21, plan: { invest_spend: 300 } }, debts: [], recurring: [], payees: { PRIME: { name: 'Prime', from: 'other' } }, periods: {},
    savings: { accounts: [{ id: 'inv', name: 'Trading 212 Invest', type: 'invest', balances: [], contributions: [] }] } };
  const acc = D.savings.accounts[0];
  assert.deepStrictEqual([C.investSpending(D).method, C.investSpending(D).monthly], ['manual', 300]);
  // deposits only: median of the last three months
  let k = t.slice(0, 7); const ms = []; for (let i = 0; i < 3; i++) { k = C.prevKey(k); ms.push(k); }
  acc.contributions = [[ms[0], 320], [ms[1], 280], [ms[2], 1500]].map(([m, a], i) => ({ id: 'c' + i, date: m + '-22', amount: a, kind: 'personal' }));
  assert.deepStrictEqual([C.investSpending(D).method, C.investSpending(D).monthly], ['manual', 300]); // your figure wins over deposits
  D.settings.plan.invest_spend = 0;
  assert.deepStrictEqual([C.investSpending(D).method, C.investSpending(D).monthly], ['deposits', 320]);
  // 61 days of balances: paid in 600, value up 40 of which 30 market gain, so 590 spent → about £294 a month
  acc.balances = [{ date: C.addDays(t, -61), value: 1200, pl: 10 }, { date: t, value: 1240, pl: 40 }];
  acc.contributions = [{ id: 'd1', date: C.addDays(t, -40), amount: 300, kind: 'personal' }, { id: 'd2', date: C.addDays(t, -10), amount: 300, kind: 'personal' }];
  const r = C.investSpending(D);
  assert.strictEqual(r.method, 'balances'); assert.ok(Math.abs(r.monthly - 590 / 61 * 30.44) < 0.02, r.monthly);
});

test('spending account gets at least £50 on payday, the rest to the Stocks ISA', () => {
  const t = C.today(), pd = C.addDays(t, 3), k = pd.slice(0, 7) === t.slice(0, 7) ? C.nextKey(t.slice(0, 7)) : pd.slice(0, 7);
  const D = { settings: { payday: 21 }, debts: [], recurring: [], payees: { SALARY: { name: 'Salary' } },
    current: { name: 'Nationwide', balance: 1200, date: t, paidIds: [] },
    savings: { accounts: [{ id: 'inv', name: 'Trading 212 Invest', type: 'invest', balances: [{ date: t, value: 1250 }] },
      { id: 'stk', name: 'Trading 212 Stocks ISA', type: 'stocks_isa', balances: [{ date: t, value: 5000 }] }] },
    periods: { [C.prevKey(k)]: { payday: C.addDays(t, -27), items: [] }, [k]: { payday: pd, items: [{ id: 's', date: pd, payee: 'SALARY', amount: 1000, kind: 'in' }] } } };
  C.applyPlanTransfers(D);
  const mv = Object.fromEntries(D.periods[k].items.filter(i => i.plan).map(i => [i.plan, i.amount]));
  assert.deepStrictEqual(mv, { invest: 50, stocks_isa: 950 });
  const b = C.projectAccounts(D).balances;
  assert.deepStrictEqual([b[`plan:${k}:invest`].to.after, b[`plan:${k}:stocks_isa`].to.after], [1300, 5950]);
  assert.strictEqual(C.paydayPlan(D).invest.top_up, 50);
});

test('current account: pay lands before that day\'s bills when finding the lowest point', () => {
  const t = C.today(), pd = C.addDays(t, 4), k = pd.slice(0, 7) === t.slice(0, 7) ? C.nextKey(t.slice(0, 7)) : pd.slice(0, 7);
  const D = { settings: { payday: 21 }, debts: [], recurring: [], payees: { SALARY: { name: 'Salary' }, X: { name: 'Bill' } },
    current: { name: 'Nationwide', balance: 500, date: t, paidIds: [] },
    periods: { [C.prevKey(k)]: { payday: C.addDays(t, -26), items: [] }, [k]: { payday: pd, items: [
      { id: 'b', date: pd, payee: 'X', amount: 800, kind: 'out' }, { id: 's', date: pd, payee: 'SALARY', amount: 3000, kind: 'in' }] } } };
  const ca = C.currentAccount(D);
  assert.strictEqual(ca.lowest.balance, 500);
  assert.strictEqual(ca.after_payday, 2700);
});

test('changing a bill\'s day moves its unpaid payments', () => {
  const D = { settings: { payday: 21 }, debts: [], payees: {},
    recurring: [{ id: 'b', payee: 'BB', amount: 30, freq: 'monthly', day: 23, kind: 'out' }],
    periods: { '2026-12': { payday: '2026-12-21', items: [{ id: '1', payee: 'BB', amount: 30, kind: 'out', date: '2026-12-23' }] },
      '2027-01': { payday: '2027-01-22', items: [{ id: '2', payee: 'BB', amount: 30, kind: 'out', date: '2027-01-25' }, { id: '3', payee: 'BB', amount: 30, kind: 'out', date: '2027-01-10', note: 'moved by hand' }] },
      '2027-02': { payday: '2027-02-23', items: [{ id: '4', payee: 'BB', amount: 30, kind: 'out', date: '2027-02-23', paid: true }] } } };
  const before = JSON.parse(JSON.stringify(D.recurring[0]));
  D.recurring[0].day = 27;
  C.redateRecurring(D, '2026-12', { BB: before });
  const at = (k, id) => D.periods[k].items.find(i => i.id === id)?.date;
  assert.strictEqual(at('2026-12', '1'), '2026-12-29'); // 27th is a Sunday, 28th the Boxing Day holiday
  assert.strictEqual(at('2027-01', '2'), '2027-01-27');
  assert.strictEqual(at('2027-01', '3'), '2027-01-10');
  assert.strictEqual(at('2027-02', '4'), '2027-02-23');
});

test('0% deal: shows whether a debt is cleared before interest starts', () => {
  const D = budget(), base = [{ from: '2020-01-01', rate: 4 }];
  const deal = (payment) => ({ id: 'v', name: 'Very', balance: 400, balanceDate: '2026-12-01', apr: 0, payment, rates: [{ from: '2027-06-01', apr: 29.9 }] });
  const ok = C.interestFree(C.debtProjection(D, deal(80), base), '2026-12-16');
  assert.strictEqual(ok.ends, '2027-06-01'); assert.strictEqual(ok.clears_in_time, true);
  assert.ok(ok.payoff < '2027-06-01'); assert.ok(ok.spare_days > 0); assert.strictEqual(ok.owed_when_it_ends, 0);
  const late = C.interestFree(C.debtProjection(D, deal(20), base), '2026-12-16');
  assert.strictEqual(late.clears_in_time, false); assert.ok(late.owed_when_it_ends > 200); assert.ok(late.monthly_needed > 20);
  assert.strictEqual(C.interestFree(C.debtProjection(D, { ...deal(80), apr: 5, rates: [] }, base)), null);
});

test('debt progress: paid off since taken out, and time through the term', () => {
  const D = budget(), base = [{ from: '2020-01-01', rate: 4 }];
  const d = { id: 'm', name: 'Mortgage', balance: 54751.44, balanceDate: '2026-12-03', apr: 4.56, payment: 750, termEnd: '2034-05-01', original: 92000, startDate: '2017-03-01' };
  const P = C.debtProjection(D, d, base), g = C.debtProgress(d, P, '2026-12-16');
  // the balance "now" moves on with the real date as monthly payments are assumed, so check against it
  assert.ok(P.now < 54751.44 && P.now > 40000); assert.strictEqual(g.pct, Math.round((92000 - P.now) / 92000 * 10000) / 100); assert.ok(g.time_pct > 55 && g.time_pct < 58); assert.strictEqual(g.end_is_term, true);
  assert.strictEqual(C.debtProgress({ ...d, original: undefined }, C.debtProjection(D, d, base)), null);
  const noStart = C.debtProgress({ ...d, startDate: undefined }, C.debtProjection(D, d, base));
  assert.ok(noStart.pct > 0); assert.strictEqual(noStart.time_pct, undefined);
});

test('re-dating doesn\'t mix up a month whose new date lands on the next month\'s old date', () => {
  // day 1 → 27: Feb 27 2027 is a Saturday so February's moves to Mon 1 Mar — where March's payment already is
  const D = { settings: { payday: 31 }, debts: [], payees: {}, recurring: [{ id: 'n', payee: 'NCO', amount: 100, freq: 'monthly', day: 1, kind: 'out' }],
    periods: { '2027-01': { payday: '2027-01-29', items: [{ id: 'f', payee: 'NCO', amount: 100, kind: 'out', date: '2027-02-01' }] },
      '2027-02': { payday: '2027-02-26', items: [{ id: 'm', payee: 'NCO', amount: 100, kind: 'out', date: '2027-03-01' }] },
      '2027-03': { payday: '2027-03-31', items: [] } } };
  const before = JSON.parse(JSON.stringify(D.recurring[0])); D.recurring[0].day = 27;
  C.redateRecurring(D, '2027-01', { NCO: before });
  const all = Object.values(D.periods).flatMap(p => p.items).map(i => i.date).sort();
  assert.deepStrictEqual(all, ['2027-03-01', '2027-03-30']); // Easter Monday 29 Mar → Tue 30
});

test('moving a bill onto the payday keeps one payment in each pay period', () => {
  // paid on the last working day; the bill moves from the 1st to the last day of the month
  const D = { settings: { payday: 31 }, debts: [], payees: {}, recurring: [{ id: 'm', payee: 'MORT', amount: 635, freq: 'monthly', day: 1, kind: 'out' }],
    periods: { '2026-12': { payday: '2026-12-31', items: [{ id: 'a', payee: 'MORT', amount: 635, kind: 'out', date: '2027-01-04' }] },
      '2027-01': { payday: '2027-01-29', items: [{ id: 'b', payee: 'MORT', amount: 635, kind: 'out', date: '2027-02-01' }] },
      '2027-02': { payday: '2027-02-26', items: [{ id: 'c', payee: 'MORT', amount: 635, kind: 'out', date: '2027-03-01' }] },
      '2027-03': { payday: '2027-03-31', items: [{ id: 'd', payee: 'MORT', amount: 635, kind: 'out', date: '2027-04-01' }] } } };
  const before = JSON.parse(JSON.stringify(D.recurring[0])); D.recurring[0].day = 'last';
  C.redateRecurring(D, '2026-12', { MORT: before });
  const dates = Object.fromEntries(Object.entries(D.periods).map(([k, p]) => [k, p.items.map(i => i.date)]));
  assert.deepStrictEqual(dates, { '2026-12': ['2026-12-31'], '2027-01': ['2027-02-01'], '2027-02': ['2027-03-01'], '2027-03': ['2027-03-31'] });
});

test('monthly to quarterly removes the off-schedule unpaid payments', () => {
  const D = { settings: { payday: 31 }, debts: [], payees: {}, recurring: [{ id: 'w', payee: 'WATER', amount: 60, freq: 'quarterly', months: [1, 4, 7, 10], day: 9, kind: 'out' }],
    periods: { '2027-01': { payday: '2027-01-29', items: [{ id: 'a', payee: 'WATER', amount: 60, kind: 'out', date: '2027-02-01' }] },
      '2027-03': { payday: '2027-03-31', items: [{ id: 'b', payee: 'WATER', amount: 60, kind: 'out', date: '2027-04-09' }, { id: 'c', payee: 'WATER', amount: 60, kind: 'out', date: '2027-05-04', paid: true }] } } };
  const gone = C.pruneRecurring(D, D.recurring[0], '2027-01');
  assert.deepStrictEqual(gone.map(g => g.date), ['2027-02-01']);
  assert.deepStrictEqual(D.periods['2027-03'].items.map(i => i.id), ['b', 'c']);
});

test('weekly bills land on every chosen weekday in the pay period', () => {
  const D = { settings: { payday: 31 }, debts: [], payees: {}, recurring: [{ id: 'o', payee: 'OCADO', amount: 100, freq: 'weekly', weekday: 4, months: [], kind: 'out' }],
    periods: { '2027-01': { payday: '2027-01-29', items: [] }, '2027-02': { payday: '2027-02-26', items: [] } } };
  const dates = C.recurringFor(D, '2027-01').map(i => i.date);
  assert.deepStrictEqual(dates, ['2027-02-04', '2027-02-11', '2027-02-18', '2027-02-25']); // Thursdays from 29 Jan to 25 Feb
  assert.strictEqual(C.perYearCount(D.recurring[0]), 52);
  // switching weekday: off-day unpaid payments go
  D.periods['2027-01'].items = C.recurringFor(D, '2027-01');
  D.recurring[0].weekday = 5;
  assert.strictEqual(C.pruneRecurring(D, D.recurring[0], '2027-01').length, 4);
});

test('a car counts towards net worth, not savings, and loses value between valuations', () => {
  const D = { savings: { accounts: [
    { id: 'isa', name: 'ISA', type: 'cash_isa', balances: [{ date: '2026-01-01', value: 1000 }] },
    { id: 'car', name: 'Golf', type: 'vehicle', note: '2014 GTI', balances: [{ date: '2026-01-01', value: 10000, mileage: 50000 }] } ] } };
  const S = C.savingsSummary(D, { t: '2027-01-01', debtsNow: 500 });
  assert.strictEqual(S.total, 1000);
  assert.ok(S.assets > 8990 && S.assets < 9010, String(S.assets)); // 10% a year by default
  assert.strictEqual(S.net_worth, C.round2(1000 + S.assets - 500));
  const car = S.accounts.find(a => a.id === 'car');
  assert.deepStrictEqual([car.asset, car.details, car.mileage, car.assumed_growth_pct], [true, '2014 GTI', 50000, -10]);
  assert.strictEqual(C.accountValue(D, D.savings.accounts[1], '2027-01-01').estimated, true);
});

test('an asset\'s tagged bills and depreciation give its cost to own', () => {
  const D = { payees: { CARINS: { name: 'Car Insurance' }, VTAX: { name: 'Vehicle Tax' } }, periods: {
      '2026-06': { items: [{ payee: 'CARINS', amount: 330, kind: 'out', paid: true, date: '2026-06-23' }] } },
    recurring: [{ payee: 'CARINS', amount: 330, freq: 'annual', months: [6], kind: 'out', prices: [{ from: '2026-12-01', amount: 350 }] }, { payee: 'VTAX', amount: 225, freq: 'annual', months: [1], kind: 'out' }],
    savings: { accounts: [{ id: 'car', name: 'Golf', type: 'vehicle', bills: ['CARINS', 'VTAX'], balances: [{ date: '2027-01-01', value: 11000 }] }] } };
  const c = C.savingsSummary(D, { t: '2027-01-01', debtsNow: 0 }).accounts[0].costs;
  assert.deepStrictEqual(c.bills.map(b => b.per_year), [350, 225]); // today's price
  assert.deepStrictEqual([c.running_per_year, c.depreciation_per_year, c.total_per_year, c.per_month, c.paid_last_12_months], [575, 1100, 1675, 139.58, 330]);
});

test('a car\'s depreciation comes from its own valuations when there are enough', () => {
  const car = { id: 'c', type: 'vehicle', balances: [{ date: '2019-02-01', value: 15495 }, { date: '2027-01-01', value: 11000 }] };
  assert.strictEqual(C.observedRate(car), -4.2);
  assert.strictEqual(C.growthOf(car), -4.2);
  assert.strictEqual(C.growthOf({ ...car, balances: [car.balances[1]] }), -10); // one valuation: the default
  assert.strictEqual(C.growthOf({ ...car, growth: -6 }), -6); // a rate you set wins
  const c = C.assetCosts({ recurring: [], payees: {}, periods: {} }, car, '2027-01-01');
  assert.deepStrictEqual([c.depreciation_per_year, c.depreciation_from, c.running_per_month], [462, 'valuations', 0]);
});
