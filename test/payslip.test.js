// Run with: npm test
const test = require('node:test');
const assert = require('node:assert');
const C = require('../lib/core');

test('column-style payslip (labels and values on separate lines)', () => {
  const { items } = require('./fixtures/columns-layout.json');
  const { fields, found } = C.parsePayslip(C.linesFromItems(items), false);
  assert.deepStrictEqual(
    { payDate: fields.payDate, taxCode: fields.taxCode, gross: fields.gross, tax: fields.tax, ni: fields.ni, pension: fields.pension, net: fields.net, other: fields.other, pensionSacrifice: fields.pensionSacrifice },
    { payDate: '2026-11-23', taxCode: '1257L', gross: 3000, tax: 400, ni: 150, pension: 150, net: 2450, other: 0, pensionSacrifice: true });
  assert.ok(found >= 7);
  assert.strictEqual(fields.basic, 2800);      // not the "Salary (Back Pay)" line
  assert.strictEqual(fields.overtime, 102);
  assert.strictEqual(C.normaliseSlip(fields).difference, 0);
});

test('simple one-line-per-figure payslip with YTD and employer pension', () => {
  const lines = ['Payment date: 23 Feb 2027   Tax code 1285L   NI letter A', 'Gross pay   £3,421.50', 'Income Tax   £506.40', 'Employee NI   £219.30',
    'Pension (salary sacrifice)   £177.94', 'Employer pension contribution   £300.00', 'Taxable pay to date   £30,123.00', 'Tax paid to date   £5,100.00', 'Take home pay   £2,695.80'];
  const { fields } = C.parsePayslip(lines, false);
  assert.strictEqual(fields.payDate, '2027-02-23');
  assert.deepStrictEqual([fields.gross, fields.tax, fields.ni, fields.pension, fields.net], [3421.5, 506.4, 219.3, 177.94, 2695.8]);
  assert.strictEqual(fields.pensionSacrifice, true);
});

test('pension taken after gross, with This Period / YTD columns', () => {
  const lines = ['Pay Date: 22/01/2027', 'Tax Code: 1285L', 'Total Gross Pay  3,792.81  35,923.10', 'PAYE Tax  512.20  5,980.10', 'National Insurance  249.18  2,401.90',
    'Pension  169.02  1,690.20', 'Employer Pension  253.53  2,535.30', 'Net Pay  2,862.41  25,850.90'];
  const { fields } = C.parsePayslip(lines, true);
  assert.deepStrictEqual([fields.gross, fields.tax, fields.ni, fields.pension, fields.net], [3792.81, 512.2, 249.18, 169.02, 2862.41]);
  assert.strictEqual(fields.pensionSacrifice, false);
});

test('pay periods: a payslip links to the salary in its period', () => {
  const D = { settings: { payday: 23 }, payees: {}, recurring: [], debts: [], pay: {}, periods: {
    '2027-01': { payday: '2027-01-22', items: [{ id: 'a', date: '2027-01-22', payee: 'SALARY', amount: 3000, kind: 'in', paid: false }] },
    '2027-02': { payday: '2027-02-23', items: [] } } };
  const slip = C.normaliseSlip({ id: 'slip000001', payDate: '2027-02-20', gross: 3000, tax: 400, ni: 150, pension: 0, net: 2450 });
  const r = C.applyPayslip(D, slip);
  assert.strictEqual(r.month, '2027-01');                // paid before the Feb payday -> January period
  assert.strictEqual(D.periods['2027-01'].items[0].amount, 2450);
  assert.strictEqual(D.periods['2027-01'].items[0].verified, true);
});

