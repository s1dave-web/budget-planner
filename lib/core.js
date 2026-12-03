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
  for (const f of ['basic', 'overtime', 'bonus']) o[f] = o[f] == null || o[f] === '' ? null : round2(+o[f]);
  const expected = round2(o.gross - o.tax - o.ni - (o.pensionSacrifice ? 0 : o.pension) - o.studentLoan - o.other);
  o.difference = round2(o.net - expected); // 0 = the payslip adds up
  return o;
}
// --- payslip text reading (used in the browser with pdf.js, and by tests) ---
// Group positioned text items {page,x,y,s} into lines, top to bottom, left to right.
function linesFromItems(items) {
  const sorted = [...items].sort((a, b) => (a.page || 1) - (b.page || 1) || b.y - a.y || a.x - b.x);
  const rows = [];
  for (const it of sorted) {
    const r = rows[rows.length - 1];
    if (r && r.page === (it.page || 1) && Math.abs(r.y - it.y) <= 4) r.parts.push(it);
    else rows.push({ page: it.page || 1, y: it.y, parts: [it] });
  }
  return rows.map(r => r.parts.sort((a, b) => a.x - b.x).map(p => p.s).join('  '));
}
// money like 1,234.56 / £1234.56 / (12.34) / -194.60 — but not the 5.00 inside 5.0000
const AMT = /\(?-?£?\s?\d{1,3}(?:,\d{3})+\.\d{2}(?!\d)\)?|\(?-?£?\s?\d+\.\d{2}(?!\d)\)?/g;
const amountsIn = (t) => (t.match(AMT) || []).map(x => parseFloat(x.replace(/[^\d.]/g, '')));
const onlyAmounts = (t) => /^[\s£\d,.\-()]+$/.test(t) && amountsIn(t).length > 0;
const PAYSLIP_LABELS = {
  gross: [/total\s+gross(\s+pay)?|gross\s+(pay|earnings|salary)|total\s+(payments|earnings|pay)\b|\bgross\b|^payments\b/i, /taxable|for\s+tax|\bni\b|this\s+period|benefits/i],
  tax: [/paye(\s+income)?\s+tax|income\s+tax|\bpaye\b|\btax\b/i, /tax\s*(code|period|year|week|month|ref|office|district|basis)|taxable|before\s+tax/i],
  ni: [/national\s+insurance(\s+contributions?)?|\bee\s*ni\b|\bnic\b|\bn\.?i\.?\b/i, /\bn\.?i\.?\s*(no\b|number|cat|category|letter|table|code)|employer|\ber\s*ni|n\.?i'?\s*-?able|nicable|earnings\s+for/i],
  pension: [/(employee\s+|ee\s+)?pension(\s+(contribution|deduction|ee))?|\bavc\b|sal(ary)?\s*sac(rifice)?/i, /employer|\ber\s|\ber\b|er's|company\s+pension|scheme\s*(name|ref)|pensionable/i],
  studentLoan: [/student\s+loan|post\s*grad(uate)?\s+loan|\bpgl\b/i, /plan\s*(type|\d)\s*$/i],
  basic: [/(?:^|\s)(basic\s+(salary|pay)|salary|basic)\b(?!\s*\()/i, /back\s*pay|arrears|sac(rifice)?\b|annual|per\s+annum|ytd|to\s+date|exchange|sal\s*sac/i],
  overtime: [/overtime(\s+(cash|pay|payment))?/i, /hours|rate\s+only/i],
  bonus: [/\bbonus\b/i, null],
  net: [/net\s+pay(ment)?|take\s*-?\s*home|amount\s+(paid|payable)|net\s+amount|net\s+salary|\bnet\b/i, /\bnet\s+of\b/i],
};
function parsePayslip(lines, sacrificeDefault = false) {
  const YTD = /year\s*to\s*date|\bytd\b|to\s+date|cumulative|\btd\b/i;
  const pick = ([re, skip]) => {
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i], m = l.match(re);
      if (!m || (skip && skip.test(l))) continue;
      const around = l.slice(Math.max(0, m.index - 12), m.index + m[0].length + 14);
      if (YTD.test(around)) continue;
      const a = amountsIn(l.slice(m.index + m[0].length));
      if (a.length) return a[0];
      // value printed on its own just below the label (e.g. "NET" / "3,382.36" / "PAY")
      for (const nx of lines.slice(i + 1, i + 3)) if (onlyAmounts(nx)) return amountsIn(nx)[0];
    }
    return null;
  };
  const f = Object.fromEntries(Object.entries(PAYSLIP_LABELS).map(([k, v]) => [k, pick(v)]));
  const all = lines.join('\n');
  const tc = all.match(/tax\s*code[:\s]*([A-Z]{0,2}\d{1,5}[A-Z]{1,2}|[SC]?BR|[SC]?D[0-2]|NT|0T|K\d{1,5})\b/i) || all.match(/\b(\d{3,5}[LMNT]|[SC]\d{3,5}L|K\d{2,5})\b/);
  const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const toIso = (s) => {
    let m = s.match(/([0-3]?\d)[\/.\-]([01]?\d)[\/.\-](\d{4}|\d{2})\b/);
    if (m) { const y = m[3].length === 2 ? 2000 + +m[3] : +m[3]; return `${y}-${pad(+m[2])}-${pad(+m[1])}`; }
    m = s.match(/([0-3]?\d)(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})\s+(\d{4})/);
    if (m && MON[m[2].slice(0, 3).toLowerCase()]) return `${m[3]}-${pad(MON[m[2].slice(0, 3).toLowerCase()])}-${pad(+m[1])}`;
    return null;
  };
  const dl = all.match(/(pay|payment|process(ing)?|paid)\s*(date|on)[:\s]*([^\n]{0,24})/i);
  const anyDate = all.match(/[0-3]?\d[\/.\-][01]?\d[\/.\-](?:\d{4}|\d{2})\b|[0-3]?\d(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{4}/i);
  const payDate = (dl && toIso(dl[4])) || (anyDate && toIso(anyDate[0])) || null;
  const core = ['gross', 'tax', 'ni', 'pension', 'studentLoan', 'net'];
  const found = core.filter(k => f[k] != null).length + (payDate ? 1 : 0) + (tc ? 1 : 0);
  const out = { payDate, taxCode: tc ? tc[1].toUpperCase() : '', ...Object.fromEntries(core.map(k => [k, f[k] ?? 0])), other: 0,
    basic: f.basic ?? null, overtime: f.overtime ?? null, bonus: f.bonus ?? null };
  // does it add up with the pension taken off gross (net pay arrangement) or before gross (salary sacrifice)?
  const rest = out.gross - out.tax - out.ni - out.studentLoan - out.net;
  out.pensionSacrifice = out.pension > 0 && Math.abs(rest) < 0.02 ? true : (out.pension > 0 && Math.abs(rest - out.pension) < 0.02 ? false : sacrificeDefault);
  const left = round2(rest - (out.pensionSacrifice ? 0 : out.pension));
  if (left > 0.009 && f.net != null && f.gross != null) out.other = left; // unlabelled deductions
  return { fields: out, found };
}

// --- CSV of past pay (date, gross, tax, ni, pension, net, optional basic/overtime/bonus/student_loan/other/tax_code)
function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; continue; }
    if (ch === '"') q = true; else if (ch === ',' || ch === ';' || ch === '\t') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim()));
}
const CSV_COLS = {
  payDate: /^(pay\s*)?date|paid|pay\s*day|period\s*end/i, gross: /gross|total\s*pay|payments/i, tax: /^(income\s*)?tax$|paye|income\s*tax/i,
  ni: /^ni$|national|n\.i/i, pension: /pension/i, net: /net|take\s*home/i, basic: /basic|salary/i, overtime: /overtime/i, bonus: /bonus/i,
  studentLoan: /student|loan/i, other: /other/i, taxCode: /tax\s*code|code/i, note: /note|comment/i,
};
function payslipsFromCsv(text) {
  const rows = parseCsv(text); if (rows.length < 2) throw new Error('The CSV needs a header row and at least one row of data');
  const head = rows[0].map(h => h.trim()), map = {};
  for (const [k, re] of Object.entries(CSV_COLS)) { const i = head.findIndex((h, j) => re.test(h) && !Object.values(map).includes(j)); if (i >= 0) map[k] = i; }
  for (const need of ['payDate', 'net']) if (map[need] == null) throw new Error(`Couldn't find a "${need === 'payDate' ? 'date' : 'net'}" column. Headers seen: ${head.join(', ')}`);
  const toIso = (s) => {
    s = String(s).trim(); let m;
    if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return `${m[1]}-${pad(+m[2])}-${pad(+m[3])}`;
    if ((m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})$/))) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${pad(+m[2])}-${pad(+m[1])}`;
    const d = new Date(s); return isNaN(d) ? null : iso(d);
  };
  const num = (s) => { const v = parseFloat(String(s ?? '').replace(/[£,\s]/g, '').replace(/^\((.*)\)$/, '-$1')); return isNaN(v) ? 0 : Math.abs(v); };
  return rows.slice(1).map((r, i) => {
    const g = (k) => map[k] == null ? undefined : r[map[k]];
    return { row: i + 2, payDate: toIso(g('payDate') || ''), gross: num(g('gross')), tax: num(g('tax')), ni: num(g('ni')), pension: num(g('pension')), net: num(g('net')),
      studentLoan: num(g('studentLoan')), other: num(g('other')), basic: g('basic') != null ? num(g('basic')) : null, overtime: g('overtime') != null ? num(g('overtime')) : null,
      bonus: g('bonus') != null ? num(g('bonus')) : null, taxCode: (g('taxCode') || '').trim().toUpperCase(), note: (g('note') || '').trim() };
  });
}
// Does the payslip add up better with the pension taken before gross (salary sacrifice) or after?
function guessSacrifice(s, fallback) {
  const rest = s.gross - s.tax - s.ni - (s.studentLoan || 0) - (s.other || 0) - s.net;
  if (s.pension > 0 && Math.abs(rest) < 0.02) return true;
  if (s.pension > 0 && Math.abs(rest - s.pension) < 0.02) return false;
  return fallback;
}

// --- earnings over time
function earningsHistory(D) {
  const slips = [...(D.payslips || [])].sort((a, b) => a.payDate.localeCompare(b.payDate));
  if (!slips.length) return null;
  const byYear = {};
  for (const s of slips) (byYear[taxYearOf(s.payDate)] ||= []).push(s);
  const years = Object.keys(byYear).map(Number).sort().map((y, i, arr) => {
    const ss = byYear[y], t = Object.fromEntries(SLIP_FIELDS.map(f => [f, round2(sum(ss.map(s => s[f])))]));
    const ot = round2(sum(ss.map(s => s.overtime || 0))), bonus = round2(sum(ss.map(s => s.bonus || 0)));
    const complete = ss.length >= 12;
    return { tax_year: taxYearLabel(y), start: y, payslips: ss.length, complete, ...t, overtime: ot, bonus,
      deductions_rate: t.gross ? round2((t.tax + t.ni) / t.gross * 100) : 0, avg_net_month: round2(t.net / ss.length), avg_gross_month: round2(t.gross / ss.length) };
  });
  years.forEach((y, i) => { const p = years[i - 1]; y.gross_change_pct = p && p.complete && y.complete && p.gross ? round2((y.gross / p.gross - 1) * 100) : null; });
  // pay rises from the basic salary line (monthly payroll assumed for the yearly figure)
  const withBasic = slips.filter(s => s.basic > 0), rises = [];
  for (let i = 1; i < withBasic.length; i++) {
    const a = withBasic[i - 1], b = withBasic[i];
    if (Math.abs(b.basic - a.basic) / a.basic > 0.005) rises.push({ date: b.payDate, from: a.basic, to: b.basic, change: round2(b.basic - a.basic), pct: round2((b.basic / a.basic - 1) * 100), yearly_from: round2(a.basic * 12), yearly_to: round2(b.basic * 12) });
  }
  const first = slips[0], last = slips[slips.length - 1];
  const firstBasic = withBasic[0], lastBasic = withBasic[withBasic.length - 1];
  const yrsSpan = firstBasic && lastBasic ? (parse(lastBasic.payDate) - parse(firstBasic.payDate)) / (365.25 * 864e5) : 0;
  return {
    from: first.payDate, to: last.payDate, payslips: slips.length,
    totals: Object.fromEntries(SLIP_FIELDS.map(f => [f, round2(sum(slips.map(s => s[f])))])),
    basic_now: lastBasic ? { monthly: lastBasic.basic, yearly: round2(lastBasic.basic * 12), since: rises.length ? rises[rises.length - 1].date : firstBasic.payDate } : null,
    basic_start: firstBasic ? { monthly: firstBasic.basic, yearly: round2(firstBasic.basic * 12), date: firstBasic.payDate } : null,
    basic_growth_pct: firstBasic && lastBasic ? round2((lastBasic.basic / firstBasic.basic - 1) * 100) : null,
    basic_growth_per_year_pct: yrsSpan >= 1 ? round2((Math.pow(lastBasic.basic / firstBasic.basic, 1 / yrsSpan) - 1) * 100) : null,
    rises, years,
    months: slips.map(s => ({ date: s.payDate, gross: s.gross, net: s.net, basic: s.basic, tax: s.tax, ni: s.ni, pension: s.pension, overtime: s.overtime })),
  };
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
  taxYearOf, taxYearLabel, SLIP_FIELDS, linesFromItems, parsePayslip, parseCsv, payslipsFromCsv, guessSacrifice, earningsHistory, normaliseSlip, applyPayslip, unlinkPayslip, payslipYear,
};
});
