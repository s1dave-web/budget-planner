// Budget logic shared by the server (MCP tools) and the browser (served at /core.js as window.Core).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Core = factory();
})(typeof self !== 'undefined' ? self : this, function () {
'use strict';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d || 1); };
const today = () => iso(new Date());
const daysIn = (y, m) => new Date(y, m, 0).getDate();
const keyParts = (k) => k.split('-').map(Number);
const nextKey = (k) => { const [y, m] = keyParts(k); return m === 12 ? `${y + 1}-01` : `${y}-${pad(m + 1)}`; };
const prevKey = (k) => { const [y, m] = keyParts(k); return m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`; };
const keyLabel = (k) => { const [y, m] = keyParts(k); return `${MONTHS[m - 1]} ${y}`; };
const sum = (a) => a.reduce((s, x) => s + (+x || 0), 0);
const round2 = (n) => Math.round((+n || 0) * 100) / 100;
const uid = () => Math.random().toString(36).slice(2, 12);
const isKey = (k) => typeof k === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(k);
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(parse(s));

function defaultPayday(D, k) {
  const [y, m] = keyParts(k);
  const d = new Date(y, m - 1, Math.min(+D.settings.payday || 23, daysIn(y, m)));
  if (d.getDay() === 6) d.setDate(d.getDate() - 1);
  if (d.getDay() === 0) d.setDate(d.getDate() - 2);
  return iso(d);
}
const periodStart = (D, k) => D.periods[k]?.payday || defaultPayday(D, k);
const periodEnd = (D, k) => { const d = parse(periodStart(D, nextKey(k))); d.setDate(d.getDate() - 1); return iso(d); };
const keys = (D) => Object.keys(D.periods).sort();
const yearKeys = (D, y) => keys(D).filter(k => k.startsWith(y + '-'));
function currentKey(D) {
  const t = today(), ks = keys(D);
  let cur = ks[0];
  for (const k of ks) if (periodStart(D, k) <= t) cur = k;
  return cur;
}
function defaultYear(D) {
  const ck = currentKey(D); let y = +ck.slice(0, 4);
  if (yearKeys(D, y).length < 2 && yearKeys(D, y + 1).length) y++;
  return y;
}
// which pay period a calendar date belongs to
function keyForDate(D, date) {
  let k = date.slice(0, 7);
  if (date < periodStart(D, k)) k = prevKey(k);
  return k;
}

function payee(D, code) { return D.payees[code] || { name: code || 'Unknown', category: 'Other', logo: '' }; }
function findPayee(D, q) {
  if (!q) return null;
  const s = String(q).trim().toLowerCase();
  const e = Object.entries(D.payees);
  const hit = e.find(([c]) => c.toLowerCase() === s) || e.find(([, p]) => (p.name || '').toLowerCase() === s);
  if (hit) return hit[0];
  const partial = e.filter(([c, p]) => (p.name || '').toLowerCase().includes(s) || c.toLowerCase().includes(s));
  if (partial.length === 1) return partial[0][0];
  if (partial.length > 1) throw new Error(`"${q}" matches several payees: ${partial.map(([c, p]) => `${p.name} (${c})`).join(', ')}. Use the exact code.`);
  return null;
}
function codeFromName(D, name) {
  let base = String(name).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'PAYEE', code = base, i = 2;
  while (D.payees[code]) code = base + i++;
  return code;
}

function periodTotals(D, k) {
  const its = D.periods[k]?.items || [];
  const inc = sum(its.filter(i => i.kind === 'in').map(i => i.amount));
  const out = sum(its.filter(i => i.kind === 'out').map(i => i.amount));
  const paidOut = sum(its.filter(i => i.kind === 'out' && i.paid).map(i => i.amount));
  return { money_in: round2(inc), money_out: round2(out), left_over: round2(inc - out), paid_so_far: round2(paidOut), still_to_pay: round2(out - paidOut) };
}

function recurringFor(D, k, only) {
  const start = periodStart(D, k), end = periodEnd(D, k), out = [];
  const [, pm] = keyParts(k);
  for (const r of only ? [only] : D.recurring) {
    const push = (date) => out.push({ id: uid(), date, payee: r.payee, amount: +r.amount, kind: r.kind || 'out', paid: false, note: '' });
    if (r.day === 'payday') { if (r.freq === 'monthly' || (r.months || []).includes(pm)) push(start); continue; }
    for (const kk of [k, nextKey(k)]) {
      const [y, m] = keyParts(kk);
      if (r.freq !== 'monthly' && !(r.months || []).includes(m)) continue;
      const day = r.day === 'last' ? daysIn(y, m) : Math.min(+r.day || 1, daysIn(y, m));
      const date = `${y}-${pad(m)}-${pad(day)}`;
      if (date >= start && date <= end) push(date);
    }
  }
  return out;
}
function fillFromRecurring(D, k) {
  const p = D.periods[k];
  const have = new Set(p.items.map(i => i.payee + '|' + i.kind));
  const add = recurringFor(D, k).filter(i => !have.has(i.payee + '|' + i.kind));
  p.items.push(...add);
  return add;
}

function simulateDebt(D, d, { paidOnly = false } = {}) {
  let bal = +d.balance || 0, key = d.asOf || keys(D)[0], interest = 0, payoff = null, n = 0;
  const r = (+d.apr || 0) / 1200, t = today(), pts = [];
  for (let i = 0; i < 720 && bal > 0.005; i++) {
    const p = D.periods[key];
    if (paidOnly && periodStart(D, key) > t) break;
    const pay = d.payee && p
      ? sum(p.items.filter(it => it.payee === d.payee && it.kind === 'out' && (!paidOnly || it.paid)).map(it => it.amount))
      : +d.payment || 0;
    const int = bal * r; interest += int;
    bal = Math.max(0, bal + int - pay); n++;
    pts.push({ key, bal });
    if (bal <= 0.005) payoff = key;
    key = nextKey(key);
  }
  return { pts, bal, interest, payoff, months: payoff ? n : null };
}
function debtInfo(D, d, year) {
  const full = simulateDebt(D, d), now = simulateDebt(D, d, { paidOnly: true });
  const endPt = [...full.pts].reverse().find(p => p.key <= `${year}-12`);
  return {
    id: d.id, name: d.name, starting_balance: d.balance, balance_at_start_of: d.asOf, apr: d.apr, monthly_payment: d.payment,
    linked_payee: d.payee || null, balance_now: round2(now.bal), [`balance_end_of_${year}`]: round2(endPt ? endPt.bal : d.balance),
    projected_payoff: full.payoff ? keyLabel(full.payoff) : 'never at current payments', months_to_go: full.months,
    interest_still_to_pay: round2(full.interest), your_noted_months: d.months || null,
  };
}

function calcPay(p) {
  const R = p.rates, s = +p.salary || 0, ben = +p.benefits || 0, pen = s * (+p.pensionPct || 0) / 100;
  let taxPay = s, niPay = s, penFromPay = pen, ext = 0;
  if (p.pensionType === 'sacrifice') { taxPay = s - pen; niPay = s - pen; }
  else if (p.pensionType === 'netpay') { taxPay = s - pen; }
  else { penFromPay = pen * 0.8; ext = pen; }
  const income = taxPay + ben;
  let allow = +p.allowance || 0;
  if (income - ext > R.taperFrom) allow = Math.max(0, allow - (income - ext - R.taperFrom) / 2);
  const taxable = Math.max(0, income - allow), b1 = R.basicLimit + ext, b2 = R.higherLimit + ext;
  const tax = Math.min(taxable, b1) * R.basic / 100 + Math.max(0, Math.min(taxable, b2) - b1) * R.higher / 100 + Math.max(0, taxable - b2) * R.additional / 100;
  const ni = Math.max(0, Math.min(niPay, R.niUEL) - R.niPT) * R.niMain / 100 + Math.max(0, niPay - R.niUEL) * R.niUpper / 100;
  const other = +p.otherDeductions || 0;
  const take = s - penFromPay - tax - ni - other;
  const y = (v) => ({ year: round2(v), month: round2(v / 12) });
  return { salary: y(s), pension_from_pay: y(penFromPay), income_tax: y(tax), national_insurance: y(ni), other_deductions: y(other), take_home: y(take), pension_contribution_gross: round2(pen), taxable_income: round2(taxable), approx_tax_code: Math.floor(allow / 10) + 'L' };
}

// ---------- payslips ----------
// UK tax year containing a date: 6 April to 5 April. Returns the starting year (2027 = 2027/28).
const taxYearOf = (date) => { const y = +date.slice(0, 4); return date >= `${y}-04-06` ? y : y - 1; };
const taxYearLabel = (y) => `${y}/${String((y + 1) % 100).padStart(2, '0')}`;
const SLIP_FIELDS = ['gross', 'tax', 'ni', 'pension', 'studentLoan', 'other', 'net'];
function normaliseSlip(s) {
  const o = { ...s };
  for (const f of SLIP_FIELDS) o[f] = round2(+o[f] || 0);
  const expected = round2(o.gross - o.tax - o.ni - (o.pensionSacrifice ? 0 : o.pension) - o.studentLoan - o.other);
  o.difference = round2(o.net - expected); // 0 = the payslip adds up
  return o;
}
// Link a payslip to the salary payment in its pay period, marking it verified.
function applyPayslip(D, slip) {
  const k = keyForDate(D, slip.payDate);
  slip.month = k;
  const p = D.periods[k];
  if (!p) return { month: k, linked: false };
  for (const i of p.items) if (i.payslip === slip.id && i.payee !== 'SALARY') delete i.payslip;
  let it = p.items.find(i => i.payslip === slip.id) || p.items.find(i => i.payee === 'SALARY' && i.kind === 'in' && !i.payslip);
  const before = it ? it.amount : null;
  if (!it) { it = { id: uid(), date: slip.payDate, payee: 'SALARY', amount: 0, kind: 'in', paid: true, note: '' }; p.items.push(it); }
  Object.assign(it, { amount: round2(slip.net), date: slip.payDate, verified: true, payslip: slip.id, paid: true });
  return { month: k, linked: true, item: it.id, estimated_was: before, verified_now: it.amount };
}
function unlinkPayslip(D, id) {
  for (const k of keys(D)) for (const i of D.periods[k].items) if (i.payslip === id) { delete i.payslip; i.verified = false; }
}
function payslipYear(D, ty) {
  const slips = (D.payslips || []).filter(s => taxYearOf(s.payDate) === ty).sort((a, b) => a.payDate.localeCompare(b.payDate));
  const tot = Object.fromEntries(SLIP_FIELDS.map(f => [f, round2(sum(slips.map(s => s[f])))]));
  const est = calcPay(D.pay), n = slips.length;
  const vs = n ? {
    payslips: n,
    tax_paid_vs_estimate: round2(tot.tax - est.income_tax.month * n),
    ni_paid_vs_estimate: round2(tot.ni - est.national_insurance.month * n),
    net_vs_estimate: round2(tot.net - est.take_home.month * n),
  } : null;
  return { tax_year: taxYearLabel(ty), slips, totals: tot, vs_estimate: vs };
}

return {
  MONTHS, pad, iso, parse, today, daysIn, keyParts, nextKey, prevKey, keyLabel, sum, round2, uid, isKey, isDate,
  defaultPayday, periodStart, periodEnd, keys, yearKeys, currentKey, defaultYear, keyForDate,
  payee, findPayee, codeFromName, periodTotals, recurringFor, fillFromRecurring, simulateDebt, debtInfo, calcPay,
  taxYearOf, taxYearLabel, SLIP_FIELDS, normaliseSlip, applyPayslip, unlinkPayslip, payslipYear,
};
});