test('CSV import and earnings history with pay rises', () => {
  const csv = 'Pay date,Gross,Tax,NI,Pension,Net pay,Basic\n23/01/2025,3000,350,150,0,2500,3000\n"23/02/2025","£3,000.00",350,150,0,2500,3000\n23/04/2025,3100,370,158,0,2572,3100\n';
  const list = C.payslipsFromCsv(csv);
  assert.strictEqual(list.length, 3);
  assert.deepStrictEqual([list[1].payDate, list[1].gross, list[1].basic], ['2025-02-23', 3000, 3000]);
  const D = { pay: { rates: { basicLimit: 37700, higherLimit: 125140, basic: 20, higher: 40, additional: 45, taperFrom: 100000, niPT: 12570, niUEL: 50270, niMain: 8, niUpper: 2 } },
    payslips: list.map((s, i) => C.normaliseSlip({ ...s, id: 'x' + i })) };
  const H = C.earningsHistory(D);
  assert.strictEqual(H.rises.length, 1);
  assert.strictEqual(H.rises[0].pct, 3.33);
  assert.deepStrictEqual(H.years.map(y => y.tax_year), ['2024/25', '2025/26']);
  assert.strictEqual(H.basic_now.yearly, 37200);
});

test('earnings history with a single payslip (no pay rises yet)', () => {
  const D = { payslips: [C.normaliseSlip({ id: 'one', payDate: '2026-11-23', gross: 4282.71, tax: 647.2, ni: 253.15, pension: 194.6, pensionSacrifice: true, net: 3382.36, basic: 3558.75 })] };
  const H = C.earningsHistory(D);
  assert.strictEqual(H.rises.length, 0);
  assert.strictEqual(H.basic_now.since, '2026-11-23');
  assert.strictEqual(H.basic_start.date, '2026-11-23');
  for (const k of ['from', 'to']) assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(H[k]));
});

test('debts: daily interest, tracker following the base rate with a next-month lag', () => {
  const D = { settings: { payday: 23 }, payees: {}, recurring: [], periods: {
    '2026-12': { payday: '2026-12-18', items: [{ id: 'a', date: '2026-12-23', payee: 'M', amount: 750, kind: 'out', paid: false }] },
    '2027-01': { payday: '2027-01-22', items: [{ id: 'b', date: '2027-01-23', payee: 'M', amount: 750, kind: 'out', paid: false }] },
    '2027-02': { payday: '2027-02-23', items: [{ id: 'c', date: '2027-02-23', payee: 'M', amount: 750.8, kind: 'out', paid: false }] } } };
  const d = { id: 'm', name: 'Mortgage', balance: 54751.44, balanceDate: '2026-12-03', apr: 4.56, payment: 750, payee: 'M', rates: [{ from: '2027-02-01', margin: 0.94, nextMonth: true, payment: 750.8 }] };
  const base = [{ from: '2025-12-18', rate: 3.75 }, { from: '2026-11-05', rate: 4 }];
  assert.strictEqual(C.rateOn(d, '2027-01-31', base).apr, 4.56);
  assert.strictEqual(C.rateOn(d, '2027-02-01', base).apr, 4.94);
  // a base cut on 17 Dec applies to the tracker from the 1st of the next month
  const cut = [...base, { from: '2027-03-18', rate: 3.75 }];
  assert.strictEqual(C.rateOn(d, '2027-03-31', cut).apr, 4.94);
  assert.strictEqual(C.rateOn(d, '2027-04-01', cut).apr, 4.69);
  // December: 28 days of interest at 4.56% added on 31 Dec, minus the 23 Dec payment
  const sim = C.simulateDebt(D, d, { base });
  const dec = sim.pts.find(p => p.date === '2026-12-31').bal;
  const expectedDec = 54751.44 - 750 + (20 * 54751.44 + 8 * (54751.44 - 750)) * 0.0456 / 365;
  assert.ok(Math.abs(dec - expectedDec) < 0.01, `${dec} vs ${expectedDec}`);
  assert.ok(sim.payoff > '2033-12-31' && sim.payoff < '2034-06-01');
});

test('older payroll layouts (positions on the page decide which number belongs to which label)', () => {
  const a = C.parsePayslipItems(require('./fixtures/older-inline-layout.json').items, false);
  assert.ok(a.addsUp);
  assert.deepStrictEqual([a.fields.payDate, a.fields.taxCode, a.fields.gross, a.fields.tax, a.fields.ni, a.fields.pension, a.fields.pensionSacrifice, a.fields.net, a.fields.basic, a.fields.overtime],
    ['2020-01-31', '1250L', 1990, 200, 160, 100, true, 1630, 2000, 90]);
  const b = C.parsePayslipItems(require('./fixtures/older-split-layout.json').items, false);
  assert.ok(b.addsUp);
  assert.deepStrictEqual([b.fields.payDate, b.fields.taxCode, b.fields.gross, b.fields.tax, b.fields.ni, b.fields.pension, b.fields.pensionSacrifice, b.fields.net, b.fields.basic],
    ['2021-01-31', '1282L', 1950, 150, 140, 100, true, 1660, 2000]);
  // the newer layout still reads the same through the position-aware reader
  const c = C.parsePayslipItems(require('./fixtures/columns-layout.json').items, false);
  assert.deepStrictEqual([c.fields.gross, c.fields.tax, c.fields.ni, c.fields.net, c.fields.pension], [3000, 400, 150, 2450, 150]);
});

