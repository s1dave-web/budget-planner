const test = require('node:test');
const assert = require('node:assert');
const C = require('../lib/core');

test('employer pension is read from each payslip layout', () => {
  const want = { 'columns-layout': 300, 'older-inline-layout': 200, 'older-split-layout': 200, 'older-split-layout-extra-deduction': 300 };
  for (const [f, v] of Object.entries(want)) {
    const it = require(`./fixtures/${f}.json`);
    assert.strictEqual(C.parsePayslipItems(it.items || it, true).fields.employerPension, v, f);
  }
});

const D = () => ({
  debts: [], periods: {},
  payslips: [
    { payDate: '2026-10-23', gross: 5000, tax: 900, ni: 150, pension: 200, employerPension: 400, basic: 5200, pensionSacrifice: true, net: 3950 },
    { payDate: '2026-11-23', gross: 5000, tax: 900, ni: 150, pension: 200, employerPension: 400, basic: 5200, pensionSacrifice: true, net: 3950 },
    { payDate: '2026-03-23', gross: 3000, tax: 400, ni: 200, pension: 100, employerPension: null, basic: 3100, pensionSacrifice: true, net: 2400 },
  ],
  savings: { accounts: [
    { id: 'w', name: 'Workplace', type: 'workplace', fromPayslips: true, growth: 0, balances: [{ date: '2026-11-01', value: 10000 }] },
    { id: 's', name: 'SIPP', type: 'sipp', balances: [{ date: '2026-12-01', value: 50000 }], contributions: [{ date: '2026-12-02', amount: 800, kind: 'personal' }] },
    { id: 'i', name: 'S&S ISA', type: 'stocks_isa', balances: [{ date: '2026-12-01', value: 9000 }], contributions: [{ date: '2026-05-01', amount: 12000 }, { date: '2025-05-01', amount: 20000 }], holdings: [{ ticker: 'VWRP', pct: 100 }] },
    { id: 'c', name: 'Cash ISA', type: 'cash_isa', balances: [{ date: '2026-12-01', value: 11000 }], contributions: [{ date: '2026-06-01', amount: 9000 }] },
  ] },
});

test('workplace pension estimate adds payslip contributions after the last balance', () => {
  const v = C.accountValue(D(), D().savings.accounts[0], '2026-12-03');
  assert.strictEqual(v.value, 10600); // only the Nov slip is after 1 Nov: 200 + 400
  assert.ok(v.estimated);
  const once = { ...D().savings.accounts[0], employerIncludesSacrifice: true };
  assert.strictEqual(C.accountValue(D(), once, '2026-12-03').value, 10400);
});

test('growth compounds from the balance date', () => {
  const a = { type: 'workplace', balances: [{ date: '2025-12-03', value: 10000 }] };
  const v = C.accountValue({ payslips: [] }, a, '2026-12-03');
  assert.ok(Math.abs(v.value - 10500) < 2, String(v.value)); // default 5% a year
});

test('SIPP personal payments get 25% relief added', () => {
  const v = C.accountValue(D(), D().savings.accounts[1], '2026-12-03');
  assert.strictEqual(v.value, 51000);
});

test('ISA allowance counts personal payments in the tax year only, and flags going over', () => {
  const isa = C.isaAllowance(D(), 2026);
  assert.strictEqual(isa.used, 21000); assert.strictEqual(isa.left, 0); assert.ok(isa.over);
  assert.strictEqual(C.isaAllowance(D(), 2025).used, 20000);
});

test('pension stats split employee and employer, with tax/NI saving estimates', () => {
  const P = C.pensionStats(D());
  const y26 = P.years.find(y => y.start === 2026), y25 = P.years.find(y => y.start === 2025);
  assert.strictEqual(y26.employee, 400); assert.strictEqual(y26.employer, 800); assert.strictEqual(y26.total, 1200);
  assert.strictEqual(y26.employee_pct_of_basic, 3.85);
  assert.strictEqual(y25.employer_known, 0); assert.strictEqual(P.missing_employer, 1);
  // £5,200 pre-sacrifice pay is above the £4,189 monthly upper limit: 40% tax and 2% NI saved on the £200
  assert.deepStrictEqual(C.slipPensionSaving(D().payslips[0]), { tax: 80, ni: 4 });
  // £3,100 is below it: 20% tax and 8% NI (2025/26)
  assert.deepStrictEqual(C.slipPensionSaving(D().payslips[2]), { tax: 20, ni: 8 });
});

test('summary totals and net worth', () => {
  const S = C.savingsSummary(D(), { t: '2026-12-03', debtsNow: 60000 });
  assert.strictEqual(S.total, 10600 + 51000 + 9000 + 11000);
  assert.strictEqual(S.pensions, 61600); assert.strictEqual(S.isas, 20000);
  assert.strictEqual(S.net_worth, S.total - 60000);
  assert.strictEqual(S.accounts.find(a => a.id === 'i').holdings[0].value, 9000);
});
