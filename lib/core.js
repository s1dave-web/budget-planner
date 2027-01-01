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

// ---------- working days: weekends + England & Wales bank holidays ----------
function easterSunday(y) { // anonymous Gregorian algorithm
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  return new Date(y, Math.floor((h + l - 7 * m + 114) / 31) - 1, ((h + l - 7 * m + 114) % 31) + 1);
}
const holidayCache = new Map();
let extraHolidays = new Set(), removedHolidays = new Set();
// One-off changes come from GOV.UK (e.g. a royal event, or a moved early-May holiday): call setHolidays with its list.
function setHolidays(list) {
  const fromGov = new Set((list || []).filter(isDate));
  extraHolidays = fromGov; removedHolidays = new Set(); holidayCache.clear();
  // years GOV.UK covers are authoritative: drop calculated dates it doesn't list (e.g. 8 May 2020 replaced 4 May)
  const years = new Set([...fromGov].map(d => +d.slice(0, 4)));
  for (const y of years) for (const d of calcHolidays(y)) if (!fromGov.has(d)) removedHolidays.add(d);
  holidayCache.clear();
}
function calcHolidays(y) {
  const out = [], add = (d) => out.push(iso(d)), dow = (d) => d.getDay();
  let d = new Date(y, 0, 1); while (dow(d) === 0 || dow(d) === 6) d.setDate(d.getDate() + 1); add(d); // New Year (or the Monday after)
  const e = easterSunday(y); add(new Date(y, e.getMonth(), e.getDate() - 2)); add(new Date(y, e.getMonth(), e.getDate() + 1)); // Good Friday, Easter Monday
  d = new Date(y, 4, 1); while (dow(d) !== 1) d.setDate(d.getDate() + 1); add(d); // early May
  d = new Date(y, 4, 31); while (dow(d) !== 1) d.setDate(d.getDate() - 1); add(d); // spring
  d = new Date(y, 7, 31); while (dow(d) !== 1) d.setDate(d.getDate() - 1); add(d); // summer
  const xd = dow(new Date(y, 11, 25)); // Christmas & Boxing Day with substitutes
  const xs = xd === 6 ? [27, 28] : xd === 0 ? [26, 27] : xd === 5 ? [25, 28] : [25, 26];
  for (const day of xs) add(new Date(y, 11, day));
  return out;
}
function bankHolidays(y) {
  if (!holidayCache.has(y)) holidayCache.set(y, new Set([...calcHolidays(y).filter(d => !removedHolidays.has(d)), ...[...extraHolidays].filter(d => d.startsWith(y + '-'))]));
  return holidayCache.get(y);
}
const isWorkingDay = (s) => { const d = parse(s).getDay(); return d !== 0 && d !== 6 && !bankHolidays(+s.slice(0, 4)).has(s); };
// Payday: the usual day (or the December day, if set); on a weekend or bank holiday, the working day before.
function defaultPayday(D, k) {
  const [y, m] = keyParts(k), S = D.settings || {};
  const want = m === 12 && +S.decemberPayday ? +S.decemberPayday : +S.payday || 23;
  const d = new Date(y, m - 1, Math.min(want, daysIn(y, m)));
  for (let i = 0; i < 10 && !isWorkingDay(iso(d)); i++) d.setDate(d.getDate() - 1);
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

// A recurring bill's price on a date: its base amount, or the latest dated price change on or before it
function recurringAmount(r, date = today()) {
  let a = +r.amount;
  for (const s of [...(r.prices || [])].sort((x, y) => x.from.localeCompare(y.from))) if (s.from <= date) a = +s.amount;
  return a;
}
// Weekends and UK bank holidays: bills go out on the next working day, money in arrives the working day before,
// unless a recurring bill says otherwise (workday: 'next' | 'prev' | 'none' — the mortgage, say, is always the 23rd).
const WORKDAY_RULES = { next: 'Next working day', prev: 'Working day before', none: 'Same day, even at weekends' };
const workdayRule = (r) => WORKDAY_RULES[r.workday] ? r.workday : (r.kind === 'in' ? 'prev' : 'next');
function shiftWorking(date, rule) {
  if (rule === 'none' || isWorkingDay(date)) return date;
  let d = date;
  for (let i = 0; i < 10 && !isWorkingDay(d); i++) d = addDays(d, rule === 'prev' ? -1 : 1);
  return d;
}
// The dates a recurring bill falls on in a calendar month ("YYYY-MM"): as written, and after the working-day rule
function recurringDue(r, kk) {
  const [y, m] = keyParts(kk);
  if (r.freq === 'weekly' || r.day === 'payday' || (r.freq !== 'monthly' && !(r.months || []).includes(m))) return null;
  const day = r.day === 'last' ? daysIn(y, m) : Math.min(+r.day || 1, daysIn(y, m));
  const nominal = `${y}-${pad(m)}-${pad(day)}`;
  return { nominal, date: shiftWorking(nominal, workdayRule(r)) };
}
function recurringFor(D, k, only) {
  const start = periodStart(D, k), end = periodEnd(D, k), out = [];
  const [, pm] = keyParts(k);
  for (const r of only ? [only] : D.recurring) {
    const push = (date) => out.push({ id: uid(), date, payee: r.payee, amount: recurringAmount(r, date), kind: r.kind || 'out', paid: false, note: '' });
    // weekly: every <weekday> (0 = Sunday … 6 = Saturday) in the pay period
    if (r.freq === 'weekly') { const wd = +(r.weekday ?? 4); for (let d = start; d <= end; d = addDays(d, 1)) if (parse(d).getDay() === wd) push(d); continue; }
    if (r.day === 'payday') { if (r.freq === 'monthly' || (r.months || []).includes(pm)) push(start); continue; }
    for (const kk of [prevKey(k), k, nextKey(k)]) {
      const due = recurringDue(r, kk);
      if (due && due.date >= start && due.date <= end) push(due.date);
    }
  }
  return out;
}
// Re-date unpaid payments made from recurring bills (from a pay period on) to follow the working-day rules, moving them
// to the right pay period if the new date crosses payday. Payments you've re-dated by hand are left alone: only ones
// on a date the bill could produce (as written, or under any of the rules) are touched.
const perYearCount = (r) => r.freq === 'weekly' ? 52 : r.freq === 'monthly' ? 12 : (r.months || []).length;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
// After a recurring bill goes from monthly to quarterly/yearly (or changes months), drop its unpaid payments that no
// longer fall on any due date. Paid ones and ones with a note are kept.
function pruneRecurring(D, r, fromKey = currentKey(D)) {
  if (r.freq !== 'weekly' && (r.day === 'payday' || r.freq === 'monthly')) return [];
  const gone = [];
  for (const k of keys(D).filter(x => x >= fromKey)) {
    const p = D.periods[k];
    p.items = p.items.filter(it => {
      if (it.payee !== r.payee || (it.kind || 'out') !== (r.kind || 'out') || it.paid || it.note) return true;
      const m = it.date.slice(0, 7), ok = r.freq === 'weekly' ? parse(it.date).getDay() === +(r.weekday ?? 4) : [prevKey(m), m, nextKey(m)].some(kk => { const d = recurringDue(r, kk); return d && d.date === it.date; });
      if (!ok) gone.push({ month: k, date: it.date, amount: it.amount });
      return ok;
    });
  }
  return gone;
}
// prev: { [payee]: the bill as it was before an edit } — so changing a bill's day moves its payments too
function redateRecurring(D, fromKey = currentKey(D), prev = {}) {
  const moved = [], done = new Set(); // a payment moved into a later pay period isn't looked at again
  for (const k of keys(D).filter(x => x >= fromKey)) {
    for (const it of [...D.periods[k].items]) {
      if (it.paid || done.has(it)) continue;
      const r = D.recurring.find(x => x.payee === it.payee && (x.kind || 'out') === it.kind && x.day !== 'payday'); if (!r) continue;
      // which month's payment is this? Match it against the bill as it was before the edit first (if given), so a
      // payment isn't mistaken for a neighbouring month's whose new date happens to land on the same day
      let target = null;
      const ks3 = [prevKey(it.date.slice(0, 7)), it.date.slice(0, 7), nextKey(it.date.slice(0, 7))];
      const formsOf = (b, kk) => { const d0 = recurringDue({ ...b, freq: r.freq, months: r.months }, kk); return d0 ? new Set([d0.nominal, ...Object.keys(WORKDAY_RULES).map(w => shiftWorking(d0.nominal, w))]) : new Set(); };
      for (const b of [prev[it.payee], r].filter(Boolean)) {
        for (const kk of ks3) { const due = recurringDue(r, kk); if (due && formsOf(b, kk).has(it.date)) { target = due.date; break; } }
        if (target) break;
      }
      if (!target) continue;
      // keep it in its own pay period when the bill still falls due there: matching by calendar month alone shifts
      // every payment a period along when the bill moves across the payday (e.g. day 1 → last, paid on the last working day)
      const inPeriod = [...new Set(ks3.map(kk => recurringDue(r, kk)?.date).filter(d => d && keyForDate(D, d) === k))];
      if (inPeriod.length === 1) target = inPeriod[0];
      else if (inPeriod.length > 1 && !inPeriod.includes(target)) target = inPeriod[0];
      if (target === it.date) continue;
      const was = it.date; it.date = target;
      const nk = keyForDate(D, target);
      if (nk !== k && D.periods[nk] && nk >= fromKey) { D.periods[k].items = D.periods[k].items.filter(x => x !== it); D.periods[nk].items.push(it); }
      else if (nk !== k) { it.date = was; continue; }
      done.add(it); moved.push({ payee: it.payee, from: was, to: target, month: nk });
    }
  }
  return moved;
}
function fillFromRecurring(D, k) {
  const p = D.periods[k];
  const have = new Set(p.items.map(i => i.payee + '|' + i.kind));
  const add = recurringFor(D, k).filter(i => !have.has(i.payee + '|' + i.kind));
  p.items.push(...add);
  return add;
}

// ---------- debts: daily interest, rate changes, Bank of England base rate ----------
const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
// Known Bank Rate changes (fallback when the live Bank of England feed can't be reached).
const BASE_RATE_FALLBACK = [
  { from: '2023-08-03', rate: 5.25 }, { from: '2024-08-01', rate: 5 }, { from: '2024-11-07', rate: 4.75 }, { from: '2025-02-06', rate: 4.5 },
  { from: '2025-05-08', rate: 4.25 }, { from: '2025-08-07', rate: 4 }, { from: '2025-12-18', rate: 3.75 }, { from: '2026-11-05', rate: 4 },
];
function mergeBaseRates(...lists) {
  const m = new Map();
  for (const l of lists) for (const s of l || []) if (s && isDate(s.from) && isFinite(+s.rate)) m.set(s.from, +s.rate);
  return [...m].sort((a, b) => a[0].localeCompare(b[0])).map(([from, rate]) => ({ from, rate }));
}
function baseRateOn(base, date) { let r = null; for (const s of base || []) { if (s.from <= date) r = s.rate; else break; } return r; }
const rateSchedule = (d) => [...(d.rates || [])].filter(r => isDate(r.from)).sort((a, b) => a.from.localeCompare(b.from));
// interest rate (APR %) on a date: the latest rate change on/before it, else the debt's own APR
function rateOn(d, date, base, sched = rateSchedule(d)) {
  let e = null; for (const r of sched) { if (r.from <= date) e = r; else break; }
  if (!e) return { apr: +d.apr || 0, entry: null };
  if (e.margin != null && e.margin !== '') {
    let ref = date;
    if (e.nextMonth) { const dt = parse(date); ref = iso(new Date(dt.getFullYear(), dt.getMonth(), 0)); } // lender applies base changes from the 1st of the next month
    const b = baseRateOn(base, ref);
    return { apr: round2((b ?? 0) * 100 + +e.margin * 100) / 100, entry: e, base: b };
  }
  return { apr: +e.apr || 0, entry: e };
}
function paymentOn(d, date, sched = rateSchedule(d)) { let p = +d.payment || 0; for (const r of sched) if (r.from <= date && +r.payment) p = +r.payment; return p; }
function debtStart(D, d) { return isDate(d.balanceDate) ? { date: d.balanceDate, inclusive: false } : { date: periodStart(D, d.asOf || keys(D)[0]), inclusive: true }; }
// Day-by-day simulation: interest accrues daily on the balance and is added at month end (as UK lenders do);
// payments come off on their own dates. Linked debts use the planned payments; after the plan ends (or for
// unlinked debts) the monthly payment is assumed on the usual payment day.
function simulateDebt(D, d, { paidOnly = false, base = BASE_RATE_FALLBACK, extra = null } = {}) {
  const st = debtStart(D, d), t = today(), ks = keys(D), sched = rateSchedule(d);
  const planEnd = ks.length ? periodEnd(D, ks[ks.length - 1]) : st.date;
  const pays = new Map(); let lastDay = null;
  if (d.payee) for (const k of ks) for (const it of D.periods[k].items) {
    if (it.payee !== d.payee || it.kind !== 'out') continue;
    if (st.inclusive ? it.date < st.date : it.date <= st.date) continue;
    lastDay = +it.date.slice(8, 10);
    if (paidOnly && !it.paid) continue;
    pays.set(it.date, (pays.get(it.date) || 0) + +it.amount);
  }
  const payDay = +d.payDay || lastDay || 23, synthAfter = d.payee ? planEnd : st.date;
  let date = st.inclusive ? st.date : addDays(st.date, 1), bal = +d.balance || 0, acc = 0, interest = 0, payoff = null;
  const pts = [{ date: st.date, bal }], limit = addDays(st.date, 365 * 40), after = {};
  let cur = parse(date);
  while (bal > 0.005) {
    date = iso(cur);
    if ((paidOnly && date > t) || date > limit) break;
    const apr = rateOn(d, date, base, sched).apr, i = bal * apr / 100 / 365;
    acc += i; interest += i;
    const dd = cur.getDate(), last = daysIn(cur.getFullYear(), cur.getMonth() + 1);
    let pay = pays.get(date) || 0;
    if (date > synthAfter && dd === Math.min(payDay, last)) pay += paymentOn(d, date, sched);
    if (extra) {
      if (+extra.monthly && date >= (extra.from || t) && dd === Math.min(payDay, last)) pay += +extra.monthly;
      for (const l of extra.lumps || []) if (l.date === date) pay += +l.amount || 0;
    }
    if (dd === last) { bal += acc; acc = 0; }
    if (pay) { bal -= pay; if (bal < 0) { acc = Math.max(0, acc + bal); bal = 0; } }
    if (pays.has(date)) after[date] = round2(Math.max(0, bal + acc));
    if (dd === last || bal <= 0.005) pts.push({ date, bal: bal + acc });
    if (bal <= 0.005) { payoff = date; acc = 0; bal = 0; break; }
    cur.setDate(dd + 1);
  }
  return { pts, bal: bal + acc, accrued: acc, interest, payoff, never: !payoff && !paidOnly, start: st, after };
}
// The debt a payment goes to, and its balance straight after that payment (planned payments in date order)
function debtAfterPayment(D, it, base = BASE_RATE_FALLBACK, proj = null) {
  if (!it || it.kind !== 'out') return null;
  const d = (D.debts || []).find(x => x.payee && x.payee === it.payee); if (!d) return null;
  const P = proj || simulateDebt(D, d, { base });
  if (P.after[it.date] != null) return { debt: d.id, name: d.name, balance_after: P.after[it.date], cleared: P.after[it.date] <= 0.005 };
  if (P.payoff && it.date > P.payoff) return { debt: d.id, name: d.name, balance_after: 0, cleared: true, already_cleared: P.payoff };
  return null;
}
const monthsUntil = (from, to) => { const a = parse(from), b = parse(to); return (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth()) + (b.getDate() >= a.getDate() ? 0 : -1) + 1; };
const dateLabel = (s) => `${+s.slice(8, 10)} ${MONTHS[+s.slice(5, 7) - 1]} ${s.slice(0, 4)}`;
// Everything the app and Claude show about a debt
function debtProjection(D, d, base = BASE_RATE_FALLBACK) {
  const full = simulateDebt(D, d, { base }), now = simulateDebt(D, d, { paidOnly: true, base }), t = today(), sched = rateSchedule(d);
  const endOf = (y) => { if (full.payoff && full.payoff <= `${y}-12-31`) return 0; const pt = [...full.pts].reverse().find(p => p.date <= `${y}-12-31`); return pt ? pt.bal : +d.balance || 0; };
  const rn = rateOn(d, t, base, sched);
  const nextEntry = sched.find(r => r.from > t);
  const next = nextEntry ? { from: nextEntry.from, apr: rateOn(d, nextEntry.from, base, sched).apr, tracker: nextEntry.margin != null && nextEntry.margin !== '' ? +nextEntry.margin : null, payment: +nextEntry.payment || null, note: nextEntry.note || '' } : null;
  let expected = null;
  if (isDate(d.termEnd) && d.termEnd > t && rn.apr > 0) { const n = monthsUntil(t, d.termEnd), r = rn.apr / 1200; expected = round2(now.bal * r / (1 - Math.pow(1 + r, -n))); }
  return { full, now: now.bal, accrued: now.accrued, endOf, rateNow: rn, next, sched, expected, monthsToGo: full.payoff ? Math.max(0, monthsUntil(t, full.payoff)) : null };
}
// 0% deal: the debt is interest-free now and a rate starts later — will it be cleared before then?
function interestFree(P, t = today()) {
  if (!P || P.rateNow.apr > 0 || !P.next || !(P.next.apr > 0)) return null;
  const ends = P.next.from, start = (P.full.pts[0] && P.full.pts[0].date) || t, payoff = P.full.payoff;
  const inTime = !!payoff && payoff < ends;
  const before = [...P.full.pts].reverse().find(p => p.date < ends);
  const owed = inTime ? 0 : round2(before ? before.bal : P.now);
  const months = Math.max(1, monthsUntil(t, ends) - 1); // aim to clear it a month early
  return {
    ends, start, payoff, rate_after: P.next.apr, clears_in_time: inTime,
    spare_days: inTime ? Math.round((parse(ends) - parse(payoff)) / 864e5) : null,
    owed_when_it_ends: owed, monthly_needed: inTime ? null : round2(P.now / months),
  };
}
// How far through a loan: money paid off since it was taken out, and time through its term
// (to term end if known, otherwise to the projected payoff). Needs d.original; d.startDate adds the time part.
function debtProgress(d, P, t = today()) {
  const orig = +d.original || 0; if (!(orig > 0)) return null;
  const paid = Math.max(0, orig - P.now), out = { original: orig, paid: round2(paid), pct: Math.min(100, round2(paid / orig * 100)) };
  const end = isDate(d.termEnd) ? d.termEnd : P.full.payoff;
  if (isDate(d.startDate) && end && end > d.startDate) {
    const span = parse(end) - parse(d.startDate), gone = Math.max(0, Math.min(span, parse(t) - parse(d.startDate)));
    Object.assign(out, { start: d.startDate, end, end_is_term: isDate(d.termEnd), time_pct: round2(gone / span * 100), years_in: round2(gone / 315576e5), years_total: round2(span / 315576e5) });
  }
  return out;
}
function debtInfo(D, d, year, base = BASE_RATE_FALLBACK) {
  const P = debtProjection(D, d, base), F = interestFree(P);
  return {
    id: d.id, name: d.name, balance: d.balance, balance_on: d.balanceDate || `start of ${keyLabel(d.asOf || keys(D)[0])} pay period`,
    linked_payee: d.payee || null, monthly_payment_now: paymentOn(d, today()), term_ends: d.termEnd || null,
    balance_today: round2(P.now), interest_accrued_this_month: round2(P.accrued),
    rate_now: P.rateNow.apr, rate_now_detail: P.rateNow.entry?.margin != null ? `tracker: base ${P.rateNow.base}% + ${P.rateNow.entry.margin}%` : 'fixed',
    next_rate_change: P.next, rate_changes: P.sched,
    [`balance_end_of_${year}`]: round2(P.endOf(year)),
    projected_payoff: P.full.payoff ? dateLabel(P.full.payoff) : 'never at current payments', months_to_go: P.monthsToGo,
    interest_still_to_pay: round2(P.full.interest), expected_payment_at_current_rate: P.expected,
    progress: (() => { const g = debtProgress(d, P); return g ? { originally_borrowed: g.original, taken_out: d.startDate || null, paid_off: g.paid, percent_paid: g.pct, ...(g.time_pct != null ? { percent_of_time_gone: g.time_pct, years_in: g.years_in, years_total: g.years_total, measured_to: g.end_is_term ? 'term end' : 'projected payoff' } : {}) } : null; })(),
    interest_free: F ? { until: F.ends, rate_after: F.rate_after, clears_in_time: F.clears_in_time, cleared_on: F.payoff, days_to_spare: F.spare_days, owed_when_it_ends: F.owed_when_it_ends, monthly_needed_to_clear_a_month_early: F.monthly_needed } : null,
    method: 'daily interest, added at month end; payments on their planned dates',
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
// how often a payslip is paid: monthly unless set; weekly payslips are scaled to monthly/yearly figures in the history
const PAY_FREQ = { weekly: 52, fortnightly: 26, four_weekly: 13, monthly: 12 };
const slipsPerYear = (s) => PAY_FREQ[s && s.freq] || 12;
function normaliseSlip(s) {
  const o = { ...s };
  for (const f of SLIP_FIELDS) o[f] = round2(+o[f] || 0);
  for (const f of ['basic', 'overtime', 'bonus', 'holidaySold', 'employerPension']) if (f in o || (f !== 'employerPension' && f !== 'holidaySold')) o[f] = o[f] == null || o[f] === '' ? null : round2(+o[f]);
  if (!PAY_FREQ[o.freq] || o.freq === 'monthly') delete o.freq;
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
  gross: [/total\s+gross(\s+pay)?|total\s+(payments|earnings|pay)\b|gross\s+(pay|earnings|salary)|\bgross\b|^payments\b/i, /taxable|for\s+tax|\bni\b|this\s+period|benefits/i],
  tax: [/paye(\s+income)?\s+tax|income\s+tax|\bpaye\b|\btax\b/i, /tax\s*(code|period|year|week|month|ref|office|district|basis)|taxable|before\s+tax/i],
  ni: [/national\s+insurance(\s+contributions?)?|\bee\s*ni\b|\bnic\b|\bn\.?i\.?\b|\bni\d\b/i, /\bn\.?i\.?\s*(no\b|number|letter|table|code)|employer|\ber\s*ni|n\.?i'?\s*-?able|nicable|earnings\s+for/i],
  pension: [/(employee\s+|ee\s+)?pension(\s+(contribution|deduction|ee))?|\bavc\b|sal(ary)?\s*sac(rifice)?|swap\s*dc\s*pen|\bdc\s*pen\b/i, /employer|\ber\s|\ber\b|er's|company\s+pension|scheme\s*(name|ref)|pensionable|pension\s+fund/i],
  studentLoan: [/student\s+loan|post\s*grad(uate)?\s+loan|\bpgl\b/i, /plan\s*(type|\d)\s*$/i],
  holidaySold: [/swap\s*hol|hol(iday)?\s*(sold|sell|sale|buy\s*back)|sold\s*hol|sell\s*hol/i, /ytd|to\s*date|entitle|taken|remain|balance/i],
  employerPension: [/employer'?s?\s+pension|\ber\s+pension|employer\s+(contribution|dc)/i, /ytd|to\s+date|year/i],
  basic: [/(?:^|\s)(basic\s+(salary|pay)|salary|basic)\b(?!\s*\()/i, /back\s*pay|arrears|sac(rifice)?\b|annual|per\s+annum|ytd|to\s+date|exchange|sal\s*sac/i],
  overtime: [/overtime(\s+(cash|pay|payment))?|\bo\/t\b(\s+(prem(ium)?|hours|pay))?/i, /rate\s+only|hrs\/units/i],
  bonus: [/\bbonus\b|share\s*\/?\s*success|sharing\s*in\s*success|\bs\.?i\.?s\b|profit\s*shar|incentive/i, /ytd|to\s*date/i],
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
    let m = s.match(/\b(20\d{2})[\/.\-]([01]?\d)[\/.\-]([0-3]?\d)\b/);
    if (m) return `${m[1]}-${pad(+m[2])}-${pad(+m[3])}`;
    m = s.match(/([0-3]?\d)[\/.\-]([01]?\d)[\/.\-](\d{4}|\d{2})\b/);
    if (m) { const y = m[3].length === 2 ? 2000 + +m[3] : +m[3]; return `${y}-${pad(+m[2])}-${pad(+m[1])}`; }
    m = s.match(/([0-3]?\d)(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})\s+(\d{4})/);
    if (m && MON[m[2].slice(0, 3).toLowerCase()]) return `${m[3]}-${pad(MON[m[2].slice(0, 3).toLowerCase()])}-${pad(+m[1])}`;
    return null;
  };
  const dl = all.match(/(pay|payment|process(ing)?|paid)\s*(date|on)[:\s]*([^\n]{0,24})/i);
  const anyDate = all.match(/\b20\d{2}[\/.\-][01]?\d[\/.\-][0-3]?\d\b|[0-3]?\d[\/.\-][01]?\d[\/.\-](?:\d{4}|\d{2})\b|[0-3]?\d(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{4}/i);
  const payDate = (dl && toIso(dl[4])) || (anyDate && toIso(anyDate[0])) || null;
  const core = ['gross', 'tax', 'ni', 'pension', 'studentLoan', 'net'];
  const found = core.filter(k => f[k] != null).length + (payDate ? 1 : 0) + (tc ? 1 : 0);
  const out = { payDate, taxCode: tc ? tc[1].toUpperCase() : '', ...Object.fromEntries(core.map(k => [k, f[k] ?? 0])), other: 0,
    basic: f.basic ?? null, overtime: f.overtime ?? null, bonus: f.bonus ?? null, holidaySold: f.holidaySold ?? null, employerPension: f.employerPension ?? null };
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
    const ot = round2(sum(ss.map(s => s.overtime || 0))), bonus = round2(sum(ss.map(s => s.bonus || 0))), employerPension = round2(sum(ss.map(s => s.employerPension || 0)));
    const months = sum(ss.map(s => 12 / slipsPerYear(s))); // a weekly payslip covers 12/52 of a month
    const complete = months >= 11.5;
    return { tax_year: taxYearLabel(y), start: y, payslips: ss.length, complete, ...t, overtime: ot, bonus, employerPension,
      deductions_rate: t.gross ? round2((t.tax + t.ni) / t.gross * 100) : 0, avg_net_month: round2(t.net / months), avg_gross_month: round2(t.gross / months), months_covered: round2(months) };
  });
  years.forEach((y, i) => { const p = years[i - 1]; y.gross_change_pct = p && p.complete && y.complete && p.gross ? round2((y.gross / p.gross - 1) * 100) : null; });
  // pay rises from the basic salary line (monthly payroll assumed for the yearly figure)
  // compared as monthly equivalents, so moving between weekly and monthly pay isn't mistaken for a rise or a cut
  const withBasic = slips.filter(s => s.basic > 0).map(s => ({ ...s, basic: round2(s.basic * slipsPerYear(s) / 12) })), rises = [];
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
    months: slips.map(s => ({ date: s.payDate, ...(s.freq ? { freq: s.freq } : {}), gross: s.gross, net: s.net, basic: s.basic, tax: s.tax, ni: s.ni, pension: s.pension, employerPension: s.employerPension ?? null, overtime: s.overtime })),
  };
}

// --- position-aware reading: works when labels and values sit in separate blocks or columns ---
const AMT_ONLY = /^\(?-?£?\s?(\d{1,3}(,\d{3})+|\d+)\.\d{2}\)?-?$/;
function phrasesFromItems(items) {
  // join neighbouring words on the same row into phrases ("NI" "CAT" "A" -> "NI CAT A")
  const rows = [], sorted = [...items].filter(i => i.s && i.s.trim()).sort((a, b) => (a.page || 1) - (b.page || 1) || b.y - a.y || a.x - b.x);
  for (const it of sorted) { const r = rows[rows.length - 1]; if (r && r.page === (it.page || 1) && Math.abs(r.y - it.y) <= 3) r.parts.push(it); else rows.push({ page: it.page || 1, y: it.y, parts: [it] }); }
  const out = [];
  for (const r of rows) {
    let cur = null;
    for (const p of r.parts.sort((a, b) => a.x - b.x)) {
      const w = p.w || p.s.length * 5.2, isAmt = AMT_ONLY.test(p.s.trim());
      if (cur && !isAmt && !cur.amt && p.x - cur.x2 < 9) { cur.s += ' ' + p.s.trim(); cur.x2 = p.x + w; continue; }
      cur = { page: r.page, x: p.x, x2: p.x + w, y: p.y, s: p.s.trim(), amt: isAmt };
      out.push(cur);
    }
  }
  // stacked two-line labels ("TOTAL" over "PAY") also count as one label
  const single = out.slice();
  for (const a of single) if (!a.amt) { const b = single.find(o => !o.amt && o !== a && o.page === a.page && Math.abs(o.x - a.x) <= 4 && a.y - o.y > 3 && a.y - o.y <= 13); if (b) out.push({ ...a, s: a.s + ' ' + b.s, stacked: true }); }
  return out;
}
function valueCandidates(ph, label) {
  const amts = ph.filter(p => p.amt && p.page === label.page), res = [];
  const right = amts.filter(a => Math.abs(a.y - label.y) <= 9 && a.x >= label.x2 - 2).sort((a, b) => a.x - b.x);
  if (right[0]) res.push(right[0]);
  const below = amts.filter(a => label.y - a.y > 3 && label.y - a.y <= 26 && a.x2 > label.x - 12 && a.x < label.x2 + 12).sort((a, b) => b.y - a.y);
  if (below[0]) res.push(below[0]);
  return res.map(a => Math.abs(parseFloat(a.s.replace(/[^\d.]/g, ''))));
}
function parsePayslipItems(items, sacrificeDefault = false) {
  // an amount and the next label printed as one piece of text ("298.00 Tax"): split it so each part is read in its column
  items = items.flatMap(it => { const m = it.s && it.s.match(/^(\(?-?£?\s?\d[\d,]*\.\d{2}\)?)\s+([A-Za-z].*)$/); if (!m) return [it];
    const w = it.w || it.s.length * 5, k = m[1].length / it.s.length; return [{ ...it, s: m[1], w: w * k }, { ...it, s: m[2], x: it.x + w * (k + 0.03), w: w * (1 - k - 0.03) }]; });
  const lines = linesFromItems(items), base = parsePayslip(lines, sacrificeDefault), f = { ...base.fields };
  const ph = phrasesFromItems(items);
  const YTD = /year\s*to\s*date|\bytd\b|to\s+date|cumulative/i;
  const ytdHeads = ph.filter(p => !p.amt && YTD.test(p.s));
  const inYtd = (p) => ytdHeads.some(h => h.page === p.page && h.y - p.y >= 0 && h.y - p.y < 70 && p.x >= h.x - 30 && p.x <= h.x2 + 60);
  const cands = (field) => {
    const [re, skip] = PAYSLIP_LABELS[field], out = [];
    for (const p of ph) { if (p.amt || !re.test(p.s) || (skip && skip.test(p.s)) || YTD.test(p.s) || inYtd(p)) continue; for (const v of valueCandidates(ph, p)) if (!out.includes(v)) out.push(v); }
    const lineVal = base.fields[field]; if (lineVal && !out.includes(lineVal)) out.push(lineVal);
    return out;
  };
  const taxC = cands('tax');
  // a tax refund is printed as a negative deduction ("Tax -88.40"): tried only after the positive readings
  const C = { gross: cands('gross'), tax: [...taxC.slice(0, 6), ...taxC.slice(0, 2).filter(v => v > 0).map(v => -v)], ni: cands('ni'), net: cands('net'), pension: [...cands('pension'), 0], studentLoan: [...cands('studentLoan'), 0] };
  // a printed "total deductions" lets unlisted deductions (expense clawbacks, union fees...) be counted as "other"
  const totDed = [];
  for (const p of ph) if (!p.amt && /total\s+deductions?/i.test(p.s) && !inYtd(p)) for (const v of valueCandidates(ph, p)) if (!totDed.includes(v)) totDed.push(v);
  // pick the combination that adds up (gross - deductions = net), preferring the earliest label matches
  let best = null;
  const consider = (o) => { if (!best || o.score < best.score) best = o; };
  for (const [gi, g] of C.gross.slice(0, 6).entries()) for (const [ri, nt] of C.net.slice(0, 6).entries()) {
    if (!g || !nt || nt > g * 1.5) continue;
    for (const [ti, t] of C.tax.slice(0, 8).entries()) for (const [ni, n] of C.ni.slice(0, 6).entries())
      if (nt <= g || t < 0) // net above gross only with a tax refund
      for (const [pi, pe] of C.pension.slice(0, 5).entries()) for (const sl of C.studentLoan.slice(0, 3)) for (const sac of [true, false]) {
        const rank = gi + ti + ni + ri + pi + (pe ? 0 : 3) + (sac === sacrificeDefault ? 0 : 0.5);
        const diff = Math.abs(g - t - n - sl - (sac ? 0 : pe) - nt);
        consider({ score: (diff < 0.02 ? 0 : 1e6 + diff) + rank, diff, g, t, n, nt, pe, sl, sac, other: 0 });
        for (const td of totDed) {
          const other = round2(td - t - n - sl - (sac ? 0 : pe));
          const d2 = Math.abs(g - td - nt);
          if (other >= -0.01 && other < g / 2 && t + n > 0) consider({ score: (d2 < 0.02 ? 0 : 1e6 + d2) + rank + (other > 0.009 ? 2 : 0), diff: d2, g, t, n, nt, pe, sl, sac, other: Math.max(0, other) });
        }
      }
  }
  if (best && best.diff < 0.02) Object.assign(f, { gross: best.g, tax: best.t, ni: best.n, net: best.nt, pension: best.pe, studentLoan: best.sl, pensionSacrifice: best.pe > 0 ? best.sac : sacrificeDefault, other: best.other });
  else for (const k of ['gross', 'tax', 'ni', 'net']) if (C[k][0] != null) f[k] = C[k][0]; // nothing adds up: use the nearest labelled values, never year-to-date ones
  // basic salary / overtime from labelled rows
  const firstRight = (field) => { const [re, skip] = PAYSLIP_LABELS[field]; for (const p of ph) if (!p.amt && re.test(p.s) && !(skip && skip.test(p.s)) && !inYtd(p)) { const r = ph.filter(a => a.amt && a.page === p.page && Math.abs(a.y - p.y) <= 9 && a.x >= p.x2 - 2).sort((a, b) => a.x - b.x)[0]; if (r) return { p, v: Math.abs(parseFloat(r.s.replace(/[^\d.]/g, ''))) }; } return null; };
  const b = firstRight('basic'); if (b) f.basic = b.v;
  { const [re, skip] = PAYSLIP_LABELS.employerPension;
    for (const p of ph) { if (p.amt || p.stacked || !re.test(p.s) || (skip && skip.test(p.s)) || inYtd(p)) continue; const v = valueCandidates(ph, p)[0]; if (v != null) { f.employerPension = v; break; } } }
  const [otRe, otSkip] = PAYSLIP_LABELS.overtime; let ot = 0, seen = new Set();
  for (const p of ph) if (!p.amt && !p.stacked && otRe.test(p.s) && !(otSkip && otSkip.test(p.s)) && !inYtd(p)) { const r = ph.filter(a => a.amt && a.page === p.page && Math.abs(a.y - p.y) <= 9 && a.x >= p.x2 - 2).sort((a, b) => a.x - b.x)[0]; if (r && !seen.has(r)) { seen.add(r); ot += Math.abs(parseFloat(r.s.replace(/[^\d.]/g, ''))); } }
  if (ot) f.overtime = round2(ot);
  { const [bRe, bSkip] = PAYSLIP_LABELS.bonus; let bn = 0; const bs = new Set();
    for (const p of ph) if (!p.amt && !p.stacked && bRe.test(p.s) && !(bSkip && bSkip.test(p.s)) && !inYtd(p)) { const r = ph.filter(a => a.amt && a.page === p.page && Math.abs(a.y - p.y) <= 9 && a.x >= p.x2 - 2).sort((a, b) => a.x - b.x)[0]; if (r && !bs.has(r)) { bs.add(r); bn += Math.abs(parseFloat(r.s.replace(/[^\d.]/g, ''))); } }
    if (bn) f.bonus = round2(bn); }
  { const [hRe, hSkip] = PAYSLIP_LABELS.holidaySold; let hs = 0; const seenH = new Set();
    for (const p of ph) if (!p.amt && !p.stacked && hRe.test(p.s) && !(hSkip && hSkip.test(p.s)) && !inYtd(p)) { const r = ph.filter(a => a.amt && a.page === p.page && Math.abs(a.y - p.y) <= 9 && a.x >= p.x2 - 2).sort((a, b) => a.x - b.x)[0]; if (r && !seenH.has(r)) { seenH.add(r); hs += Math.abs(parseFloat(r.s.replace(/[^\d.]/g, ''))); } }
    if (hs) f.holidaySold = round2(hs); }
  // tax code printed under a "TAX CODE" heading, sometimes split over two lines ("1250" / "L")
  if (!f.taxCode) {
    const h = ph.find(p => !p.amt && /tax\s*(code|status)/i.test(p.s));
    if (h) {
      const under = ph.filter(p => !p.stacked && p.page === h.page && h.y - p.y > 3 && h.y - p.y < 30 && p.x2 > h.x - 8 && p.x < h.x2 + 8).sort((a, b) => b.y - a.y);
      const basis = under[0] && under[0].s.match(/^([A-Z]{0,2}\d{1,5}[A-Z]{1,2}|[SC]?BR|[SC]?D[0-2]|NT|0T)\s+(W1|M1|X)$/i); // "0T W1": week 1 / month 1 basis
      const txt = basis ? basis[0].replace(/\s+/, ' ') : under.slice(0, 2).map(p => p.s).join('').replace(/\s/g, '');
      const m = (basis && [null, txt]) || txt.match(/^([A-Z]{0,2}\d{1,5}[A-Z]{1,2}|[SC]?BR|[SC]?D[0-2]|NT|0T)/i) || (under[0] && under[0].s.match(/^([A-Z]{0,2}\d{1,5}[A-Z]{1,2})/i));
      if (m) f.taxCode = m[1].toUpperCase();
    }
  }
  // date printed under "PERIOD ENDING" / "PAY DATE" headings
  if (!f.payDate || !base.fields.payDate) {
    const h = ph.find(p => !p.amt && /(pay\s*date|payment\s*date|period\s*end(ing)?|date\s*paid)/i.test(p.s));
    const v = h && ph.filter(p => p.page === h.page && h.y - p.y > 3 && h.y - p.y < 26 && p.x2 > h.x - 10 && p.x < h.x2 + 10).sort((a, b) => b.y - a.y)[0];
    const d = v && (v.s.match(/(20\d{2})-(\d{2})-(\d{2})/) || v.s.match(/(\d{2})[-\/](\d{2})[-\/](20\d{2})/));
    if (d) f.payDate = d[1].length === 4 ? `${d[1]}-${d[2]}-${d[3]}` : `${d[3]}-${d[2]}-${d[1]}`;
  }
  // weekly pay: a "W1" tax basis, or a tax period number above 13 printed under a "Period" heading
  { const h = ph.find(p => !p.amt && /^(tax\s*)?period$/i.test(p.s));
    const v = h && ph.filter(p => p.page === h.page && h.y - p.y > 3 && h.y - p.y < 26 && p.x2 > h.x - 10 && p.x < h.x2 + 10).sort((a, b) => b.y - a.y)[0];
    const per = v && /^\d{1,2}$/.test(v.s) ? +v.s : null;
    // early in the tax year the period number alone can't tell weeks from months: compare it with the pay date
    let wk = false;
    if (per && f.payDate) { const d = parse(f.payDate), ty = new Date(d.getFullYear() - (d < new Date(d.getFullYear(), 3, 6) ? 1 : 0), 3, 6);
      const w = Math.floor((d - ty) / 6048e5) + 1, m = (d.getMonth() - 3 + 12) % 12 + 1; wk = Math.abs(per - w) <= 1 && per !== m; }
    const hourly = /hours?\b.*\b\d+(\.\d+)?x\d+\.\d{2}\b/i.test(lines.join('\n')); // "Basic Hours 1  40.00x8.17"
    if (/\bW1$/i.test(f.taxCode || '') || (per && per > 13 && per <= 53) || wk || hourly || /\bweekly\b/i.test(lines.join(' '))) f.freq = 'weekly'; }
  const core = ['gross', 'tax', 'ni', 'pension', 'studentLoan', 'net'];
  const found = core.filter(k => f[k]).length + (f.payDate ? 1 : 0) + (f.taxCode ? 1 : 0);
  return { fields: f, found: Math.max(found, base.found), addsUp: !!(best && best.diff < 0.02) };
}

// Payslips whose figures live only in PDF form fields, with no page text (e.g. Fujitsu's 2011–15 payroll PDFs:
// ZYW2PAY10 "SALARY" / ZYW2MTP010 "1250.00" for payment lines, ZYW2DED10 / ZYW2MTD010 for deductions,
// ZYW2PAYTOT0 total pay this period, ZYW2PAYNET0 net, ZYW2TAXCOD0, ZYW2ENDPER0 period end). The fields are
// turned into labelled lines and read like any text payslip. Year-to-date totals (PAYGRO, TAXPAI, NIPAID) are skipped.
function formPayslipLines(fields) {
  const F = {}; for (const [k, v] of Object.entries(fields || {})) { const s = String(Array.isArray(v) ? v.find(x => String(x ?? '').trim()) ?? '' : v ?? '').trim(); if (s) F[k] = s; }
  const get = (suffix) => { const k = Object.keys(F).find(x => x.endsWith(suffix)); return k ? F[k] : null; };
  const net = get('PAYNET0'); if (net == null) return null;
  const rows = (desc, amt) => { const out = []; for (const k of Object.keys(F)) { const m = k.match(new RegExp(`${desc}(\\d{1,2})0$`)); if (!m) continue; const n = +m[1], a = get(`${amt}${String(n).padStart(2, '0')}0`); if (a != null) out.push([n, `${F[k]} ${a}`]); } return out.sort((x, y) => x[0] - y[0]).map(x => x[1]); };
  const tot = get('PAYTOT0'), ded = get('DEDTOT0'), tc = get('TAXCOD0'), end = get('ENDPER0');
  return [
    ...(tot != null ? [`Gross pay ${tot}`] : []),
    ...rows('PAY', 'MTP'), ...rows('DED', 'MTD'),
    ...(ded != null ? [`Total deductions ${ded}`] : []),
    `Net pay ${net}`, ...(tc ? [`Tax code ${tc}`] : []), ...(end ? [`Pay date ${end}`] : []),
  ];
}
function parsePayslipForm(fields, sacrificeDefault = false) {
  const lines = formPayslipLines(fields); if (!lines) return null;
  const r = parsePayslip(lines, sacrificeDefault), f = r.fields;
  // a payslip can have several overtime (or bonus) lines, e.g. "O/T HOURS" and "O/T PREM": add them all up
  for (const k of ['overtime', 'bonus', 'holidaySold']) {
    const [re, skip] = PAYSLIP_LABELS[k]; let t = 0, n = 0;
    for (const l of lines) { if (!re.test(l) || (skip && skip.test(l))) continue; const a = amountsIn(l.replace(re, ' ')); if (a.length) { t += a[a.length - 1]; n++; } }
    if (n) f[k] = round2(t);
  }
  const addsUp = Math.abs(f.gross - f.tax - f.ni - f.studentLoan - (f.pensionSacrifice ? 0 : f.pension) - f.other - f.net) < 0.02;
  return { ...r, found: addsUp ? 8 : r.found, addsUp, form: true }; // a payslip that adds up has no missing deductions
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
  tot.employerPension = round2(sum(slips.map(s => s.employerPension || 0)));
  const est = calcPay(D.pay), n = slips.length;
  const vs = n ? {
    payslips: n,
    tax_paid_vs_estimate: round2(tot.tax - est.income_tax.month * n),
    ni_paid_vs_estimate: round2(tot.ni - est.national_insurance.month * n),
    net_vs_estimate: round2(tot.net - est.take_home.month * n),
  } : null;
  return { tax_year: taxYearLabel(ty), slips, totals: tot, vs_estimate: vs };
}

// ---------- savings & pensions ----------
const SAVINGS_TYPES = { sipp: 'SIPP', workplace: 'Workplace pension', stocks_isa: 'Stocks & Shares ISA', cash_isa: 'Cash ISA', lisa: 'Lifetime ISA', invest: 'Investment account', savings: 'Savings', other: 'Other', vehicle: 'Car / vehicle', property: 'Property', asset: 'Other asset' };
const PENSION_TYPES = ['sipp', 'workplace'], ISA_TYPES = ['stocks_isa', 'cash_isa', 'lisa'];
// things you own rather than money saved: they count towards net worth, not towards savings
const ASSET_TYPES = ['vehicle', 'property', 'asset'];
const ISA_ALLOWANCE = 20000, LISA_ALLOWANCE = 4000;
// Employee NI main rate on a date (Class 1, between the primary threshold and upper earnings limit)
const niRateOn = (d) => d < '2022-04-06' ? 12 : d < '2022-11-06' ? 13.25 : d < '2024-01-06' ? 12 : d < '2024-04-06' ? 10 : 8;
// Monthly upper earnings limit / higher-rate threshold (England): £50,000 in 2020/21, £50,270 since
const monthlyUpper = (d) => d < '2021-04-06' ? 50000 / 12 : 50270 / 12;
const isPension = (a) => PENSION_TYPES.includes(a.type);
const isIsa = (a) => ISA_TYPES.includes(a.type);
const isAsset = (a) => ASSET_TYPES.includes(a.type);
// An asset's own rate of change, from its first and latest valuations (at least a year apart): e.g. bought for £15,495,
// worth £11,000 eight years later = −4.2% a year. Without that history a car is assumed to lose 10% a year.
function observedRate(a) {
  const bs = (a.balances || []).filter(b => +b.value > 0).sort((x, y) => x.date.localeCompare(y.date));
  if (bs.length < 2) return null;
  const f = bs[0], l = bs[bs.length - 1], yrs = (parse(l.date) - parse(f.date)) / (365.25 * 864e5);
  return yrs >= 1 ? Math.round((Math.pow(l.value / f.value, 1 / yrs) - 1) * 1000) / 10 : null;
}
const defaultGrowth = (a) => a.type === 'workplace' ? 5 : ASSET_TYPES.includes(a.type) ? observedRate(a) ?? (a.type === 'vehicle' ? -10 : 0) : 0;
const growthOf = (a) => a.growth == null || a.growth === '' ? defaultGrowth(a) : +a.growth;
const reliefAtSource = (a) => a.type === 'sipp' || a.type === 'lisa' ? a.relief !== false : false;

// What a salary-sacrifice/net-pay contribution saved in tax and NI on one payslip (approximate).
function slipPensionSaving(s) {
  const pen = +s.pension || 0; if (!pen) return { tax: 0, ni: 0 };
  const pre = (+s.gross || 0) + (s.pensionSacrifice ? pen : 0), top = monthlyUpper(s.payDate);
  const above = Math.max(0, Math.min(pen, pre - top)), below = pen - above;
  return { tax: round2(above * 0.4 + below * 0.2), ni: s.pensionSacrifice ? round2(above * 0.02 + below * niRateOn(s.payDate) / 100) : 0 };
}
function pensionStats(D) {
  const slips = [...(D.payslips || [])].filter(s => s.pension > 0 || s.employerPension > 0).sort((a, b) => a.payDate.localeCompare(b.payDate));
  if (!slips.length) return null;
  const agg = (ss) => {
    const employee = round2(sum(ss.map(s => s.pension))), employer = round2(sum(ss.map(s => s.employerPension || 0)));
    const withBasic = ss.filter(s => s.basic > 0), basic = sum(withBasic.map(s => s.basic));
    const sav = ss.map(slipPensionSaving), known = ss.filter(s => s.employerPension != null).length;
    return { payslips: ss.length, employee, employer, total: round2(employee + employer), employer_known: known,
      employee_pct_of_basic: basic ? round2(sum(withBasic.map(s => s.pension)) / basic * 100) : null,
      employer_pct_of_basic: basic && known ? round2(sum(withBasic.map(s => s.employerPension || 0)) / sum(withBasic.filter(s => s.employerPension != null).map(s => s.basic)) * 100) : null,
      tax_saved: round2(sum(sav.map(x => x.tax))), ni_saved: round2(sum(sav.map(x => x.ni))) };
  };
  const byYear = {};
  for (const s of slips) (byYear[taxYearOf(s.payDate)] ||= []).push(s);
  const last = slips[slips.length - 1];
  return {
    from: slips[0].payDate, to: last.payDate, sacrifice: !!last.pensionSacrifice,
    totals: agg(slips),
    latest: { date: last.payDate, employee: last.pension, employer: last.employerPension ?? null, basic: last.basic ?? null,
      employee_pct: last.basic ? round2(last.pension / last.basic * 100) : null, employer_pct: last.basic && last.employerPension != null ? round2(last.employerPension / last.basic * 100) : null },
    years: Object.keys(byYear).map(Number).sort().map(y => ({ tax_year: taxYearLabel(y), start: y, ...agg(byYear[y]) })),
    missing_employer: slips.filter(s => s.employerPension == null).length,
    months: slips.map(s => ({ date: s.payDate, employee: s.pension, employer: s.employerPension ?? null })),
  };
}
// Payslip contributions into a workplace pension between two dates (exclusive start, inclusive end)
// If the employer line already includes the sacrificed amount (some payrolls show it that way), only count it once.
function payslipContribs(D, from, to, a = {}) {
  const once = !!a.employerIncludesSacrifice;
  return (D.payslips || []).filter(s => (!from || s.payDate > from) && s.payDate <= to && (s.pension > 0 || s.employerPension > 0))
    .flatMap(s => [{ date: s.payDate, amount: once && s.pensionSacrifice && s.employerPension > 0 ? 0 : +s.pension || 0, kind: 'personal', source: 'payslip' }, { date: s.payDate, amount: +s.employerPension || 0, kind: 'employer', source: 'payslip' }]).filter(c => c.amount > 0);
}
// Contributions to an account as they land in it (SIPP/LISA personal payments get basic-rate relief / bonus added)
function landedContribs(D, a, from, to) {
  const own = (a.contributions || []).filter(c => (!from || c.date > from) && c.date <= to).map(c => ({ ...c, amount: +c.amount || 0 }));
  const out = [...own];
  if (reliefAtSource(a)) for (const c of own) if ((c.kind || 'personal') === 'personal') out.push({ date: c.date, amount: round2(c.amount * 0.25), kind: a.type === 'lisa' ? 'bonus' : 'relief', source: 'auto' });
  if (a.fromPayslips) out.push(...payslipContribs(D, from, to, a));
  return out.sort((x, y) => x.date.localeCompare(y.date));
}
// Value of an account on a date: last recorded balance, plus later contributions, grown at the account's assumed rate.
function accountValue(D, a, t = today()) {
  const bals = (a.balances || []).filter(b => b.date <= t).sort((x, y) => x.date.localeCompare(y.date));
  const last = bals[bals.length - 1] || null, prev = bals[bals.length - 2] || null;
  const g = growthOf(a) / 100, yrs = (from) => Math.max(0, (parse(t) - parse(from)) / (365.25 * 864e5)), grow = (v, from) => g ? v * Math.pow(1 + g, yrs(from)) : v;
  const added = landedContribs(D, a, last?.date || null, t);
  const base = last ? grow(+last.value || 0, last.date) : 0, adds = sum(added.map(c => grow(c.amount, c.date)));
  const value = round2(base + adds), contributed = round2(sum(added.map(c => c.amount)));
  return { value, last, prev, estimated: !last || last.date !== t && (added.length > 0 || (g !== 0 && last.date < t)), added: contributed, growth: round2(value - (last ? +last.value : 0) - contributed),
    added_items: added, change: last && prev ? round2(last.value - prev.value) : null, change_pct: last && prev && +prev.value ? round2((last.value / prev.value - 1) * 100) : null };
}
// Money paid into ISAs in a tax year (what counts toward the £20,000 allowance: your own payments, not the LISA bonus)
function isaAllowance(D, ty = taxYearOf(today())) {
  const accs = ((D.savings || {}).accounts || []).filter(isIsa);
  const per = accs.map(a => ({ id: a.id, name: a.name, type: a.type, paid_in: round2(sum((a.contributions || []).filter(c => taxYearOf(c.date) === ty && (c.kind || 'personal') === 'personal').map(c => +c.amount || 0))) }));
  const used = round2(sum(per.map(p => p.paid_in))), lisa = round2(sum(per.filter(p => p.type === 'lisa').map(p => p.paid_in)));
  return { tax_year: taxYearLabel(ty), allowance: ISA_ALLOWANCE, used, left: round2(Math.max(0, ISA_ALLOWANCE - used)), over: used > ISA_ALLOWANCE, lisa_used: lisa, lisa_left: round2(Math.max(0, LISA_ALLOWANCE - lisa)), accounts: per };
}
function pensionPaidIn(D, a, ty) {
  return round2(sum(landedContribs(D, a, null, `${ty + 1}-04-05`).filter(c => taxYearOf(c.date) === ty).map(c => c.amount)));
}
// What an asset costs to own: the recurring bills tagged to it (a car's insurance, tax, MOT, service) at today's prices,
// plus a year's depreciation at its assumed rate, and what those bills actually took in the last 12 months.
function assetCosts(D, a, t = today()) {
  const codes = [...new Set(a.bills || [])], from = addDays(t, -365);
  const bills = codes.map(code => {
    const rs = (D.recurring || []).filter(r => r.payee === code && (r.kind || 'out') === 'out');
    return { payee: code, name: payee(D, code).name, per_year: round2(sum(rs.map(r => recurringAmount(r, t) * perYearCount(r)))) };
  });
  const paid = round2(sum(Object.values(D.periods || {}).flatMap(p => p.items || []).filter(i => codes.includes(i.payee) && i.kind !== 'in' && i.paid && i.date > from && i.date <= t).map(i => +i.amount || 0)));
  const running = round2(sum(bills.map(b => b.per_year))), g = growthOf(a), value = accountValue(D, a, t).value;
  const depreciation = g < 0 ? round2(value * -g / 100) : 0, total = round2(running + depreciation);
  // running costs are money out; depreciation is value lost, only felt when it's sold, so both are shown
  return { bills, running_per_year: running, running_per_month: round2(running / 12), depreciation_per_year: depreciation, depreciation_rate_pct: g,
    depreciation_from: a.growth == null || a.growth === '' ? (observedRate(a) != null ? 'valuations' : 'default') : 'set',
    total_per_year: total, per_month: round2(total / 12), paid_last_12_months: paid };
}
function savingsSummary(D, { t = today(), debtsNow = null } = {}) {
  const accs = ((D.savings || {}).accounts || []).map(a => ({ a, v: accountValue(D, a, t) }));
  const by = (f) => round2(sum(accs.filter(x => f(x.a)).map(x => x.v.value)));
  const total = by(a => !isAsset(a)), assets = by(isAsset);
  const ty = taxYearOf(t);
  return {
    date: t, total, pensions: by(isPension), isas: by(isIsa), other: by(a => !isPension(a) && !isIsa(a) && !isAsset(a)), assets,
    estimated: accs.some(x => x.v.estimated), debts: debtsNow, net_worth: debtsNow == null ? null : round2(total + assets - debtsNow),
    isa: isaAllowance(D, ty), pension_paid_in_this_year: round2(sum(accs.filter(x => isPension(x.a)).map(x => pensionPaidIn(D, x.a, ty)))),
    accounts: accs.map(({ a, v }) => ({ id: a.id, name: a.name, type: a.type, type_label: SAVINGS_TYPES[a.type] || a.type, provider: a.provider || '', value: v.value, estimated: v.estimated,
      last_balance: v.last, added_since: v.added, growth_since: v.growth, assumed_growth_pct: growthOf(a), from_payslips: !!a.fromPayslips,
      ...(isAsset(a) ? { asset: true, ...(a.note ? { details: a.note } : {}), ...(v.last?.mileage ? { mileage: v.last.mileage, mileage_on: v.last.date } : {}), ...((a.bills || []).length || growthOf(a) < 0 ? { costs: assetCosts(D, a, t) } : {}) } : {}),
      holdings: (a.holdings || []).map(h => ({ ...h, value: round2(v.value * (+h.pct || 0) / 100) })) })),
  };
}

// ---------- what-if: overpaying a debt ----------
// Compares the plan with paying `monthly` extra (from a date) and/or one-off lump sums. Also compares with investing the
// same money instead at `growth`% a year until the original payoff date.
function overpayWhatIf(D, d, base, { monthly = 0, from = null, lumps = [], growth = 5 } = {}) {
  const t = today(), extra = { monthly: +monthly || 0, from: from || t, lumps: (lumps || []).filter(l => isDate(l.date) && +l.amount > 0) };
  const plan = simulateDebt(D, d, { base }), what = simulateDebt(D, d, { base, extra });
  const paidExtra = round2(extra.lumps.reduce((s, l) => s + +l.amount, 0) + (what.payoff || plan.payoff ? extra.monthly * Math.max(0, monthsBetween(extra.from, what.payoff || plan.payoff)) : 0));
  const res = {
    plan: { payoff: plan.payoff, interest: round2(plan.interest), never: plan.never },
    what_if: { payoff: what.payoff, interest: round2(what.interest), never: what.never },
    interest_saved: round2(plan.interest - what.interest),
    months_sooner: plan.payoff && what.payoff ? monthsBetween(what.payoff, plan.payoff) : null,
    extra_paid: paidExtra, pts: { plan: plan.pts, what: what.pts },
  };
  // Investing instead: the extra goes into an investment at `growth`% until the original payoff date. Overpaying: once the
  // debt is cleared early, the normal payment plus the extra are invested from then until the same date.
  if (plan.payoff && what.payoff && growth != null) {
    const g = Math.pow(1 + growth / 100, 1 / 12) - 1, end = plan.payoff, grow = (amt, fromDate) => amt * Math.pow(1 + g, Math.max(0, monthsBetween(fromDate, end)));
    let invest = 0;
    for (let k = extra.from.slice(0, 7); `${k}-01` <= end; k = nextKey(k)) if (extra.monthly) invest += grow(extra.monthly, `${k}-28`);
    for (const l of extra.lumps) invest += grow(+l.amount, l.date);
    let after = 0; const freed = paymentOn(d, what.payoff) + extra.monthly;
    for (let k = nextKey(what.payoff.slice(0, 7)); `${k}-01` <= end; k = nextKey(k)) after += grow(freed, `${k}-28`);
    res.invest_instead = { growth, by: end, overpay_then_invest: round2(after + 0), invest_extra: round2(invest),
      note: 'Overpaying: after the debt is gone, its payment plus the extra are invested until the original end date. Investing: only the extra is invested, and the debt runs to term.' };
    res.invest_instead.better = res.invest_instead.overpay_then_invest >= res.invest_instead.invest_extra ? 'overpay' : 'invest';
  }
  return res;
}
const monthsBetween = (a, b) => { const x = parse(a), y = parse(b); return Math.max(0, (y.getFullYear() - x.getFullYear()) * 12 + y.getMonth() - x.getMonth()); };

// ---------- retirement projection (today's money) ----------
const STATE_PENSION_FULL = 12547.60; // 2026/27 full new State Pension (£241.30 a week)
const LUMP_SUM_ALLOWANCE = 268275;
function retirementDefaults(D) {
  const P = pensionStats(D), L = P ? P.latest : null;
  return { birth_year: null, retire_age: 60, growth: 5, inflation: 2.5, salary_growth: 0, state_pension: STATE_PENSION_FULL, state_pension_age: 68,
    workplace_monthly: L ? round2((L.employee || 0) + (L.employer || 0)) : 0, sipp_monthly: 0, drawdown: 4 };
}
function retirementProjection(D, opts = {}) {
  const S = (D.settings || {}).retire || {}, def = retirementDefaults(D);
  const o = { ...def, ...Object.fromEntries(Object.entries(S).filter(([, v]) => v !== '' && v != null)), ...Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== '' && v != null)) };
  const t = today(), y0 = +t.slice(0, 4);
  if (!o.birth_year) return { needs: 'birth_year', options: o };
  const age0 = y0 - o.birth_year - (t.slice(5) < '07-01' ? 1 : 0); // mid-year approximation
  const accs = ((D.savings || {}).accounts || []).filter(isPension);
  const now = round2(sum(accs.map(a => accountValue(D, a, t).value)));
  const real = (1 + o.growth / 100) / (1 + o.inflation / 100) - 1, rm = Math.pow(1 + real, 1 / 12) - 1, sg = Math.pow(1 + (o.salary_growth || 0) / 100, 1 / 12);
  const pts = [{ age: age0, pot: now }]; let pot = now, wp = +o.workplace_monthly || 0, sipp = (+o.sipp_monthly || 0) * 1.25;
  const lastAge = Math.max(o.retire_age, o.state_pension_age, 68);
  for (let age = age0; age < lastAge; age++) {
    for (let m = 0; m < 12; m++) { if (age < o.retire_age) { pot += wp + sipp; wp *= sg; } pot *= 1 + rm; }
    if (age + 1 <= o.retire_age) pts.push({ age: age + 1, pot: Math.round(pot) });
  }
  const potAt = (age) => (pts.find(p => p.age === age) || pts[pts.length - 1]).pot;
  const at = potAt(o.retire_age), lump = Math.min(at * 0.25, LUMP_SUM_ALLOWANCE), income = (at - lump) * o.drawdown / 100;
  return {
    options: o, age_now: age0, pensions_now: now, years_to_go: Math.max(0, o.retire_age - age0),
    at_retirement: { age: o.retire_age, pot: Math.round(at), tax_free_lump: Math.round(lump), yearly_income: Math.round(income), monthly_income: Math.round(income / 12) },
    with_state_pension: { from_age: o.state_pension_age, yearly: Math.round(income + o.state_pension), monthly: Math.round((income + o.state_pension) / 12) },
    milestones: [55, 57, 60, 65, 67, 68].filter(a => a > age0 && a <= o.retire_age).map(a => ({ age: a, pot: potAt(a) })),
    pts, note: `Today's money: ${o.growth}% growth minus ${o.inflation}% inflation. Income is ${o.drawdown}% a year of the pot after the 25% tax-free lump sum, before tax. Earliest pension access is 57 from 2028.`,
  };
}

// ---------- bank statement import ----------
function parseMoney(s) {
  if (s == null) return null; s = String(s).replace(/[£$€,\s]/g, '').replace(/^\((.*)\)$/, '-$1');
  if (s === '' || s === '-') return null; const n = +s; return isFinite(n) ? n : null;
}
function parseDateAny(s) {
  s = String(s || '').trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})[\/\-. ](\d{1,2})[\/\-. ](\d{2,4})$/); if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${pad(+m[2])}-${pad(+m[1])}`;
  m = s.match(/^(\d{1,2})[ \-]([A-Za-z]{3})[A-Za-z]*[ \-](\d{2,4})$/); if (m) { const mi = MONTHS.findIndex(x => x.toLowerCase() === m[2].toLowerCase()); if (mi >= 0) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${pad(mi + 1)}-${pad(+m[1])}`; }
  m = s.match(/^(\d{4})(\d{2})(\d{2})/); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  return null;
}
const txId = (t) => 'tx' + [...`${t.date}|${t.amount}|${t.description}|${t.n || 0}`].reduce((h, ch) => (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0, 7).toString(36);
// Statement rows from a CSV (Nationwide and most UK banks) or OFX/QFX file. amount: negative = money out.
function parseStatement(text, name = '') {
  text = String(text).replace(/^﻿/, '');
  let rows = [], account = '';
  if (/<OFX>|<STMTTRN>/i.test(text)) {
    for (const b of text.split(/<STMTTRN>/i).slice(1)) {
      const g = (tag) => { const m = b.match(new RegExp(`<${tag}>([^<\\r\\n]*)`, 'i')); return m ? m[1].trim() : ''; };
      const date = parseDateAny(g('DTPOSTED')), amount = parseMoney(g('TRNAMT'));
      if (date && amount != null) rows.push({ date, amount, description: [g('NAME'), g('MEMO')].filter(Boolean).join(' ').trim(), type: g('TRNTYPE') });
    }
    const a = text.match(/<ACCTID>([^<\r\n]*)/i); account = a ? a[1].trim() : '';
  } else {
    const lines = parseCsv(text);
    const hi = lines.findIndex(r => r.some(c => /^date$/i.test(c.trim())) && r.some(c => /paid out|paid in|amount|debit|credit|money out|money in|value/i.test(c)));
    if (hi < 0) throw new Error('Couldn’t find the column headings (Date, Description, Paid out/in or Amount) in this file.');
    for (const r of lines.slice(0, hi)) if (/account (name|number)|^account:?$/i.test((r[0] || '').trim()) && r[1]) account = r[1].trim();
    const H = lines[hi].map(h => h.trim().toLowerCase()), col = (...re) => H.findIndex(h => re.some(x => x.test(h)));
    const cDate = col(/^date$/, /date/), cDesc = col(/description|details|narrative|payee|merchant|transactions|reference|memo/), cType = col(/type/);
    const cOut = col(/paid out|money out|debit|withdrawal/), cIn = col(/paid in|money in|credit|deposit/), cAmt = col(/^amount|value/), cLoc = col(/location/), cBal = H.findIndex(h => /^balance$|running balance/.test(h));
    for (const r of lines.slice(hi + 1)) {
      const date = parseDateAny(r[cDate]); if (!date) continue;
      let amount = null;
      if (cOut >= 0 || cIn >= 0) { const o = parseMoney(r[cOut]), i = parseMoney(r[cIn]); if (o) amount = -Math.abs(o); else if (i) amount = Math.abs(i); }
      if (amount == null && cAmt >= 0) amount = parseMoney(r[cAmt]);
      if (!amount) continue;
      rows.push({ date, amount: round2(amount), description: [r[cDesc], cLoc >= 0 ? r[cLoc] : ''].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim(), type: cType >= 0 ? (r[cType] || '').trim() : '', ...(cBal >= 0 && parseMoney(r[cBal]) != null ? { balance: parseMoney(r[cBal]) } : {}) });
    }
  }
  // closing balance: the running balance on the latest row (statements list newest first or last — use the date order,
  // and for same-day rows the one listed first in a newest-first file)
  let closing = null;
  if (rows.some(r => r.balance != null)) {
    const withBal = rows.map((r, i) => ({ r, i })).filter(x => x.r.balance != null);
    const newestFirst = withBal.length > 1 && withBal[0].r.date > withBal[withBal.length - 1].r.date;
    const last = withBal.reduce((best, x) => !best || x.r.date > best.r.date || (x.r.date === best.r.date && (newestFirst ? x.i < best.i : x.i > best.i)) ? x : best, null);
    closing = { date: last.r.date, balance: last.r.balance };
  }
  const seen = {};
  rows = rows.map(t => { const key = `${t.date}|${t.amount}|${t.description}`; t.n = seen[key] = (seen[key] || 0) + 1; t.id = txId(t); return t; });
  return { account, file: name, closing, rows: rows.sort((a, b) => a.date.localeCompare(b.date)) };
}
const normWords = (s) => String(s || '').toLowerCase().replace(/\.(co\.uk|com|uk|net|org)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').split(' ').filter(w => w.length > 2 && !/^(ltd|limited|the|and|plc|direct|debit|payment|card|bill|uk|www|ref|dd|bgc|fpi|fpo|tfr)$/.test(w) && !/^\d+$/.test(w));
function nameScore(D, code, desc) {
  const p = payee(D, code), d = String(desc || '').toLowerCase(), words = new Set(normWords(desc));
  for (const k of p.bank || []) if (k && d.includes(String(k).toLowerCase())) return 1;
  const cand = normWords([p.name, code, (p.logo || '').replace(/\..*$/, '')].join(' '));
  if (!cand.length) return 0;
  const hit = cand.filter(w => words.has(w) || [...words].some(x => x.length > 3 && (x.startsWith(w) || w.startsWith(x)))).length;
  return hit ? Math.min(0.9, 0.5 + hit / cand.length * 0.4) : 0;
}
// Pair statement rows with planned payments: name, amount and date all count. Returns a review list.
function matchStatement(D, rows) {
  const imported = new Set(((D.bank || {}).tx || []).map(t => t.id));
  const pool = [];
  for (const k of keys(D)) for (const it of D.periods[k].items) pool.push({ k, it });
  const used = new Set(), out = [];
  for (const t of rows) {
    if (imported.has(t.id)) { out.push({ ...t, status: 'imported' }); continue; }
    const kind = t.amount < 0 ? 'out' : 'in', amt = Math.abs(t.amount);
    let best = null;
    for (const { k, it } of pool) {
      if ((it.kind === 'move' ? 'out' : it.kind) !== kind || used.has(it.id)) continue;
      const days = Math.abs((parse(t.date) - parse(it.date)) / 864e5); if (days > 10) continue;
      const ns = nameScore(D, it.payee, t.description), diff = Math.abs(amt - it.amount), rel = it.amount ? diff / it.amount : 1;
      const as = diff < 0.005 ? 1 : rel < 0.05 ? 0.8 : rel < 0.25 ? 0.5 : rel < 0.6 ? 0.2 : 0;
      if (!ns && as < 1) continue; if (!ns && days > 4) continue;
      const score = ns * 2 + as * 1.5 + (1 - days / 10) * 0.6 + (it.paid ? -0.3 : 0);
      if (!best || score > best.score) best = { k, it, score, ns, as, diff: round2(amt - it.amount) };
    }
    if (best && (best.ns || best.as === 1)) {
      used.add(best.it.id);
      out.push({ ...t, status: 'match', month: best.k, payment: { id: best.it.id, payee: best.it.payee, name: payee(D, best.it.payee).name, amount: best.it.amount, date: best.it.date, paid: !!best.it.paid },
        changed: Math.abs(best.diff) >= 0.01, diff: best.diff, confidence: best.ns >= 0.9 && best.as >= 0.8 ? 'high' : best.ns || best.as === 1 ? 'medium' : 'low' });
    } else {
      let guess = null; for (const code of Object.keys(D.payees)) { const s = nameScore(D, code, t.description); if (s >= 0.7 && (!guess || s > guess.s)) guess = { code, s }; }
      const k = Object.keys(D.periods).length ? keyForDate(D, t.date) : null;
      out.push({ ...t, status: 'unplanned', month: D.periods[k] ? k : null, guess: guess ? guess.code : null });
    }
  }
  return out;
}
// Apply a reviewed import. decisions: [{id, action: 'tick'|'add'|'skip', update_amount, payee, category}]
function applyStatement(D, rows, decisions) {
  D.bank ||= { tx: [] }; D.bank.tx ||= [];
  const byId = Object.fromEntries(rows.map(r => [r.id, r])), res = { ticked: 0, updated: 0, added: 0, skipped: 0 };
  for (const dc of decisions) {
    const r = byId[dc.id]; if (!r || r.status === 'imported') continue;
    let link = null;
    if (dc.action === 'tick' && r.payment) {
      const it = (D.periods[r.month]?.items || []).find(i => i.id === r.payment.id); if (!it) continue;
      it.paid = true; it.paidDate = r.date;
      if (dc.update_amount && Math.abs(it.amount - Math.abs(r.amount)) >= 0.01) { it.planned ??= it.amount; it.amount = Math.abs(r.amount); res.updated++; }
      const p = D.payees[it.payee]; if (p && !nameScore(D, it.payee, r.description)) { p.bank ||= []; const key = normWords(r.description).slice(0, 3).join(' '); if (key && !p.bank.includes(key)) p.bank.push(key); }
      link = it.id; res.ticked++;
    } else if (dc.action === 'add') {
      const k = keyForDate(D, r.date); if (!D.periods[k]) continue;
      let code = dc.payee && D.payees[dc.payee] ? dc.payee : null;
      if (!code) { const name = (dc.name || r.description || 'Unknown').slice(0, 40); code = codeFromName(D, name); D.payees[code] = { name, category: dc.category || 'Other', logo: '', bank: [normWords(r.description).slice(0, 3).join(' ')].filter(Boolean) }; }
      const it = { id: uid(), date: r.date, payee: code, amount: Math.abs(r.amount), kind: r.amount < 0 ? 'out' : 'in', paid: true, paidDate: r.date, note: 'From statement', unplanned: true };
      D.periods[k].items.push(it); link = it.id; res.added++;
    } else res.skipped++;
    D.bank.tx.push({ id: r.id, date: r.date, amount: r.amount, description: r.description, payment: link });
  }
  D.bank.tx.sort((a, b) => a.date.localeCompare(b.date));
  if (D.bank.tx.length > 5000) D.bank.tx = D.bank.tx.slice(-5000);
  D.bank.lastImport = today();
  return res;
}

// ---------- solar payback ----------
// entries: [{month:'YYYY-MM', generated, exported, imported?, saving?}] kWh; saving worked out from rates when not given.
// Standard tariff for a month: day-weighted average of the fetched standard variable rate (p/kWh), or null
function monthRate(S, month) {
  const R = S && S.tariff && S.tariff.rates; if (!R || !R.length || !isKey(month)) return null;
  const [y, m] = keyParts(month), n = daysIn(y, m); let tot = 0, got = 0;
  for (let d = 1; d <= n; d++) {
    const ds = `${month}-${pad(d)}`; let r = null;
    for (const x of R) if (x.from <= ds && (!x.to || ds < x.to)) r = x.rate;
    if (r == null) { const last = R[R.length - 1]; if (ds >= last.from) r = last.rate; }
    if (r != null) { tot += r; got++; }
  }
  return got ? Math.round(tot / got * 1000) / 1000 : null;
}
function solarSummary(D) {
  const S = D.solar; if (!S) return null;
  const rows = [...(S.entries || [])].sort((a, b) => a.month.localeCompare(b.month)).map(e => {
    const gen = +e.generated || 0, exp = +e.exported || 0, self = Math.max(0, gen - exp);
    const imp = +(e.import_rate ?? S.import_rate ?? 0), xr = +(e.export_rate ?? S.export_rate ?? 0);
    // Best method, when the month has it: what the house used, at the standard (price cap) rate, minus what the
    // grid actually cost after export payments. That counts the battery's cheap-rate charging too.
    const base = +(e.baseline_rate ?? monthRate(S, e.month) ?? S.baseline_rate ?? 0), full = e.consumption != null && e.import_cost != null && base > 0;
    const exportPaid = e.export_value != null ? +e.export_value : exp * xr / 100;
    const without = full ? round2(+e.consumption * base / 100) : null, actual = full ? round2(+e.import_cost - exportPaid) : null;
    const manual = e.saving != null && e.saving !== '';
    const saving = manual ? +e.saving : full ? round2(without - actual) : round2(self * imp / 100 + exp * xr / 100);
    return { month: e.month, generated: gen, exported: exp, self_used: round2(self), saving, manual, method: manual ? 'manual' : full ? 'bills' : 'solar',
      ...(full ? { consumption: +e.consumption, without_system: without, actual_cost: actual, baseline_rate: base } : {}) };
  });
  const cost = +S.cost || 0, saved = round2(sum(rows.map(r => r.saving)) + (+S.saved_before || 0));
  const recent = rows.slice(-12), exp = +S.expected_yearly || 0;
  // under a year of data: fill the missing months from the yearly estimate (so a sunny summer isn't scaled up to a whole year)
  const perYear = recent.length >= 12 || (!exp && recent.length) ? sum(recent.map(r => r.saving)) / recent.length * 12 : sum(recent.map(r => r.saving)) + (12 - recent.length) * exp / 12;
  const left = Math.max(0, cost - saved), years = perYear > 0 ? left / perYear : null;
  let payback = null; if (years != null) { const d = parse(today()); d.setMonth(d.getMonth() + Math.round(years * 12)); payback = iso(d).slice(0, 7); }
  return { cost, installed: S.installed || null, saved, left: round2(left), pct: cost ? round2(Math.min(100, saved / cost * 100)) : null, per_year: round2(perYear), payback_month: left ? payback : 'paid back',
    years_left: years != null ? Math.round(years * 10) / 10 : null, months: rows, totals: { generated: round2(sum(rows.map(r => r.generated))), exported: round2(sum(rows.map(r => r.exported))), self_used: round2(sum(rows.map(r => r.self_used))) },
    import_rate: S.import_rate ?? null, export_rate: S.export_rate ?? null, baseline_rate: S.baseline_rate ?? null, baseline_now: monthRate(S, today().slice(0, 7)) ?? S.baseline_rate ?? null, tariff: S.tariff ? { source: S.tariff.source, product: S.tariff.product, region: S.tariff.region, fetched: S.tariff.fetched } : null, synced: S.synced || null, debt: S.debt || null };
}
const t212Ticker = (s) => String(s || '').replace(/_EQ$/, '').replace(/_[A-Z]{2}$/, '').replace(/[a-z]+$/, '');

// ---------- overtime, bonuses and other extra pay ----------
// Pay before salary sacrifice = gross + sacrificed pension. Whatever isn't basic, overtime or a bonus line is "other" extra pay
// (back pay, sold holiday, allowances, a bonus the payslip reader didn't recognise).
function payBreakdown(D) {
  const slips = [...(D.payslips || [])].filter(s => s.basic > 0).sort((a, b) => a.payDate.localeCompare(b.payDate));
  if (!slips.length) return null;
  const rows = slips.map(s => {
    const pre = round2((+s.gross || 0) + (s.pensionSacrifice ? +s.pension || 0 : 0)), ot = +s.overtime || 0, bonus = +s.bonus || 0, hol = +s.holidaySold || 0;
    let extra = round2(pre - s.basic - ot - bonus - hol); if (Math.abs(extra) < 5) extra = 0;
    // take-home from overtime: taxed and NI'd at the top rate that month (pension is on basic only)
    const top = pre > monthlyUpper(s.payDate), cut = top ? 0.42 : 0.20 + niRateOn(s.payDate) / 100;
    return { id: s.id, date: s.payDate, basic: s.basic, overtime: ot, bonus, holiday_sold: hol, extra, pre, ot_net: round2(ot * (1 - cut)), note: s.note || '' };
  });
  const agg = (rs) => {
    const basic = round2(sum(rs.map(r => r.basic))), ot = round2(sum(rs.map(r => r.overtime))), bonus = round2(sum(rs.map(r => r.bonus))), holiday_sold = round2(sum(rs.map(r => r.holiday_sold))), extra = round2(sum(rs.map(r => Math.max(0, r.extra)))), pre = round2(sum(rs.map(r => r.pre)));
    return { payslips: rs.length, basic, overtime: ot, bonus, holiday_sold, extra, total: pre, overtime_net: round2(sum(rs.map(r => r.ot_net))), overtime_months: rs.filter(r => r.overtime > 0).length,
      overtime_pct_of_pay: pre ? round2(ot / pre * 100) : 0, overtime_on_top_of_basic_pct: basic ? round2(ot / basic * 100) : 0, avg_overtime_month: rs.length ? round2(ot / rs.length) : 0 };
  };
  const byYear = {}; for (const r of rows) (byYear[taxYearOf(r.date)] ||= []).push(r);
  const last12 = rows.filter(r => r.date > addDays(today(), -365));
  return {
    totals: agg(rows), last_12_months: agg(last12),
    years: Object.keys(byYear).map(Number).sort().map(y => ({ tax_year: taxYearLabel(y), start: y, complete: byYear[y].length >= 12, ...agg(byYear[y]) })),
    extras: rows.filter(r => r.bonus || r.extra >= 150).map(r => ({ id: r.id, date: r.date, bonus: r.bonus, extra: r.extra, note: r.note })),
    bonuses: rows.filter(r => r.bonus).map(r => ({ id: r.id, date: r.date, amount: r.bonus })),
    months: rows,
  };
}

// ---------- current account ----------
// The balance you last checked, moved by bills ticked off since then (and any money in or out you record), with a
// projection of what's left before payday. Setting the actual balance again resets it and logs the difference —
// usually day-to-day spending that isn't in the plan.
const fromCurrent = (D, it) => (it.from || payee(D, it.payee).from || 'current') === 'current';
function currentAccount(D, t = today()) {
  const A = D.current; if (!A || A.balance == null) return null;
  // bills older than 40 days before the check are history; anything newer that wasn't ticked when the balance was set
  // (and wasn't confirmed as gone out) is still pending, so ticking it later moves the balance
  const snap = new Set(A.paidIds || []), moves = [], since = addDays(A.date, -40);
  for (const k of keys(D)) for (const it of D.periods[k].items) {
    if (!fromCurrent(D, it)) continue;
    const sign = it.kind === 'in' ? 1 : -1;
    if (it.paid && !snap.has(it.id) && it.date >= since) moves.push({ date: it.paidDate || it.date, amount: round2(sign * it.amount), name: it.label || payee(D, it.payee).name, payee: it.payee, id: it.id, month: k });
    else if (!it.paid && snap.has(it.id)) moves.push({ date: it.date, amount: round2(-sign * it.amount), name: `${it.label || payee(D, it.payee).name} (unticked)`, payee: it.payee, id: it.id, month: k });
  }
  const planned = []; // spending/money in recorded for a future date counts once that day comes
  for (const m of A.moves || []) (m.date > t ? planned : moves).push({ date: m.date, amount: round2(m.amount), name: m.note || (m.amount < 0 ? 'Spending' : 'Money in'), manual: true, id: m.id });
  moves.sort((a, b) => a.date.localeCompare(b.date));
  const balance = round2(A.balance + sum(moves.map(m => m.amount)));
  // still to come: unpaid bills (and pay) from the current account up to and including the next payday
  const nextK = keys(D).find(k => periodStart(D, k) > t), payday = nextK ? periodStart(D, nextK) : null;
  const horizon = payday || addDays(t, 31);
  const upcoming = [];
  for (const k of keys(D)) for (const it of D.periods[k].items) {
    if (it.paid || !fromCurrent(D, it) || it.date > horizon || it.date < since) continue;
    upcoming.push({ date: it.date < t ? t : it.date, due: it.date, overdue: it.date < t, amount: round2((it.kind === 'in' ? 1 : -1) * it.amount), name: it.label || payee(D, it.payee).name, payee: it.payee, id: it.id, month: k });
  }
  for (const m of planned) if (m.date <= horizon) upcoming.push({ ...m, due: m.date, overdue: false });
  upcoming.sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount); // money in first on the same day (pay lands before that day's bills)
  let run = balance, low = { date: t, balance }, beforePay = balance;
  for (const u of upcoming) { run = round2(run + u.amount); if (payday && u.date < payday) beforePay = run; if (run < low.balance) low = { date: u.date, balance: run }; }
  const outs = upcoming.filter(u => u.amount < 0 && (!payday || u.date < payday));
  return {
    name: A.name || 'Current account', provider: A.provider || '', logo: A.logo || '', balance, checked: { date: A.date, balance: A.balance },
    since: { out: round2(-sum(moves.filter(m => m.amount < 0).map(m => m.amount))), in: round2(sum(moves.filter(m => m.amount > 0).map(m => m.amount))), moves },
    upcoming, payday, before_payday: { bills: round2(-sum(outs.map(u => u.amount))), count: outs.length, balance: round2(beforePay) },
    after_payday: round2(run), lowest: low, overdraft: +A.overdraft || 0, history: (A.history || []).slice(-12),
  };
}
// Record the real balance. alreadyPaid: ids of bills that have gone out (ticked as part of this). Returns the difference
// from what the planner expected (negative = more spent than planned).
function setCurrentBalance(D, balance, { date = today(), alreadyPaid = [], note = '' } = {}) {
  const ids = new Set(alreadyPaid);
  for (const k of keys(D)) for (const it of D.periods[k].items) if (ids.has(it.id)) { it.paid = true; it.paidDate ||= date; }
  const before = D.current && D.current.balance != null ? currentAccount(D, date) : null;
  D.current ||= {};
  const diff = before ? round2(balance - before.balance) : null;
  if (before) (D.current.history ||= []).push({ date, expected: before.balance, actual: round2(balance), diff, note });
  if ((D.current.history || []).length > 60) D.current.history = D.current.history.slice(-60);
  D.current.balance = round2(balance); D.current.date = date; D.current.moves = [];
  D.current.paidIds = keys(D).flatMap(k => D.periods[k].items.filter(it => it.paid).map(it => it.id));
  return { balance: D.current.balance, expected: before ? before.balance : null, difference: diff };
}

// ---------- contracts (phone, broadband, mortgage deals...) ----------
const addMonthsIso = (s, n) => { const d = parse(s), day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + n); d.setDate(Math.min(day, daysIn(d.getFullYear(), d.getMonth() + 1))); return iso(d); };
const CONTRACT_KINDS = { phone: 'Phone', broadband: 'Broadband', mortgage: 'Mortgage deal', energy: 'Energy tariff', insurance: 'Insurance', other: 'Other' };
// end = the last day you're tied in. Given start + months, it's the day before start + months.
function contractEnd(c) { return c.end || (c.start && +c.months ? addDays(addMonthsIso(c.start, +c.months), -1) : null); }
function contractList(D, t = today()) {
  return (D.contracts || []).map(c => {
    const end = contractEnd(c), remindDays = c.remind_days == null || c.remind_days === '' ? (c.kind === 'mortgage' ? 90 : 30) : +c.remind_days;
    const remind = end ? addDays(end, -remindDays) : null, p = c.payee ? payee(D, c.payee) : null, d = c.debt ? (D.debts || []).find(x => x.id === c.debt) : null;
    const daysLeft = end ? Math.round((parse(end) - parse(t)) / 864e5) : null;
    const total = c.start && end ? Math.max(1, (parse(end) - parse(c.start)) / 864e5) : null;
    return { id: c.id, name: c.name || (p && p.name) || (d && d.name) || 'Contract', kind: c.kind || 'other', kind_label: CONTRACT_KINDS[c.kind] || 'Other', payee: c.payee || null, debt: c.debt || null,
      logo: c.logo || (p && p.logo) || (d && d.logo) || '', start: c.start || null, end, months: c.months || null, remind_days: remindDays, remind_on: remind, note: c.note || '',
      days_left: daysLeft, months_left: daysLeft == null ? null : Math.max(0, Math.round(daysLeft / 30.44 * 10) / 10),
      pct_done: total && daysLeft != null ? Math.min(100, Math.max(0, Math.round((1 - daysLeft / total) * 100))) : null,
      status: daysLeft == null ? 'open' : daysLeft < 0 ? 'ended' : t >= remind ? 'shop-around' : 'active' };
  }).sort((a, b) => (a.end || '9999').localeCompare(b.end || '9999'));
}
// Bills in a pay period that only come round once a year (or quarterly) — for the "due this month" heads-up
function yearlyBillsIn(D, k) {
  const occasional = new Set((D.recurring || []).filter(r => r.freq !== 'monthly' && r.freq !== 'weekly' && (r.kind || 'out') === 'out').map(r => r.payee));
  return ((D.periods[k] || {}).items || []).filter(i => i.kind === 'out' && occasional.has(i.payee)).map(i => ({ id: i.id, date: i.date, name: i.label || payee(D, i.payee).name, amount: i.amount, paid: !!i.paid }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

// ---------- payday plan ----------
// On payday: keep a buffer in the current account through to the next payday, top the spending (Invest) account back
// up to its buffer, and suggest how much of what's left goes to the Cash ISA (until the emergency fund target is met)
// and the Stocks ISA — within the ISA allowance.
const PLAN_DEFAULTS = { keep_current: 1200, keep_invest: 1200, invest_min: 50, emergency_months: 6, invest_account: null, cash_isa: null, stocks_isa: null };
// Split what's left after the spending top-up between the emergency-fund account and the Stocks ISA. The emergency
// fund goes to a Cash ISA, or to a plain savings account when there's no Cash ISA (outside the ISA allowance).
function splitSavings(left, room, cash, stocks, need) {
  const cashIsIsa = !!cash && isIsa(cash);
  let toCash = 0, toStocks = 0;
  if (cash && !cashIsIsa) {
    toCash = round2(Math.min(left, need));
    toStocks = stocks ? round2(Math.max(0, Math.min(left - toCash, room))) : 0;
    if (!stocks) toCash = round2(left); // nowhere else for it: all of it into savings
  } else {
    const forIsa = round2(Math.max(0, Math.min(left, room)));
    toCash = cash ? round2(Math.min(forIsa, need)) : 0;
    toStocks = round2(forIsa - toCash);
    if (!stocks) { toCash = cash ? round2(toCash + toStocks) : 0; toStocks = 0; }
  }
  return { toCash, toStocks, overflow: round2(left - toCash - toStocks), isaUsed: round2((cashIsIsa ? toCash : 0) + toStocks) };
}
const cashSlot = (accs, S) => accs.find(a => a.id === S.cash_isa) || accs.find(a => a.type === 'cash_isa') || accs.find(a => a.type === 'savings') || null;
function paydayPlan(D, t = today()) {
  const A = D.current; if (!A || A.balance == null) return { needs: 'current_account' };
  const S = { ...PLAN_DEFAULTS, ...((D.settings || {}).plan || {}) };
  const accs = ((D.savings || {}).accounts || []);
  const invest = accs.find(a => a.id === S.invest_account) || accs.find(a => a.type === 'invest') || accs.find(a => /invest/i.test(a.name) && !isIsa(a) && !isPension(a));
  const cashIsa = cashSlot(accs, S);
  const stocksIsa = accs.find(a => a.id === S.stocks_isa) || accs.find(a => a.type === 'stocks_isa');
  // which pay period the plan is for: the one starting on the next payday, or today's if it's payday and pay isn't in yet
  const ks = keys(D);
  let k = ks.find(x => periodStart(D, x) >= t);
  const cur = ks.filter(x => periodStart(D, x) <= t).pop();
  if (cur && periodStart(D, cur) === t) k = cur;
  if (!k) return { needs: 'months' };
  const payday = periodStart(D, k), end = periodEnd(D, k);
  // run the current account forward: everything unpaid from now to the end of that period
  const ca = currentAccount(D, t);
  const items = [];
  for (const kk of ks) for (const it of D.periods[kk].items) {
    if (it.paid || !fromCurrent(D, it) || it.date > end || it.date < addDays(A.date, -40)) continue;
    if (it.plan && kk >= k) continue; // the plan's own transfers
    items.push({ date: it.date < t ? t : it.date, amount: (it.kind === 'in' ? 1 : -1) * it.amount, name: it.label || payee(D, it.payee).name, kind: it.kind });
  }
  for (const m of A.moves || []) if (m.date > t && m.date <= end) items.push({ date: m.date, amount: +m.amount, name: m.note || 'Planned' });
  items.sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount); // money in first on the same day
  let run = ca.balance, onPayday = null, low = Infinity, lowDate = payday;
  for (const x of items) {
    run += x.amount;
    if (x.date <= payday) onPayday = run;
    if (x.date >= payday && run < low) { low = run; lowDate = x.date; }
  }
  if (onPayday == null) onPayday = ca.balance;
  if (low === Infinity) { low = run; }
  low = Math.min(low, run); // the end of the period counts too
  const billsAfter = round2(-sum(items.filter(x => x.date >= payday && x.amount < 0).map(x => x.amount)));
  const spare = round2(Math.max(0, low - S.keep_current));
  // spending account: back up to its buffer
  const iv = invest ? accountValue(D, invest, t) : null;
  const investTop = iv ? round2(Math.max(+S.invest_min || 0, S.keep_invest - iv.value)) : 0;
  const toInvest = round2(Math.min(spare, investTop));
  let left = round2(spare - toInvest);
  // emergency fund target: months of the plan's average monthly spending from the current account
  const outs = ks.slice(0, 12).map(x => sum(D.periods[x].items.filter(i => i.kind === 'out' && fromCurrent(D, i)).map(i => i.amount))).filter(v => v > 0);
  const monthly = outs.length ? round2(sum(outs) / outs.length) : 0, target = round2(monthly * S.emergency_months);
  const cashHave = cashIsa ? accountValue(D, cashIsa, t).value : 0;
  const allowance = isaAllowance(D, taxYearOf(payday));
  const isaRoom = allowance.left;
  const { toCash, toStocks, overflow } = splitSavings(left, isaRoom, cashIsa, stocksIsa, Math.max(0, target - cashHave));
  return {
    payday, period_ends: end, for_month: k,
    current: { name: A.name || 'Current account', now: ca.balance, on_payday: round2(onPayday), bills_after_payday: billsAfter, lowest_before_next_payday: round2(low), lowest_on: lowDate, keep: S.keep_current, spare },
    invest: invest ? { id: invest.id, name: invest.name, value: iv.value, as_of: iv.last ? iv.last.date : null, synced: invest.sync ? invest.sync.at : null, keep: S.keep_invest, top_up: toInvest, short_by: round2(investTop - toInvest) } : null,
    emergency: { monthly_spending: monthly, months: S.emergency_months, target, cash_isa: round2(cashHave), met: cashHave >= target },
    isa: { tax_year: allowance.tax_year, left: allowance.left },
    moves: [
      ...(toInvest ? [{ to: 'invest', account: invest.id, name: invest.name, amount: toInvest }] : []),
      ...(toCash ? [{ to: 'cash_isa', account: cashIsa.id, name: cashIsa.name, amount: toCash }] : []),
      ...(toStocks ? [{ to: 'stocks_isa', account: stocksIsa.id, name: stocksIsa.name, amount: toStocks }] : []),
      ...(overflow && invest ? [{ to: 'invest', account: invest.id, name: invest.name + ' (ISA allowance used up)', amount: overflow }] : []),
    ],
    total_to_move: spare, settings: S,
  };
}
// Record the plan's moves: out of the current account, into each savings account as your own payment
function recordPlan(D, moves, date = today()) {
  if (!D.current) throw new Error('No current account');
  D.current.moves ||= [];
  const accs = ((D.savings || {}).accounts || []);
  const P = paydayPlan(D, date), planItems = P.for_month ? (D.periods[P.for_month]?.items || []).filter(i => i.plan && !i.paid) : [];
  for (const m of moves) {
    if (!(+m.amount > 0)) continue;
    const it = planItems.find(i => i.plan === m.to && !i.paid);
    if (it) { it.amount = round2(+m.amount); it.paid = true; it.paidDate = date; const a = accs.find(x => x.id === m.account); if (a && !a.sync) (a.contributions ||= []).push({ id: uid(), date, amount: round2(+m.amount), kind: 'personal', note: 'Payday plan' }); continue; }
    D.current.moves.push({ id: uid(), date, amount: round2(-m.amount), note: `To ${m.name}` });
    const a = accs.find(x => x.id === m.account);
    // synced accounts (Trading 212) pick the real deposit up themselves; others get it recorded here
    if (a && !a.sync) (a.contributions ||= []).push({ id: uid(), date, amount: round2(+m.amount), kind: 'personal', note: 'Payday plan' });
  }
  (D.settings.plan ||= {}).last_done = date;
}

// ---- Account projection: Nationwide (the current account) and the spending account (Trading 212 Invest) run forward
// bill by bill, with the payday plan's transfers worked out for every payday from the next one on. Each payday:
// spare = the lowest the current account gets before the following payday, less the buffer; the spending account is
// topped back up to its buffer (after the month's card spending, settings.plan.invest_spend); then the Cash ISA until
// the emergency fund is met, then the Stocks ISA, within each tax year's ISA allowance.
const PLAN_PAYEES = { stocks_isa: 'TOSTOCKS', cash_isa: 'TOCASH', invest: 'TOINVEST' };
function planAccounts(D) {
  const S = { ...PLAN_DEFAULTS, add_transfers: true, invest_spend: 0, ...((D.settings || {}).plan || {}) };
  const accs = ((D.savings || {}).accounts || []);
  return { S,
    invest: accs.find(a => a.id === S.invest_account) || accs.find(a => a.type === 'invest') || accs.find(a => /invest/i.test(a.name) && !isIsa(a) && !isPension(a)) || null,
    cash_isa: cashSlot(accs, S),
    stocks_isa: accs.find(a => a.id === S.stocks_isa) || accs.find(a => a.type === 'stocks_isa') || null };
}
function planPeriod(D, t) {
  const ks = keys(D);
  let k = ks.find(x => periodStart(D, x) >= t);
  const cur = ks.filter(x => periodStart(D, x) <= t).pop();
  if (cur && periodStart(D, cur) === t) k = cur;
  return k || null;
}
// Typical monthly card spending from the spending account, from what Trading 212 reports: money paid in minus the
// rise in value (less investment gains where recorded), less the bills already planned from that account. Uses the
// last 90 days of daily balances when there are at least four weeks of them; otherwise your own figure; otherwise the
// median monthly net deposit over the last three whole months (the account is topped back up to roughly what's spent).
const daysBetween = (a, b) => Math.round((parse(b) - parse(a)) / 864e5);
function investSpending(D, t = today()) {
  const { S, invest } = planAccounts(D); const manual = +S.invest_spend || 0;
  const fallback = { monthly: manual, method: 'manual', note: manual ? 'Your setting' : 'Not set' };
  if (!invest) return fallback;
  const bal = (invest.balances || []).filter(b => b.date <= t && b.date >= addDays(t, -90)).sort((a, b) => a.date.localeCompare(b.date));
  const contrib = (invest.contributions || []).filter(c => c.kind !== 'transfer');
  const billsFrom = (from, to) => { let n = 0; for (const k of keys(D)) for (const it of D.periods[k].items) if (it.kind === 'out' && !fromCurrent(D, it) && it.date > from && it.date <= to) n += +it.amount; return n; };
  if (bal.length >= 2 && daysBetween(bal[0].date, bal[bal.length - 1].date) >= 28) {
    const a = bal[0], b = bal[bal.length - 1], span = daysBetween(a.date, b.date);
    const adj = (x) => x.value - (a.pl != null && b.pl != null ? x.pl : 0);
    const paidIn = sum(contrib.filter(c => c.date > a.date && c.date <= b.date).map(c => +c.amount));
    const spent = paidIn - (adj(b) - adj(a)) - billsFrom(a.date, b.date);
    return { monthly: round2(Math.max(0, spent / span * 30.44)), method: 'balances', days: span, from: a.date, to: b.date, note: `From ${span} days of Trading 212 balances` };
  }
  if (manual) return fallback; // your own figure beats a guess from deposits alone
  const months = []; let k = t.slice(0, 7);
  for (let i = 0; i < 3; i++) { k = prevKey(k); months.push(k); }
  const dep = months.map(m => Math.max(0, sum(contrib.filter(c => c.date.slice(0, 7) === m && c.kind === 'personal').map(c => +c.amount)))); // net of withdrawals
  if (dep.filter(v => v > 0).length >= 2) {
    const sorted = [...dep].sort((x, y) => x - y), med = sorted[1];
    const bills = billsFrom(`${months[2]}-00`, `${months[0]}-31`) / 3;
    return { monthly: round2(Math.max(0, med - bills)), method: 'deposits', months: months.reverse(), deposits: dep.reverse(), note: 'Median monthly deposit over the last three months' };
  }
  return fallback;
}
function projectAccounts(D, t = today()) {
  const A = D.current; if (!A || A.balance == null) return null;
  const { S, invest, cash_isa, stocks_isa } = planAccounts(D), ks = keys(D), k0 = planPeriod(D, t), spend = investSpending(D, t);
  const ca = currentAccount(D, t), since = addDays(A.date, -40);
  const ev = [], iev = [];
  for (const k of ks) for (const it of D.periods[k].items) {
    if (it.paid || it.date < since) continue;
    const amt = round2((it.kind === 'in' ? 1 : -1) * it.amount), date = it.date < t ? t : it.date;
    if (fromCurrent(D, it)) { if (it.plan && k0 && k >= k0) continue; ev.push({ date, amt, id: it.id, in: it.kind === 'in' }); }
    else iev.push({ date, amt, id: it.id });
  }
  for (const m of A.moves || []) if (m.date > t) ev.push({ date: m.date, amt: round2(+m.amount), in: +m.amount > 0 });
  const order = (a, b) => a.date.localeCompare(b.date) || (b.in ? 1 : 0) - (a.in ? 1 : 0) || b.amt - a.amt;
  ev.sort(order); iev.sort(order);
  const balances = {}, transfers = {};
  let run = ca.balance, ei = 0, ii = 0;
  let iv = invest ? accountValue(D, invest, t).value : null;
  let cash = cash_isa ? accountValue(D, cash_isa, t).value : 0;
  const dest = { invest: iv, cash_isa: cash_isa ? cash : null, stocks_isa: stocks_isa ? accountValue(D, stocks_isa, t).value : null };
  const destName = { invest: invest && invest.name, cash_isa: cash_isa && cash_isa.name, stocks_isa: stocks_isa && stocks_isa.name };
  const outs = ks.slice(0, 12).map(x => sum(D.periods[x].items.filter(i => i.kind === 'out' && fromCurrent(D, i)).map(i => i.amount))).filter(v => v > 0);
  const target = round2((outs.length ? sum(outs) / outs.length : 0) * S.emergency_months);
  const used = {};
  const cur = (e) => { run = round2(run + e.amt); if (e.id) balances[e.id] = { acct: 'current', after: run }; };
  const inv = (until) => { while (ii < iev.length && iev[ii].date < until) { const e = iev[ii++]; if (iv != null) { iv = round2(iv + e.amt); balances[e.id] = { acct: 'invest', after: iv }; } } };
  if (k0) for (const k of ks.filter(x => x >= k0)) {
    const pd = periodStart(D, k), end = periodEnd(D, k);
    while (ei < ev.length && ev[ei].date < pd) cur(ev[ei++]);
    inv(pd);
    const pe = []; while (ei < ev.length && ev[ei].date <= end) pe.push(ev[ei++]);
    let r = run, low = run;
    for (const e of pe) { r += e.amt; if (r < low) low = r; }
    // payday money in lands first; take the period's lowest point after it
    const inFirst = pe.filter(e => e.date === pd && e.in), rest = pe.filter(e => !(e.date === pd && e.in));
    { let r2 = run + sum(inFirst.map(e => e.amt)); low = r2; for (const e of rest) { r2 += e.amt; if (r2 < low) low = r2; } }
    const items = D.periods[k].items, fixed = items.some(i => i.plan && i.paid);
    let T;
    if (fixed) {
      T = { fixed: true }; for (const kind of Object.keys(PLAN_PAYEES)) { const it = items.find(i => i.plan === kind && !i.paid); if (it) T[kind] = it.amount; }
    } else {
      const spare = round2(Math.max(0, low - S.keep_current));
      if (iv != null && k !== k0) iv = round2(iv - spend.monthly); // last month's card spending
      const toInvest = iv != null ? round2(Math.min(spare, Math.max(+S.invest_min || 0, S.keep_invest - iv))) : 0;
      let left = round2(spare - toInvest);
      const ty = taxYearOf(pd); if (used[ty] == null) used[ty] = 0;
      const { toCash, toStocks, overflow, isaUsed } = splitSavings(left, isaAllowance(D, ty).left - used[ty], cash_isa, stocks_isa, Math.max(0, target - cash));
      used[ty] = round2(used[ty] + isaUsed); cash = round2(cash + toCash);
      T = { spare, low: round2(low), invest: invest ? round2(toInvest + overflow) : 0, cash_isa: toCash, stocks_isa: toStocks };
    }
    transfers[k] = T;
    // run the period: pay in, transfers, then the bills
    // payday: money in, that day's bills, then the transfers; then the rest of the period
    for (const e of inFirst) cur(e);
    for (const e of rest.filter(e => e.date <= pd)) cur(e);
    for (const kind of ['invest', 'cash_isa', 'stocks_isa']) if (T[kind] > 0) {
      run = round2(run - T[kind]);
      if (kind === 'invest' && iv != null) iv = round2(iv + T[kind]);
      if (kind === 'invest') dest.invest = iv; else if (dest[kind] != null) dest[kind] = round2(dest[kind] + T[kind]);
      balances[`plan:${k}:${kind}`] = { acct: 'current', after: run, to: dest[kind] != null ? { name: destName[kind], acct: kind, after: dest[kind] } : null };
    }
    for (const e of rest.filter(e => e.date > pd)) cur(e);
    inv(addDays(end, 1));
  }
  while (ei < ev.length) cur(ev[ei++]);
  inv('9999-12-31');
  return { k0, balances, transfers, card_spending: spend, accounts: { current: A.name || 'Current account', invest: invest ? invest.name : null }, settings: S };
}
// Keep a transfer payment on each payday for the plan's amounts (Stocks ISA, Cash ISA, spending account top-up).
// Paid ones are left as they are; amounts of zero remove the unpaid payment.
function applyPlanTransfers(D, t = today()) {
  const P = projectAccounts(D, t); if (!P) return [];
  const { S, ...acc } = planAccounts(D), changed = [];
  for (const k of keys(D)) {
    if (!P.k0 || k < P.k0) continue;
    const T = S.add_transfers ? P.transfers[k] : {}, items = D.periods[k].items;
    if (T && T.fixed) continue;
    for (const kind of Object.keys(PLAN_PAYEES)) {
      const a = acc[kind], amt = round2((T && T[kind]) || 0); let it = items.find(i => i.plan === kind);
      if (it && it.paid) continue;
      if (amt > 0.004 && a) {
        const code = PLAN_PAYEES[kind];
        D.payees[code] ||= { name: a.name, category: 'Savings', logo: /212/.test(`${a.provider || ''} ${a.name}`) ? 'trading212.com' : '' };
        if (!it) { it = { id: uid(), date: periodStart(D, k), payee: code, amount: amt, kind: 'move', plan: kind, paid: false, note: '' }; items.push(it); changed.push({ k, kind, amount: amt }); }
        else if (Math.abs(it.amount - amt) > 0.004 || it.date !== periodStart(D, k)) { it.amount = amt; it.date = periodStart(D, k); changed.push({ k, kind, amount: amt }); }
      } else if (it) { D.periods[k].items = D.periods[k].items.filter(x => x !== it); changed.push({ k, kind, amount: 0 }); }
    }
  }
  return changed;
}

// ---- Energy bill estimate from Home Assistant (Octopus Energy integration cost sensors)
// D.energy.days holds each day's cost in £: [electricity incl. standing charge, gas incl. standing charge, export earned].
// The bill paid on a date covers the last whole statement period that ended before it (statement periods start on
// statement_day each month — 1 means calendar months). An unfinished period is what's been used so far plus the
// remaining days at the last fortnight's daily average; a period that hasn't started uses the same dates last year.
const ENERGY_DEFAULTS = { payee: 'ENERGY', statement_day: 1, net_export: true, auto: true };
const energySettings = (D) => ({ ...ENERGY_DEFAULTS, ...((D.energy && D.energy.settings) || {}) });
function statementWindow(date, sday) {
  const [y, m, d] = date.split('-').map(Number);
  const mk = (yy, mm) => { while (mm < 1) { mm += 12; yy--; } while (mm > 12) { mm -= 12; yy++; } return `${yy}-${pad(mm)}-${pad(Math.min(sday, daysIn(yy, mm)))}`; };
  // latest period start on or before the date is when the current statement began; the bill covers the one before it
  const curStart = d >= Math.min(sday, daysIn(y, m)) ? mk(y, m) : mk(y, m - 1);
  const [cy, cm] = curStart.split('-').map(Number);
  return { from: mk(cy, cm - 1), to: addDays(curStart, -1) };
}
function energyDayList(from, to) { const out = []; for (let d = from; d <= to; d = addDays(d, 1)) out.push(d); return out; }
function energyRecent(days, upto, n = 14) {
  const ds = Object.keys(days).filter(d => d < upto && days[d] && days[d][0] != null && days[d][1] != null).sort().slice(-n);
  if (!ds.length) return null;
  const avg = (j) => sum(ds.map(d => +(days[d][j] || 0))) / ds.length;
  return { e: avg(0), g: avg(1), x: avg(2), days: ds.length };
}
function energyEstimate(D, from, to) {
  const E = D.energy || {}, days = E.days || {}, S = energySettings(D), t = today();
  const all = energyDayList(from, to), n = all.length;
  const known = all.filter(d => days[d] && days[d][0] != null && days[d][1] != null);
  let e = sum(known.map(d => +days[d][0] || 0)), g = sum(known.map(d => +(days[d][1] || 0))), x = sum(known.map(d => +(days[d][2] || 0)));
  const missing = n - known.length;
  let method = missing ? null : 'actual', basis = null;
  if (missing) {
    if (from > t) {
      // not started: the same dates a year earlier (or two), if Home Assistant has most of them
      for (const yrs of [1, 2]) {
        const shift = (d) => `${+d.slice(0, 4) - yrs}${d.slice(4)}`;
        const prev = all.map(shift).filter(d => days[d] && days[d][0] != null && days[d][1] != null);
        if (prev.length >= n * 0.8) {
          const f = n / prev.length;
          e = sum(prev.map(d => +days[d][0] || 0)) * f; g = sum(prev.map(d => +(days[d][1] || 0))) * f; x = sum(prev.map(d => +(days[d][2] || 0))) * f;
          method = 'last_year'; basis = `${shift(from)} to ${shift(to)}`; break;
        }
      }
    }
    if (!method) {
      const r = energyRecent(days, t);
      if (!r && !known.length) return null;
      if (r) { e += r.e * missing; g += r.g * missing; x += r.x * missing; }
      method = known.length ? 'so_far_plus_recent' : 'recent_average'; basis = r ? `last ${r.days} days’ average` : null;
    }
  }
  const total = e + g - (S.net_export ? x : 0);
  return { from, to, days: n, known_days: known.length, method, basis, electricity: round2(e), gas: round2(g), export: round2(x), net_export: !!S.net_export, total: round2(Math.max(0, total)) };
}
// The estimate for one payment (its date decides the statement period)
function energyForItem(D, it) { const S = energySettings(D); const w = statementWindow(it.date, Math.max(1, Math.min(28, +S.statement_day || 1))); return energyEstimate(D, w.from, w.to); }
// Set every unpaid energy-bill payment from 40 days ago onwards to its estimate, unless you've typed your own amount
function applyEnergyEstimates(D) {
  const S = energySettings(D), out = [];
  if (!D.energy || !D.energy.days || !Object.keys(D.energy.days).length) return out;
  const since = addDays(today(), -40);
  for (const k of keys(D)) for (const it of D.periods[k].items) {
    if (it.payee !== S.payee || it.kind !== 'out' || it.date < since) continue;
    const est = energyForItem(D, it); if (!est) continue;
    const prev = it.amount;
    it.est = { from: est.from, to: est.to, total: est.total, electricity: est.electricity, gas: est.gas, export: est.export, net_export: est.net_export, method: est.method, known_days: est.known_days, days: est.days, at: today() };
    if (!it.paid && !it.manual && S.auto) it.amount = est.total;
    if (Math.abs(prev - it.amount) > 0.004) out.push({ month: k, id: it.id, date: it.date, was: prev, now: it.amount });
  }
  return out;
}

return {
  MONTHS, recurringAmount, pad, iso, parse, today, daysIn, keyParts, nextKey, prevKey, keyLabel, sum, round2, uid, isKey, isDate,
  defaultPayday, isWorkingDay, bankHolidays, setHolidays, easterSunday, periodStart, periodEnd, keys, yearKeys, currentKey, defaultYear, keyForDate,
  payee, findPayee, codeFromName, periodTotals, WORKDAY_RULES, workdayRule, shiftWorking, recurringDue, recurringFor, redateRecurring, pruneRecurring, perYearCount, WEEKDAYS, fillFromRecurring, simulateDebt, debtAfterPayment, debtInfo, debtProjection, interestFree, debtProgress, calcPay,
  BASE_RATE_FALLBACK, mergeBaseRates, baseRateOn, rateOn, paymentOn, rateSchedule, dateLabel, addDays,
  taxYearOf, taxYearLabel, SLIP_FIELDS, PAY_FREQ, slipsPerYear, linesFromItems, parsePayslip, parsePayslipItems, formPayslipLines, parsePayslipForm, phrasesFromItems, parseCsv, payslipsFromCsv, guessSacrifice, earningsHistory, normaliseSlip, applyPayslip, unlinkPayslip, payslipYear,
  SAVINGS_TYPES, PENSION_TYPES, ISA_TYPES, ASSET_TYPES, isAsset, ISA_ALLOWANCE, LISA_ALLOWANCE, niRateOn, isPension, isIsa, growthOf, reliefAtSource, slipPensionSaving, pensionStats, payslipContribs, landedContribs, accountValue, assetCosts, observedRate, isaAllowance, pensionPaidIn, savingsSummary,
  overpayWhatIf, monthsBetween, STATE_PENSION_FULL, LUMP_SUM_ALLOWANCE, retirementDefaults, retirementProjection,
  parseMoney, parseDateAny, parseStatement, matchStatement, applyStatement, nameScore, normWords, solarSummary, monthRate, t212Ticker, payBreakdown, fromCurrent, currentAccount, setCurrentBalance, addMonthsIso, CONTRACT_KINDS, contractEnd, contractList, yearlyBillsIn, PLAN_DEFAULTS, paydayPlan, recordPlan,
  PLAN_PAYEES, planAccounts, investSpending, projectAccounts, applyPlanTransfers,
  ENERGY_DEFAULTS, energySettings, statementWindow, energyEstimate, energyForItem, applyEnergyEstimates,
};
});