test('an unlisted deduction is found through the printed total deductions', () => {
  const r = C.parsePayslipItems(require('./fixtures/older-split-layout-extra-deduction.json').items, false);
  assert.ok(r.addsUp);
  assert.deepStrictEqual([r.fields.gross, r.fields.tax, r.fields.ni, r.fields.other, r.fields.net, r.fields.pension, r.fields.pensionSacrifice, r.fields.basic, r.fields.overtime],
    [3900, 600, 300, 20, 2980, 150, true, 3000, 1000]);
  assert.strictEqual(C.normaliseSlip(r.fields).difference, 0);
});

test('payday: the 23rd, or the working day before (weekends and England & Wales bank holidays)', () => {
  const D = { settings: { payday: 23 }, periods: {} };
  assert.strictEqual(C.defaultPayday(D, '2027-05'), '2027-05-21'); // Sunday -> Friday
  assert.strictEqual(C.defaultPayday(D, '2027-10'), '2027-10-22'); // Saturday -> Friday
  assert.strictEqual(C.defaultPayday(D, '2027-08'), '2027-08-23'); // a normal Monday
  assert.strictEqual(C.defaultPayday(D, '2035-03'), '2035-03-22'); // Good Friday -> Thursday
  D.settings.decemberPayday = 18;
  assert.strictEqual(C.defaultPayday(D, '2026-12'), '2026-12-18');
  assert.strictEqual(C.defaultPayday(D, '2027-12'), '2027-12-17'); // the 18th is a Saturday
  assert.deepStrictEqual([...C.bankHolidays(2027)].sort(), ['2027-01-01', '2027-03-26', '2027-03-29', '2027-05-03', '2027-05-31', '2027-08-30', '2027-12-27', '2027-12-28']);
  // GOV.UK's list wins for the years it covers (2022: spring holiday moved to 2 June, plus 3 June and 19 Sept)
  C.setHolidays(['2022-01-03', '2022-04-15', '2022-04-18', '2022-05-02', '2022-06-02', '2022-06-03', '2022-08-29', '2022-09-19', '2022-12-26', '2022-12-27']);
  assert.ok(!C.isWorkingDay('2022-09-19') && C.isWorkingDay('2022-05-30'));
  C.setHolidays([]);
});

test('payslips with their figures only in PDF form fields (2011-15 payroll layout)', () => {
  const fields = { ZYW2PAY10: ['SALARY'], ZYW2MTP010: ['   2000.00'], ZYW2PAY20: ['O/T HOURS'], ZYW2MTP020: ['  100.00'], ZYW2PAY30: ['O/T PREM'], ZYW2MTP030: ['  50.00'],
    ZYW2DED10: ['TAX'], ZYW2MTD010: ['  250.00'], ZYW2DED20: ['NI CAT A'], ZYW2MTD020: ['  170.00'], ZYW2DED30: [''], ZYW2MTD030: [''],
    ZYW2PAYTOT0: ['   2150.00'], ZYW2DEDTOT0: ['  420.00'], ZYW2PAYNET0: ['   1730.00'], ZYW2PAYGRO0: ['  9000.00'], ZYW2NIPAID0: [' 700.00'],
    ZYW2TAXCOD0: ['   747L'], ZYW2ENDPER0: ['2011-11-30'] };
  const r = C.parsePayslipForm(fields);
  assert.strictEqual(r.addsUp, true);
  assert.deepStrictEqual([r.fields.gross, r.fields.tax, r.fields.ni, r.fields.net, r.fields.basic, r.fields.overtime], [2150, 250, 170, 1730, 2000, 150]);
  assert.strictEqual(r.fields.taxCode, '747L'); assert.strictEqual(r.fields.payDate, '2011-11-30');
  assert.strictEqual(C.parsePayslipForm({ Name: ['x'] }), null);
});

test('weekly agency payslip: "NI1" label, amount and label in one piece, tax status heading', () => {
  const at = (x, y, s, w) => ({ page: 1, x, y, w: w || s.length * 3.3, s }); // roughly the widths pdf.js reports for this layout
  const items = [
    at(324, 466, 'Pay date'), at(381, 466, 'Period'), at(418, 466, 'Tax status'),
    at(312, 445, '06/12/2013'), at(386, 445, '35'), at(419, 445, '0T W1'),
    at(37, 399, 'Description'), at(271, 399, 'Amount'), at(300, 399, 'Description'), at(497, 399, 'Amount'),
    at(37, 381, 'Basic Hours 1'), at(200, 381, '40x8.00'), at(264, 381, '320.00 Tax', 53), at(497, 381, '64.00'),
    at(300, 370, 'NI1 employee per'), at(497, 370, '20.52'),
    at(526, 383, 'Gross pay for tax'), at(548, 363, '320.00'), at(538, 344, 'Total pay'), at(548, 323, '320.00'),
    at(527, 304, 'Total deductions'), at(553, 283, '84.52'), at(538, 225, 'NET PAY'), at(548, 204, '235.48'),
  ];
  const { fields: f } = C.parsePayslipItems(items);
  assert.deepStrictEqual([f.gross, f.tax, f.ni, f.net, f.other, f.basic, f.taxCode, f.freq], [320, 64, 20.52, 235.48, 0, 320, '0T W1', 'weekly']);
});

test('earnings history scales weekly payslips to monthly figures', () => {
  const slip = (payDate, basic, freq) => ({ payDate, gross: basic, tax: 0, ni: 0, pension: 0, studentLoan: 0, other: 0, net: basic, basic, ...(freq ? { freq } : {}) });
  const D = { payslips: [slip('2013-05-31', 1300), slip('2013-06-30', 1300), ...Array.from({ length: 4 }, (_, i) => slip(`2013-11-${String(8 + i * 7).padStart(2, '0')}`, 300, 'weekly'))] };
  const H = C.earningsHistory(D), y = H.years[0];
  assert.strictEqual(y.months_covered, round(2 + 4 * 12 / 52));
  assert.strictEqual(y.avg_gross_month, round((2600 + 1200) / (2 + 48 / 52)));
  assert.strictEqual(H.basic_now.monthly, 1300); // £300 a week is £1,300 a month: no rise or cut
  assert.deepStrictEqual(H.rises, []);
  function round(v) { return Math.round(v * 100) / 100; }
});

test('weekly payslip with a tax refund, early in the tax year', () => {
  const at = (x, y, s, w) => ({ page: 1, x, y, w: w || s.length * 3.3, s });
  const items = [
    at(324, 466, 'Pay date'), at(381, 466, 'Period'), at(418, 466, 'Tax status'),
    at(312, 445, '18/04/2014'), at(386, 445, '2'), at(419, 445, '1000L'),
    at(37, 399, 'Description'), at(271, 399, 'Amount'), at(300, 399, 'Description'), at(497, 399, 'Amount'),
    at(37, 381, 'Basic Hours 1'), at(200, 381, '40.00x8.00'), at(264, 381, '320.00'), at(300, 381, 'NI1 employee per'), at(497, 381, '20.52'),
    at(300, 370, 'Tax'), at(497, 370, '-50.00'),
    at(526, 383, 'Gross pay for tax'), at(548, 363, '320.00'), at(538, 344, 'Total pay'), at(548, 323, '320.00'),
    at(527, 304, 'Total deductions'), at(553, 283, '-29.48'), at(538, 225, 'NET PAY'), at(548, 204, '349.48'),
  ];
  const { fields: f, addsUp } = C.parsePayslipItems(items);
  assert.strictEqual(addsUp, true);
  assert.deepStrictEqual([f.gross, f.tax, f.ni, f.net, f.freq], [320, -50, 20.52, 349.48, 'weekly']);
});
