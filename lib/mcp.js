'use strict';
// MCP (Model Context Protocol) server: JSON-RPC over Streamable HTTP, JSON responses.
const C = require('./core');

const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const CATEGORIES = ['Income', 'Housing', 'Utilities', 'Home', 'Insurance', 'Car', 'Entertainment', 'Subscriptions', 'Food', 'Debt', 'Savings', 'Other'];

const INSTRUCTIONS = `This is the user's personal UK household budget planner (amounts in GBP).
- Months are PAY PERIODS keyed "YYYY-MM": each runs from that month's payday to the day before the next payday. A bill dated 5 Jan can belong to the December period.
- Each payment has a payee code (e.g. MORT, CTAX, G&E). Payees have a display name, category and an optional logo domain.
- Recurring bills are templates used to fill new months; editing one does not change existing months unless apply_to_future is true.
- Debts are projected with interest; ticking off (paid=true) payments to a debt's linked payee reduces its balance.
- Read before you write: use get_month / search_payments to find item ids. Confirm with the user before deleting anything or making bulk changes.
- Savings: get_savings / update_balance / add_contribution. A workplace pension can be estimated from payslip contributions (from_payslips) with an assumed growth rate; ask the user for fresh balances now and then.
- Current account: get_current_account shows the balance and what's left before payday; set_current_balance when the user tells you their real balance.
- Profiles: the planner can hold separate budgets for different people (list_profiles). Every tool takes an optional profile (name or id); leave it out for the main profile. Use the right profile when the user talks about someone else's bills.
- Energy bill: get_energy_estimate gives the Octopus bill estimate from Home Assistant (electricity + gas − export) for each energy payment; set_energy_bill changes how it works.
- Salary payments are "estimated" until verified by a payslip. When the user shares a payslip (PDF or photo), read the figures, show them to the user, then call record_payslip; it links net pay to that month's salary and marks it verified.
- The web app shows changes within ~20 seconds.`;

const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const num = (description, extra = {}) => ({ type: 'number', description, ...extra });
const bool = (description) => ({ type: 'boolean', description });
const monthKey = str('Pay period, "YYYY-MM"', { pattern: '^\\d{4}-\\d{2}$' });
const obj = (properties, required = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}) });

function itemOut(D, it) {
  const p = C.payee(D, it.payee);
  return { id: it.id, date: it.date, payee: it.payee, name: it.label || p.name, category: p.category, amount: it.amount, kind: it.kind, paid: !!it.paid, note: it.note || undefined, estimate: it.est ? { usage: `${it.est.from} to ${it.est.to}`, total: it.est.total, electricity: it.est.electricity, gas: it.est.gas, export: it.est.export, method: it.est.method, auto: !it.manual } : undefined, debt_balance_after: (() => { const a = C.debtAfterPayment(D, it, C.mergeBaseRates(C.BASE_RATE_FALLBACK, D.baseRates)); return a ? (a.already_cleared ? `${a.name} already paid off on ${a.already_cleared}` : a.balance_after) : undefined; })() };
}
function monthOut(D, k) {
  const p = D.periods[k];
  return {
    month: k, label: C.keyLabel(k), payday: C.periodStart(D, k), period_ends: C.periodEnd(D, k), ...C.periodTotals(D, k),
    to_savings: C.round2(C.sum(p.items.filter(i => i.kind === 'move').map(i => i.amount))),
    items: (() => { let P = null; try { P = C.projectAccounts(D); } catch {} return [...p.items].sort((a, b) => a.date.localeCompare(b.date)).map(i => {
      const o = itemOut(D, i), b = P && !i.paid ? P.balances[i.plan ? `plan:${k}:${i.plan}` : i.id] : null;
      if (i.plan) o.payday_plan = i.plan;
      if (b) o.estimated_balance_after = { account: b.acct === 'invest' ? P.accounts.invest : P.accounts.current, balance: b.after };
      if (b && b.to) o.estimated_destination_after = { account: b.to.name, balance: b.to.after };
      return o; }); })(),
  };
}
function needMonth(D, k) {
  if (!C.isKey(k)) throw new Error(`month must look like "2027-03", got ${JSON.stringify(k)}`);
  if (!D.periods[k]) throw new Error(`No ${C.keyLabel(k)} in the planner. Existing: ${C.keys(D).join(', ')}. Use create_month to add one.`);
  return D.periods[k];
}
function needItem(D, k, id) {
  const it = needMonth(D, k).items.find(i => i.id === id);
  if (!it) throw new Error(`No payment with id ${id} in ${k}. Call get_month to see ids.`);
  return it;
}
function resolvePayee(D, q, { create = false, category, logo, kind } = {}) {
  let code = C.findPayee(D, q);
  if (!code) {
    if (!create) throw new Error(`Unknown payee "${q}". Known: ${Object.entries(D.payees).map(([c, p]) => `${p.name} (${c})`).join(', ')}`);
    code = C.codeFromName(D, q);
    D.payees[code] = { name: String(q).trim(), category: category || (kind === 'in' ? 'Income' : 'Other'), logo: cleanLogo(logo) };
  }
  return code;
}
function cleanLogo(raw) {
  raw = String(raw || '').trim();
  if (/^https:\/\//i.test(raw) && /\.(png|jpe?g|svg|webp|ico|gif)(\?|$)/i.test(raw)) return raw;
  return raw.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/.*$/, '').toLowerCase();
}
const checkAmount = (a) => { if (typeof a !== 'number' || !isFinite(a) || a < 0) throw new Error('amount must be a positive number'); return C.round2(a); };
const checkDay = (d) => {
  if (d === 'payday' || d === 'last') return d;
  const n = Number(d); if (Number.isInteger(n) && n >= 1 && n <= 31) return n;
  throw new Error('day must be "payday", "last" or 1-31');
};

function tools({ read, mutate, baseInfo, t212, solarHA, profiles }) {
  const curP = () => (profiles ? profiles.current() : undefined);
  const base = (D) => baseInfo(D).series;
  return [
    {
      name: 'get_summary', title: 'Year summary',
      description: 'Overview of a year: totals in/out/left over, each month\'s totals, spending by category, debt totals and the next unpaid payments. Start here.',
      inputSchema: obj({ year: num('Calendar year, e.g. 2027. Defaults to the current planning year.') }),
      annotations: { readOnlyHint: true },
      run: async ({ year }) => {
        const D = (await read()).data, y = year || C.defaultYear(D), ks = C.yearKeys(D, y), t = C.today();
        const months = ks.map(k => ({ month: k, label: C.keyLabel(k), payday: C.periodStart(D, k), ...C.periodTotals(D, k) }));
        const cats = {};
        for (const k of ks) for (const i of D.periods[k].items) if (i.kind === 'out') { const c = C.payee(D, i.payee).category || 'Other'; cats[c] = C.round2((cats[c] || 0) + i.amount); }
        const debts = D.debts.map(d => C.debtInfo(D, d, y, base(D)));
        const upcoming = C.keys(D).flatMap(k => D.periods[k].items.map(i => ({ ...itemOut(D, i), month: k }))).filter(i => i.kind === 'out' && !i.paid && i.date >= t).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 10);
        return {
          today: t, year: y, current_pay_period: C.currentKey(D), available_months: C.keys(D),
          totals: { money_in: C.round2(C.sum(months.map(m => m.money_in))), money_out: C.round2(C.sum(months.map(m => m.money_out))), left_over: C.round2(C.sum(months.map(m => m.left_over))), paid_so_far: C.round2(C.sum(months.map(m => m.paid_so_far))) },
          months, spending_by_category: cats,
          debt: { owed_now: C.round2(C.sum(debts.map(d => d.balance_today))), [`owed_end_of_${y}`]: C.round2(C.sum(debts.map(d => d[`balance_end_of_${y}`]))) },
          next_unpaid: upcoming,
        };
      },
    },
    {
      name: 'get_month', title: 'Get a month',
      description: 'All payments in one pay period with their ids, plus totals.',
      inputSchema: obj({ month: { ...monthKey, description: 'Pay period "YYYY-MM". Defaults to the current one.' } }),
      annotations: { readOnlyHint: true },
      run: async ({ month }) => { const D = (await read()).data, k = month || C.currentKey(D); needMonth(D, k); return monthOut(D, k); },
    },
    {
      name: 'search_payments', title: 'Search payments',
      description: 'Find payments across all months by payee, date range, paid status or kind. Good for "when is car insurance due?" or "what\'s still unpaid?".',
      inputSchema: obj({ payee: str('Payee code or name (partial ok)'), from: str('Earliest date YYYY-MM-DD'), to: str('Latest date YYYY-MM-DD'), unpaid_only: bool('Only items not yet paid/received'), kind: { type: 'string', enum: ['in', 'out'] } }),
      annotations: { readOnlyHint: true },
      run: async ({ payee, from, to, unpaid_only, kind }) => {
        const D = (await read()).data, code = payee ? resolvePayee(D, payee) : null;
        const res = C.keys(D).flatMap(k => D.periods[k].items.map(i => ({ ...itemOut(D, i), month: k })))
          .filter(i => (!code || i.payee === code) && (!from || i.date >= from) && (!to || i.date <= to) && (!unpaid_only || !i.paid) && (!kind || i.kind === kind))
          .sort((a, b) => a.date.localeCompare(b.date));
        return { count: res.length, total: C.round2(C.sum(res.map(i => i.amount))), payments: res.slice(0, 200) };
      },
    },
    {
      name: 'add_payment', title: 'Add a payment',
      description: 'Add a one-off payment or income to a pay period. If month is omitted it is worked out from the date. New payee names are created automatically.',
      inputSchema: obj({
        payee: str('Payee code or name, e.g. "CTAX", "Council Tax" or a new name like "Dentist"'), amount: num('Amount in GBP', { minimum: 0 }),
        date: str('YYYY-MM-DD. Defaults to the period\'s payday'), month: monthKey, kind: { type: 'string', enum: ['in', 'out'], description: 'out = money out (default), in = money in' },
        paid: bool('Already paid/received (default false)'), note: str('Optional note'),
        category: { type: 'string', enum: CATEGORIES, description: 'Only used when creating a new payee' }, logo: str('Company website for the logo, only used for a new payee'),
      }, ['payee', 'amount']),
      run: ({ payee, amount, date, month, kind = 'out', paid = false, note = '', category, logo }) => mutate((D) => {
        if (date && !C.isDate(date)) throw new Error('date must be YYYY-MM-DD');
        const k = month || (date ? C.keyForDate(D, date) : C.currentKey(D));
        const p = needMonth(D, k);
        const code = resolvePayee(D, payee, { create: true, category, logo, kind });
        const it = { id: C.uid(), date: date || C.periodStart(D, k), payee: code, amount: checkAmount(amount), kind, paid: !!paid, note };
        p.items.push(it);
        return { added: itemOut(D, it), month: k, month_totals: C.periodTotals(D, k) };
      }),
    },
    {
      name: 'update_payment', title: 'Update a payment',
      description: 'Change a payment\'s amount, date, paid status, note, payee or kind. Get its id from get_month or search_payments.',
      inputSchema: obj({ month: monthKey, id: str('Payment id'), amount: num('New amount', { minimum: 0 }), date: str('New date YYYY-MM-DD'), paid: bool('Paid / received'), note: str('Note'), payee: str('Payee code or name'), kind: { type: 'string', enum: ['in', 'out'] } }, ['month', 'id']),
      run: ({ month, id, amount, date, paid, note, payee, kind }) => mutate((D) => {
        const it = needItem(D, month, id);
        if (amount !== undefined) { it.amount = checkAmount(amount); if (it.est) it.manual = true; }
        if (date !== undefined) { if (!C.isDate(date)) throw new Error('date must be YYYY-MM-DD'); it.date = date; }
        if (paid !== undefined) it.paid = !!paid;
        if (note !== undefined) it.note = note;
        if (payee !== undefined) it.payee = resolvePayee(D, payee);
        if (kind !== undefined) it.kind = kind;
        return { updated: itemOut(D, it), month_totals: C.periodTotals(D, month) };
      }),
    },
    {
      name: 'mark_paid', title: 'Tick payments off',
      description: 'Mark payments in a month as paid (or unpaid). Choose specific ids, every item for one payee, or all items in the month.',
      inputSchema: obj({ month: monthKey, ids: { type: 'array', items: { type: 'string' }, description: 'Specific payment ids' }, payee: str('All items for this payee'), all: bool('Every item in the month'), paid: bool('true = paid (default), false = unpaid') }, ['month']),
      run: ({ month, ids, payee, all, paid = true }) => mutate((D) => {
        const p = needMonth(D, month);
        const code = payee ? resolvePayee(D, payee) : null;
        if (!ids?.length && !code && !all) throw new Error('Give ids, payee, or all=true');
        const hit = p.items.filter(i => all || ids?.includes(i.id) || (code && i.payee === code));
        hit.forEach(i => { i.paid = !!paid; });
        return { changed: hit.map(i => itemOut(D, i)), month_totals: C.periodTotals(D, month) };
      }),
    },
    {
      name: 'delete_payment', title: 'Delete a payment',
      description: 'Remove one payment from a month. Confirm with the user first.',
      inputSchema: obj({ month: monthKey, id: str('Payment id') }, ['month', 'id']),
      annotations: { destructiveHint: true },
      run: ({ month, id }) => mutate((D) => {
        const it = needItem(D, month, id), p = D.periods[month];
        p.items = p.items.filter(i => i !== it);
        return { deleted: itemOut(D, it), month_totals: C.periodTotals(D, month) };
      }),
    },
    {
      name: 'create_month', title: 'Create the next month',
      description: 'Add a new pay period and fill it from the recurring bills. Defaults to the month after the last one.',
      inputSchema: obj({ month: monthKey, payday: str('Payday YYYY-MM-DD (defaults to the usual payday, moved before weekends)') }),
      run: ({ month, payday }) => mutate((D) => {
        const k = month || C.nextKey(C.keys(D).pop());
        if (!C.isKey(k)) throw new Error('month must be YYYY-MM');
        if (D.periods[k]) throw new Error(`${C.keyLabel(k)} already exists`);
        if (payday && !C.isDate(payday)) throw new Error('payday must be YYYY-MM-DD');
        D.periods[k] = { payday: payday || C.defaultPayday(D, k), items: [] };
        C.fillFromRecurring(D, k);
        D.periods = Object.fromEntries(Object.entries(D.periods).sort(([a], [b]) => a.localeCompare(b)));
        return { created: monthOut(D, k) };
      }),
    },
    {
      name: 'set_payday', title: 'Change a payday',
      description: 'Change the payday (start date) of a pay period.',
      inputSchema: obj({ month: monthKey, payday: str('YYYY-MM-DD') }, ['month', 'payday']),
      run: ({ month, payday }) => mutate((D) => { const p = needMonth(D, month); if (!C.isDate(payday)) throw new Error('payday must be YYYY-MM-DD'); p.payday = payday; return { month, payday, period_ends: C.periodEnd(D, month) }; }),
    },
    {
      name: 'list_bills', title: 'Recurring bills & payees',
      description: 'All recurring bill/income templates (with yearly cost) and every payee with its code, category and logo.',
      inputSchema: obj({}),
      annotations: { readOnlyHint: true },
      run: async () => {
        const D = (await read()).data;
        const per = (r) => r.amount * C.perYearCount(r);
        const bills = D.recurring.map(r => ({ id: r.id, payee: r.payee, name: C.payee(D, r.payee).name, amount: r.amount, kind: r.kind || 'out', ...(r.freq === 'weekly' ? { weekday: C.WEEKDAYS[r.weekday ?? 4] } : {}), frequency: r.freq, day: r.day, months: r.freq === 'monthly' ? undefined : (r.months || []).map(m => C.MONTHS[m - 1]), per_year: C.round2(per(r)) }));
        return { recurring: bills, yearly_bill_cost: C.round2(C.sum(bills.filter(b => b.kind === 'out').map(b => b.per_year))), payees: D.payees, usual_payday: D.settings.payday };
      },
    },
    {
      name: 'set_recurring_bill', title: 'Add or change a recurring bill',
      description: 'Create or update a recurring bill/income template. If id is omitted and the payee already has a recurring entry of the same kind, that one is updated. Set apply_to_future to also change unpaid payments from the current month on (or add the new bill to existing future months).',
      inputSchema: obj({
        id: str('Recurring bill id (from list_bills)'), payee: str('Payee code or name (new names are created)'), amount: num('Amount in GBP', { minimum: 0 }),
        frequency: { type: 'string', enum: ['weekly', 'monthly', 'quarterly', 'annual'] }, weekday: { type: 'string', enum: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'], description: 'For weekly bills: the day of the week it goes out (default thursday)' }, day: { type: 'string', description: '"payday", "last", or a day of the month "1"-"31"' },
        months: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 12 }, description: 'For quarterly/annual: which months (1-12) it is due' },
        kind: { type: 'string', enum: ['in', 'out'] }, apply_to_future: bool('Also update/add future unpaid payments'),
        working_day: { type: 'string', enum: ['next', 'prev', 'none'], description: 'When the day falls on a weekend or UK bank holiday: next working day (default for bills), working day before (default for income), or none (always that date, e.g. a mortgage). Unpaid payments are re-dated straight away.' },
        category: { type: 'string', enum: CATEGORIES }, logo: str('Company website for the logo'),
        price_changes: { type: 'array', description: 'Dated price changes (replaces the list), e.g. [{"from":"2027-04-01","amount":34.79}]. amount is the price before the first change.', items: obj({ from: str('YYYY-MM-DD'), amount: num('New price') }) },
      }),
      run: (a) => mutate((D) => {
        let r = a.id ? D.recurring.find(x => x.id === a.id) : null;
        if (a.id && !r) throw new Error(`No recurring bill ${a.id}`);
        const kind = a.kind || r?.kind || 'out';
        const code = a.payee ? resolvePayee(D, a.payee, { create: true, category: a.category, logo: a.logo, kind }) : r?.payee;
        if (!code) throw new Error('payee is required for a new bill');
        if (!r) r = D.recurring.find(x => x.payee === code && (x.kind || 'out') === kind);
        const isNew = !r, oldPayee = r?.payee, before = r ? JSON.parse(JSON.stringify(r)) : null;
        if (isNew) {
          if (a.amount === undefined || !a.frequency) throw new Error('A new bill needs amount and frequency');
          r = { id: C.uid(), payee: code, amount: 0, freq: 'monthly', day: 'payday', months: [], kind };
          D.recurring.push(r);
        }
        r.payee = code; r.kind = kind;
        if (a.amount !== undefined) r.amount = checkAmount(a.amount);
        if (typeof a.price_changes === 'string') { try { a.price_changes = JSON.parse(a.price_changes); } catch { throw new Error('price_changes must be a list like [{"from":"2027-04-01","amount":34.79}]'); } }
        if (Array.isArray(a.price_changes)) { r.prices = a.price_changes.filter(p => C.isDate(p.from)).map(p => ({ from: p.from, amount: checkAmount(p.amount) })).sort((x, y) => x.from.localeCompare(y.from)); if (!r.prices.length) delete r.prices; }
        if (a.frequency) r.freq = a.frequency;
        if (a.weekday) { const w = C.WEEKDAYS.findIndex(x => x.toLowerCase() === String(a.weekday).toLowerCase()); if (w < 0) throw new Error('weekday must be monday–sunday'); r.weekday = w; }
        if (r.freq === 'weekly') { r.months = []; if (r.weekday == null) r.weekday = 4; } else delete r.weekday;
        if (a.day !== undefined) r.day = checkDay(a.day);
        if (a.months) r.months = [...new Set(a.months)].sort((x, y) => x - y);
        if (r.freq === 'monthly' || r.freq === 'weekly') r.months = [];
        else if (!r.months.length) throw new Error('quarterly/annual bills need months');
        let redated = null, removed = null;
        if (a.working_day) { if (a.working_day === (r.kind === 'in' ? 'prev' : 'next')) delete r.workday; else r.workday = a.working_day; redated = C.redateRecurring(D).filter(m => m.payee === r.payee); }
        if (a.category) D.payees[code].category = a.category;
        if (a.logo) D.payees[code].logo = cleanLogo(a.logo);
        const touched = [];
        if (a.apply_to_future) {
          for (const k of C.keys(D).filter(k => k >= C.currentKey(D))) {
            if (isNew) { const add = C.recurringFor(D, k, r).filter(i => !D.periods[k].items.some(x => x.payee === code && x.kind === kind)); D.periods[k].items.push(...add); if (add.length) touched.push(k); }
            else for (const it of D.periods[k].items) if (it.payee === oldPayee && it.kind === kind && !it.paid) { it.payee = code; it.amount = C.recurringAmount(r, it.date); touched.push(k); }
          }
          if (!isNew) { const m = C.redateRecurring(D, C.currentKey(D), { [code]: before }).filter(x => x.payee === code); if (m.length) redated = [...(redated || []), ...m]; }
          if (!isNew && (before.freq === 'weekly' || r.freq === 'weekly') && (before.freq !== r.freq || before.weekday !== r.weekday)) {
            // switching to/from weekly: replace the unpaid payments (without notes) with the new schedule
            removed = [];
            for (const k of C.keys(D).filter(k => k >= C.currentKey(D))) {
              const p = D.periods[k];
              for (const it of p.items.filter(i => i.payee === code && i.kind === kind && !i.paid && !i.note)) removed.push({ month: k, date: it.date, amount: it.amount });
              p.items = p.items.filter(i => !(i.payee === code && i.kind === kind && !i.paid && !i.note));
              p.items.push(...C.recurringFor(D, k, r)); touched.push(k);
            }
          } else if (!isNew && (before.freq !== r.freq || JSON.stringify(before.months || []) !== JSON.stringify(r.months || []))) { const g = C.pruneRecurring(D, r); if (g.length) removed = g; }
        }
        return { [isNew ? 'created' : 'updated']: { ...r, name: D.payees[code].name, amount_now: C.recurringAmount(r), working_day: C.workdayRule(r) }, months_changed: [...new Set(touched)], ...(redated ? { redated } : {}), ...(removed ? { removed_off_schedule: removed } : {}) };
      }),
    },
    {
      name: 'delete_recurring_bill', title: 'Delete a recurring bill',
      description: 'Remove a recurring template. Existing months keep their payments. Confirm with the user first.',
      inputSchema: obj({ id: str('Recurring bill id') }, ['id']),
      annotations: { destructiveHint: true },
      run: ({ id }) => mutate((D) => { const r = D.recurring.find(x => x.id === id); if (!r) throw new Error(`No recurring bill ${id}`); D.recurring = D.recurring.filter(x => x !== r); return { deleted: { ...r, name: C.payee(D, r.payee).name } }; }),
    },
    {
      name: 'update_payee', title: 'Edit a payee',
      description: 'Rename a payee, change its category, set its logo (company website like "octopus.energy", or an https image URL), or say which account pays it (paid_from: current = the current account, other = another card or account, which doesn\'t move the current account balance).',
      inputSchema: obj({ payee: str('Payee code or name'), name: str('New display name'), category: { type: 'string', enum: CATEGORIES }, logo: str('Website domain or https image URL; empty string removes it'), paid_from: str('Which account pays it', { enum: ['current', 'other'] }) }, ['payee']),
      run: ({ payee, name, category, logo, paid_from }) => mutate((D) => {
        const code = resolvePayee(D, payee), p = D.payees[code];
        if (name) p.name = name; if (category) p.category = category;
        if (logo !== undefined) p.logo = cleanLogo(logo);
        if (paid_from === 'other') p.from = 'other'; else if (paid_from === 'current') delete p.from;
        return { code, ...p };
      }),
    },
    {
      name: 'get_debts', title: 'Debts',
      description: 'Every debt with balance today (daily interest), current rate and upcoming rate changes, projected balance at year end, payoff date, months to go, interest still to pay, and the Bank of England base rate used for trackers.',
      inputSchema: obj({ year: num('Year for the end-of-year figure') }),
      annotations: { readOnlyHint: true },
      run: async ({ year }) => { const D = (await read()).data, y = year || C.defaultYear(D), b = baseInfo(D); return { base_rate: { rate: b.current?.rate, since: b.current?.from, live_feed: b.live }, debts: D.debts.map(d => C.debtInfo(D, d, y, b.series)) }; },
    },
    {
      name: 'set_debt', title: 'Add or change a debt',
      description: 'Create a debt (omit id) or update one. Give a balance with balance_date (the exact date of that balance, e.g. from a statement or app) — interest is then worked out daily from that date. apr is the rate until the first rate change (see set_debt_rate). Link a payee so ticked-off payments reduce it; otherwise monthly_payment is assumed each month on pay_day.',
      inputSchema: obj({ id: str('Debt id (from get_debts)'), name: str('Name'), balance: num('Balance in GBP'), balance_date: str('Date of that balance, YYYY-MM-DD'), balance_at_start_of: monthKey, apr: num('APR % (until the first rate change)'), monthly_payment: num('Monthly payment'), pay_day: num('Day of month the payment is taken (used after the planned months)'), term_end: str('Date the term ends, YYYY-MM-DD (to work out the expected payment)'), original_amount: num('Amount originally borrowed, for the progress bar (0 to clear)'), start_date: str('Date the loan was taken out, YYYY-MM-DD, for the time-through-term bar ("" to clear)'), linked_payee: str('Payee code/name, or "" for none'), logo: str('Website for the logo') }),
      run: (a) => mutate((D) => {
        let d = a.id ? D.debts.find(x => x.id === a.id || x.name.toLowerCase() === String(a.id).toLowerCase()) : null;
        if (a.id && !d) throw new Error(`No debt ${a.id}. Existing: ${D.debts.map(x => x.id).join(', ')}`);
        if (!d) { if (!a.name || a.balance === undefined) throw new Error('A new debt needs name and balance'); d = { id: C.uid(), name: a.name, balance: 0, apr: 0, payment: 0, payee: '', asOf: C.currentKey(D), logo: '' }; D.debts.push(d); }
        if (a.name) d.name = a.name; if (a.balance !== undefined) d.balance = C.round2(a.balance);
        if (a.balance_at_start_of) { if (!C.isKey(a.balance_at_start_of)) throw new Error('balance_at_start_of must be YYYY-MM'); d.asOf = a.balance_at_start_of; delete d.balanceDate; }
        if (a.balance_date) { if (!C.isDate(a.balance_date)) throw new Error('balance_date must be YYYY-MM-DD'); d.balanceDate = a.balance_date; }
        if (a.pay_day !== undefined) d.payDay = a.pay_day || undefined;
        if (a.term_end !== undefined) { if (a.term_end && !C.isDate(a.term_end)) throw new Error('term_end must be YYYY-MM-DD'); d.termEnd = a.term_end || undefined; }
        if (a.apr !== undefined) d.apr = a.apr; if (a.monthly_payment !== undefined) d.payment = a.monthly_payment;
        if (a.original_amount !== undefined) d.original = a.original_amount > 0 ? C.round2(a.original_amount) : undefined;
        if (a.start_date !== undefined) { if (a.start_date && !C.isDate(a.start_date)) throw new Error('start_date must be YYYY-MM-DD'); d.startDate = a.start_date || undefined; }
        if (a.linked_payee !== undefined) d.payee = a.linked_payee ? resolvePayee(D, a.linked_payee) : '';
        if (a.logo !== undefined) d.logo = cleanLogo(a.logo);
        return C.debtInfo(D, d, C.defaultYear(D), base(D));
      }),
    },
    {
      name: 'set_debt_rate', title: 'Add or change a rate change',
      description: 'Add (or replace, by date) a future or past interest-rate change on a debt, e.g. a new mortgage deal. Use apr for a fixed rate, or tracker_margin for a tracker (Bank of England base rate + margin, follows base-rate changes automatically). monthly_payment is the payment from that date. Set remove=true to delete the change on that date.',
      inputSchema: obj({ id: str('Debt id or name'), from: str('Date the rate starts, YYYY-MM-DD'), apr: num('Fixed rate %'), tracker_margin: num('Tracker margin over base rate, e.g. 0.94'), lender_applies_next_month: bool('Base-rate changes apply from the 1st of the following month (Nationwide does this). Default true for trackers'), monthly_payment: num('Monthly payment from this date'), note: str('e.g. "2 year tracker, no fee"'), remove: bool('Remove the change on this date') }, ['id', 'from']),
      run: (a) => mutate((D) => {
        const d = D.debts.find(x => x.id === a.id || x.name.toLowerCase() === String(a.id).toLowerCase());
        if (!d) throw new Error(`No debt ${a.id}. Existing: ${D.debts.map(x => `${x.name} (${x.id})`).join(', ')}`);
        if (!C.isDate(a.from)) throw new Error('from must be YYYY-MM-DD');
        d.rates = (d.rates || []).filter(r => r.from !== a.from);
        if (!a.remove) {
          if (a.apr == null && a.tracker_margin == null) throw new Error('Give apr (fixed) or tracker_margin (tracker)');
          const r = { from: a.from };
          if (a.tracker_margin != null) { r.margin = a.tracker_margin; r.nextMonth = a.lender_applies_next_month !== false; } else r.apr = a.apr;
          if (a.monthly_payment) r.payment = a.monthly_payment;
          if (a.note) r.note = a.note;
          d.rates.push(r); d.rates.sort((x, y) => x.from.localeCompare(y.from));
        }
        return C.debtInfo(D, d, C.defaultYear(D), base(D));
      }),
    },
    {
      name: 'get_base_rate', title: 'Bank of England base rate',
      description: 'The Bank of England base rate used for tracker debts: current rate, history of changes, whether the live feed is working, and any manual entries.',
      inputSchema: obj({}), annotations: { readOnlyHint: true },
      run: async () => { const D = (await read()).data, b = baseInfo(D); return { current: b.current, live_feed: b.live, fetched_at: b.fetchedAt, error: b.error, manual_entries: b.manual, recent_changes: b.series.slice(-8) }; },
    },
    {
      name: 'set_base_rate', title: 'Add a base rate change by hand',
      description: 'Record a Bank of England base rate change manually (only needed if the live feed is down, or to model a future change as a what-if). Set remove=true to delete a manual entry.',
      inputSchema: obj({ from: str('Date the rate applies from, YYYY-MM-DD'), rate: num('Base rate %'), remove: bool('Remove the manual entry on this date') }, ['from']),
      run: ({ from, rate, remove }) => mutate((D) => {
        if (!C.isDate(from)) throw new Error('from must be YYYY-MM-DD');
        D.baseRates = (D.baseRates || []).filter(r => r.from !== from);
        if (!remove) { if (rate == null) throw new Error('rate is required'); D.baseRates.push({ from, rate }); D.baseRates.sort((a, b) => a.from.localeCompare(b.from)); }
        return { manual_entries: D.baseRates, current: baseInfo(D).current };
      }),
    },
    {
      name: 'delete_debt', title: 'Delete a debt', description: 'Remove a debt. Confirm with the user first.',
      inputSchema: obj({ id: str('Debt id') }, ['id']), annotations: { destructiveHint: true },
      run: ({ id }) => mutate((D) => { const d = D.debts.find(x => x.id === id); if (!d) throw new Error(`No debt ${id}`); D.debts = D.debts.filter(x => x !== d); return { deleted: d.name }; }),
    },
    {
      name: 'get_savings', title: 'Savings & pensions',
      description: 'All savings, ISA and pension accounts: value today (last recorded balance plus contributions since, grown at the assumed rate — "estimated" when not a fresh balance), holdings split, totals for pensions/ISAs/other, net worth (savings minus debts today), ISA allowance used this tax year and pension money paid in this tax year.',
      inputSchema: obj({ date: str('Value on this date, YYYY-MM-DD (default today)') }),
      annotations: { readOnlyHint: true },
      run: async ({ date }) => {
        const D = (await read()).data, t = date && C.isDate(date) ? date : C.today(), b = base(D);
        const debts = C.round2(C.sum((D.debts || []).map(d => C.debtProjection(D, d, b).now)));
        return C.savingsSummary(D, { t, debtsNow: debts });
      },
    },
    {
      name: 'set_savings_account', title: 'Add or change a savings/pension account',
      description: `Create (omit id) or update a savings or pension account. type is one of ${Object.keys(C.SAVINGS_TYPES).join(', ')}. holdings replaces the fund split, e.g. [{"ticker":"VWRP","pct":85}]. growth_pct is the assumed yearly growth (or interest rate for cash) used to estimate between balance updates — default 5 for workplace pensions, −10 for a car, 0 otherwise. vehicle, property and asset are things owned rather than savings: they count towards net worth only, and a negative growth_pct is depreciation (use note for details such as the model). from_payslips=true adds employee + employer pension contributions from recorded payslips (for a workplace pension like LifeSight). To set its value use update_balance.`,
      inputSchema: obj({ id: str('Account id or name (from get_savings)'), name: str('Name, e.g. "Trading 212 SIPP"'), type: str('Account type', { enum: Object.keys(C.SAVINGS_TYPES) }), provider: str('Provider, e.g. Trading 212'), logo: str('Website for the logo, e.g. trading212.com'),
        holdings: { type: 'array', description: 'Fund split', items: obj({ ticker: str('Ticker, e.g. VWRP'), name: str('Fund name'), pct: num('Percent of the account') }) },
        growth_pct: num('Assumed growth or interest % a year'), from_payslips: bool('Add pension contributions from payslips'), employer_includes_sacrifice: bool('The payslip employer figure already includes the salary-sacrificed amount (count it once)'),
        relief_at_source: bool('SIPP: add 25% basic-rate relief to personal contributions (default true)'), note: str('Note'),
        bills: { type: 'array', items: { type: 'string' }, description: 'For an asset: payee codes or names of the recurring bills that belong to it (a car\'s insurance, tax, MOT, service). Replaces the list; their yearly cost plus depreciation is the cost of owning it.' } }),
      run: (a) => mutate((D) => {
        D.savings = D.savings || { accounts: [] }; const L = D.savings.accounts;
        let acc = a.id ? L.find(x => x.id === a.id || x.name.toLowerCase() === String(a.id).toLowerCase()) : null;
        if (a.id && !acc) throw new Error(`No account ${a.id}. Existing: ${L.map(x => `${x.name} (${x.id})`).join(', ') || 'none'}`);
        if (!acc) { if (!a.name || !a.type) throw new Error('A new account needs name and type'); acc = { id: C.uid(), name: a.name, type: a.type, provider: '', logo: '', balances: [], contributions: [], holdings: [] }; L.push(acc); }
        if (a.type && !C.SAVINGS_TYPES[a.type]) throw new Error(`type must be one of ${Object.keys(C.SAVINGS_TYPES).join(', ')}`);
        for (const [k, f] of [['name', 'name'], ['type', 'type'], ['provider', 'provider'], ['note', 'note']]) if (a[k] !== undefined) acc[f] = a[k];
        if (a.logo !== undefined) acc.logo = cleanLogo(a.logo);
        if (a.holdings) acc.holdings = a.holdings.filter(h => h.ticker || h.name).map(h => ({ ticker: String(h.ticker || '').toUpperCase(), name: h.name || '', pct: +h.pct || 0 }));
        if (a.growth_pct !== undefined) acc.growth = a.growth_pct;
        if (a.from_payslips !== undefined) acc.fromPayslips = !!a.from_payslips;
        if (a.employer_includes_sacrifice !== undefined) acc.employerIncludesSacrifice = !!a.employer_includes_sacrifice;
        if (a.relief_at_source !== undefined) acc.relief = !!a.relief_at_source;
        if (a.bills !== undefined) {
          // some clients send the list as text: "A, B" or '["A","B"]'
          const list = Array.isArray(a.bills) ? a.bills : (() => { try { const j = JSON.parse(a.bills); if (Array.isArray(j)) return j; } catch {} return String(a.bills || '').split(',').map(x => x.trim()).filter(Boolean); })();
          acc.bills = [...new Set(list.map(b => { const k = String(b).trim(); const code = D.payees[k.toUpperCase()] ? k.toUpperCase() : Object.keys(D.payees).find(c => D.payees[c].name.toLowerCase() === k.toLowerCase());
            if (!code) throw new Error(`No payee ${b}. Payees: ${Object.entries(D.payees).map(([c, p]) => `${p.name} (${c})`).join(', ')}`); return code; }))];
          if (!acc.bills.length) delete acc.bills;
        }
        return C.savingsSummary(D).accounts.find(x => x.id === acc.id);
      }),
    },
    {
      name: 'update_balance', title: 'Record an account balance',
      description: 'Record the value of a savings/pension account or an asset (a car\'s valuation) on a date. Replaces any balance on the same date. estimate=true marks it as a rough figure. mileage records a car\'s mileage with its valuation.',
      inputSchema: obj({ id: str('Account id or name'), value: num('Value in GBP'), date: str('YYYY-MM-DD (default today)'), estimate: bool('This is a rough figure'), note: str('Note'), mileage: num('Car mileage at this valuation') }, ['id', 'value']),
      run: (a) => mutate((D) => {
        const acc = ((D.savings || {}).accounts || []).find(x => x.id === a.id || x.name.toLowerCase() === String(a.id).toLowerCase());
        if (!acc) throw new Error(`No account ${a.id}`);
        const date = a.date || C.today(); if (!C.isDate(date)) throw new Error('date must be YYYY-MM-DD');
        acc.balances = (acc.balances || []).filter(b => b.date !== date);
        acc.balances.push({ date, value: C.round2(a.value), ...(a.estimate ? { estimate: true } : {}), ...(a.note ? { note: a.note } : {}), ...(a.mileage > 0 ? { mileage: Math.round(a.mileage) } : {}) });
        acc.balances.sort((x, y) => x.date.localeCompare(y.date));
        return C.savingsSummary(D).accounts.find(x => x.id === acc.id);
      }),
    },
    {
      name: 'add_contribution', title: 'Record money paid in',
      description: 'Record a payment into a savings/pension account (or a withdrawal with a negative amount). kind: personal (your money — counts toward the ISA allowance; a SIPP adds 25% tax relief automatically), employer, or relief (tax relief/bonus paid in separately). Contributions after the latest balance are added to the estimate.',
      inputSchema: obj({ id: str('Account id or name'), amount: num('Amount in GBP'), date: str('YYYY-MM-DD (default today)'), kind: str('Kind', { enum: ['personal', 'employer', 'relief'] }), note: str('Note'), remove: bool('Remove the contribution with this date and amount') }, ['id', 'amount']),
      run: (a) => mutate((D) => {
        const acc = ((D.savings || {}).accounts || []).find(x => x.id === a.id || x.name.toLowerCase() === String(a.id).toLowerCase());
        if (!acc) throw new Error(`No account ${a.id}`);
        const date = a.date || C.today(); if (!C.isDate(date)) throw new Error('date must be YYYY-MM-DD');
        acc.contributions = acc.contributions || [];
        if (a.remove) { const i = acc.contributions.findIndex(c => c.date === date && Math.abs(c.amount - a.amount) < 0.005); if (i < 0) throw new Error('No matching contribution'); acc.contributions.splice(i, 1); }
        else acc.contributions.push({ id: C.uid(), date, amount: C.round2(a.amount), kind: a.kind || 'personal', ...(a.note ? { note: a.note } : {}) });
        acc.contributions.sort((x, y) => x.date.localeCompare(y.date));
        return { account: C.savingsSummary(D).accounts.find(x => x.id === acc.id), isa_allowance: C.isIsa(acc) ? C.isaAllowance(D, C.taxYearOf(date)) : undefined };
      }),
    },
    {
      name: 'delete_savings_account', title: 'Delete a savings account',
      description: 'Delete a savings/pension account and its history. Confirm with the user first.',
      inputSchema: obj({ id: str('Account id') }, ['id']), annotations: { destructiveHint: true },
      run: ({ id }) => mutate((D) => { const L = (D.savings || {}).accounts || []; const acc = L.find(x => x.id === id); if (!acc) throw new Error(`No account ${id}`); D.savings.accounts = L.filter(x => x !== acc); return { deleted: acc.name }; }),
    },
    {
      name: 'get_pension_stats', title: 'Pension contributions',
      description: 'Workplace pension contributions from payslips: what you paid (salary sacrifice or deduction) and what your employer paid, per UK tax year and in total, as a % of basic salary, plus estimated income tax and NI saved by salary sacrifice. Employer figures come from the payslip employer pension line.',
      inputSchema: obj({ include_months: bool('Also return every payslip month') }),
      annotations: { readOnlyHint: true },
      run: async ({ include_months }) => { const s = C.pensionStats((await read()).data); if (!s) return { note: 'No payslips with pension contributions yet' }; if (!include_months) delete s.months; return s; },
    },
    {
      name: 'overpay_what_if', title: 'Overpayment what-if',
      description: 'What overpaying a debt would do: new payoff date, months sooner and interest saved, for an extra monthly amount (from a date) and/or one-off lump sums. Also compares with investing the same money instead at growth_pct a year (default 5) until the original end date. Changes nothing.',
      inputSchema: obj({ id: str('Debt id or name'), monthly: num('Extra each month'), from: str('Start the extra from YYYY-MM-DD (default today)'), lumps: { type: 'array', description: 'One-off overpayments', items: obj({ date: str('YYYY-MM-DD'), amount: num('Amount') }) }, growth_pct: num('Investment growth % a year for the comparison') }, ['id']),
      annotations: { readOnlyHint: true },
      run: async (a) => {
        const D = (await read()).data, d = (D.debts || []).find(x => x.id === a.id || x.name.toLowerCase() === String(a.id).toLowerCase());
        if (!d) throw new Error(`No debt ${a.id}. Debts: ${(D.debts || []).map(x => `${x.name} (${x.id})`).join(', ')}`);
        const r = C.overpayWhatIf(D, d, base(D), { monthly: a.monthly, from: a.from, lumps: a.lumps, growth: a.growth_pct ?? 5 });
        delete r.pts; return { debt: d.name, ...r };
      },
    },
    {
      name: 'get_retirement_projection', title: 'Retirement projection',
      description: 'Projects the pension pots (SIPP + workplace) to retirement in today\'s money, with the 25% tax-free lump sum, a drawdown income and the State Pension. Any option given overrides the saved one for this call; save=true stores them (birth_year, retire_age, growth, inflation, salary_growth, workplace_monthly, sipp_monthly (your payment before relief), state_pension, state_pension_age, drawdown).',
      inputSchema: obj({ birth_year: num('Year of birth'), retire_age: num('Retirement age'), growth: num('Investment growth % a year'), inflation: num('Inflation %'), salary_growth: num('Pay rises % a year above inflation'), workplace_monthly: num('Into the workplace pension each month (you + employer)'), sipp_monthly: num('Your own SIPP payment each month, before 25% relief'), state_pension: num('State Pension a year, today\'s money'), state_pension_age: num('State Pension age'), drawdown: num('% of the pot taken each year'), save: bool('Save these options') }),
      run: async (a) => {
        const { save, ...o } = a;
        const keysIn = Object.fromEntries(Object.entries(o).filter(([, v]) => v != null));
        if (save) return mutate((D) => { D.settings.retire = { ...(D.settings.retire || {}), ...keysIn }; const r = C.retirementProjection(D); delete r.pts; return r; });
        const r = C.retirementProjection((await read()).data, keysIn); delete r.pts; return r;
      },
    },
    {
      name: 'import_statement', title: 'Import a bank statement',
      description: 'Match a bank statement (CSV text from Nationwide or most UK banks, or OFX) against planned payments. With apply=false (default) it returns the proposed matches for the user to check: matched bills (and any amount differences), and unplanned transactions. With apply=true it ticks the matched bills as paid (update_amounts=true also sets them to the actual amount), and add_unplanned=true adds unplanned money out as paid one-off payments. Rows already imported are skipped. Show the user the preview before applying.',
      inputSchema: obj({ text: str('The statement file contents'), apply: bool('Apply the matches'), update_amounts: bool('Set matched bills to the amount that actually went out'), add_unplanned: bool('Add unplanned transactions as one-off payments'), skip: { type: 'array', items: { type: 'string' }, description: 'Row ids not to apply' } }, ['text']),
      run: async (a) => {
        const st = C.parseStatement(a.text);
        if (!a.apply) {
          const rows = C.matchStatement((await read()).data, st.rows);
          return { account: st.account, rows: rows.length, already_imported: rows.filter(r => r.status === 'imported').length,
            matched: rows.filter(r => r.status === 'match').map(r => ({ id: r.id, date: r.date, amount: r.amount, description: r.description, bill: r.payment.name, planned: r.payment.amount, month: r.month, difference: r.changed ? r.diff : 0, confidence: r.confidence })),
            unplanned: rows.filter(r => r.status === 'unplanned').map(r => ({ id: r.id, date: r.date, amount: r.amount, description: r.description, looks_like: r.guess })) };
        }
        return mutate((D) => {
          const rows = C.matchStatement(D, st.rows), skip = new Set(a.skip || []);
          const dec = rows.filter(r => r.status !== 'imported' && !skip.has(r.id)).map(r => r.status === 'match' ? { id: r.id, action: 'tick', update_amount: !!a.update_amounts } : a.add_unplanned ? { id: r.id, action: 'add', payee: r.guess, category: r.amount > 0 ? 'Income' : 'Other' } : { id: r.id, action: 'skip' });
          return C.applyStatement(D, rows, dec);
        });
      },
    },
    {
      name: 'sync_trading212', title: 'Sync Trading 212',
      description: 'Fetch the Trading 212 Stocks ISA value, fund split, deposits and dividends now (it also syncs by itself every 6 hours once set up in Settings).',
      inputSchema: obj({}),
      run: async () => { if (!t212) throw new Error('Not available'); const s = t212.status(curP()); if (!s.configured) throw new Error('Trading 212 isn\'t set up for this profile yet: add an API key in the app under Settings → Trading 212.'); return t212.sync({ profile: curP() }); },
    },
    {
      name: 'get_energy_estimate', title: 'Energy bill estimate',
      description: 'Estimated Octopus energy bill from Home Assistant: electricity and gas cost (including standing charges) minus export earnings, for the statement period each energy payment covers. Give month (pay period) to see that bill, or from/to dates for any usage period. Unfinished periods are used-so-far plus the recent daily average; future ones use the same dates last year.',
      inputSchema: obj({ month: { ...monthKey, description: 'Pay period "YYYY-MM" whose energy payment to estimate' }, from: str('Usage from YYYY-MM-DD'), to: str('Usage to YYYY-MM-DD') }),
      run: async ({ month, from, to }) => {
        const D = (await read()).data, S = C.energySettings(D);
        if (!D.energy || !D.energy.days) return { note: 'No energy data yet — connect Home Assistant in Settings (it needs the Octopus Energy integration).' };
        const daysHeld = Object.keys(D.energy.days).sort();
        const base = { settings: S, data_from: daysHeld[0], data_to: daysHeld[daysHeld.length - 1], synced: D.energy.synced };
        if (from && to) return { ...base, estimate: C.energyEstimate(D, from, to) };
        const ks = month ? [month] : C.keys(D).filter(k => k >= C.currentKey(D)).slice(0, 3);
        return { ...base, bills: ks.flatMap(k => (D.periods[k]?.items || []).filter(i => i.payee === S.payee && i.kind === 'out').map(i => ({ month: k, id: i.id, date: i.date, amount: i.amount, paid: !!i.paid, auto: !i.manual, estimate: C.energyForItem(D, i) }))) };
      },
    },
    {
      name: 'set_energy_bill', title: 'Energy bill settings',
      description: 'How the energy bill estimate works: payee (code of the energy bill payments, default ENERGY), statement_day (day of the month each statement period starts, 1 = calendar months), net_export (take export earnings off the bill), auto (keep unpaid energy payments set to the estimate). reset_month + reset_id puts one payment you changed by hand back on the estimate. Re-applies estimates straight away.',
      inputSchema: obj({ payee: str('Payee code'), statement_day: num('1–28'), net_export: bool('Take export earnings off the bill'), auto: bool('Update unpaid energy payments automatically'), reset_month: monthKey, reset_id: str('Payment id to put back on the estimate') }),
      run: (a) => mutate((D) => {
        D.energy ||= {}; const S = D.energy.settings ||= {};
        if (a.payee !== undefined) S.payee = resolvePayee(D, a.payee);
        if (a.statement_day !== undefined) { const n = Math.round(+a.statement_day); if (!(n >= 1 && n <= 28)) throw new Error('statement_day must be 1–28'); S.statement_day = n; }
        if (a.net_export !== undefined) S.net_export = !!a.net_export;
        if (a.auto !== undefined) S.auto = !!a.auto;
        if (a.reset_id) { const it = needItem(D, a.reset_month, a.reset_id); delete it.manual; }
        return { settings: C.energySettings(D), changed: C.applyEnergyEstimates(D) };
      }),
    },
    {
      name: 'get_solar', title: 'Solar payback',
      description: 'Solar panel payback: cost, savings so far, savings a year, payback date and the monthly kWh generated/exported and money saved.',
      inputSchema: obj({}), annotations: { readOnlyHint: true },
      run: async () => C.solarSummary((await read()).data) || { note: 'Solar isn\'t set up yet — use set_solar.' },
    },
    {
      name: 'set_solar', title: 'Solar settings',
      description: 'Set up solar payback tracking: cost of the system, install date, electricity import rate and export rate (pence per kWh), baseline_rate (standard tariff p/kWh used to work out what the house would have cost without the system), savings before tracking began, the debt that paid for it, and an expected yearly saving used until real months exist.',
      inputSchema: obj({ cost: num('What the system cost'), baseline_rate: num('Standard tariff p/kWh without the system'), installed: str('Install date YYYY-MM-DD'), import_rate: num('Import price p/kWh'), export_rate: num('Export price p/kWh'), saved_before: num('Savings before tracking started'), expected_yearly: num('Expected saving a year'), debt: str('Debt id that funds it') }),
      run: (a) => mutate((D) => { D.solar ||= { entries: [] }; for (const k of ['cost', 'installed', 'import_rate', 'export_rate', 'baseline_rate', 'saved_before', 'expected_yearly', 'debt']) if (a[k] !== undefined) D.solar[k] = a[k]; const s = C.solarSummary(D); delete s.months; return s; }),
    },
    {
      name: 'set_solar_month', title: 'Record a solar month',
      description: 'Record one month of solar figures. Best: give consumption (kWh the house used), import_cost (£ actually paid for grid electricity) and export_value (£ earned from export) — the saving is then consumption × baseline_rate (what a standard tariff would have cost, p/kWh; defaults to the solar setting) minus (import_cost − export_value), which includes the battery. Otherwise it uses generated/exported kWh at the import/export rates. saving overrides everything. remove=true deletes the month.',
      inputSchema: obj({ month: str('YYYY-MM'), generated: num('kWh generated'), exported: num('kWh exported'), consumption: num('kWh used by the house'), import_cost: num('£ paid for grid electricity'), export_value: num('£ earned from export'), baseline_rate: num('Standard tariff p/kWh to compare with'), saving: num('£ saved, if known'), import_rate: num('p/kWh'), export_rate: num('p/kWh'), remove: bool('Delete this month') }, ['month']),
      run: (a) => mutate((D) => {
        if (!C.isKey(a.month)) throw new Error('month must be YYYY-MM');
        D.solar ||= { entries: [] }; D.solar.entries ||= [];
        D.solar.entries = D.solar.entries.filter(e => e.month !== a.month);
        if (!a.remove) { const e = { month: a.month, generated: +a.generated || 0, exported: +a.exported || 0, source: 'manual' }; for (const k of ['saving', 'import_rate', 'export_rate', 'consumption', 'import_cost', 'export_value', 'baseline_rate']) if (a[k] != null) e[k] = a[k]; D.solar.entries.push(e); }
        const s = C.solarSummary(D); return { ...s, months: s.months.filter(m => m.month === a.month) };
      }),
    },
    {
      name: 'get_current_account', title: 'Current account balance',
      description: 'The current account: balance now (last checked balance, moved by bills ticked off since and any spending recorded), what is left before payday, the lowest point, the bills still to come, and past checks showing unplanned spending.',
      inputSchema: obj({}), annotations: { readOnlyHint: true },
      run: async () => C.currentAccount((await read()).data) || { note: 'Not set up yet — use set_current_balance.' },
    },
    {
      name: 'set_current_balance', title: 'Set the current account balance',
      description: 'Record the real current account balance (sets it up the first time). already_paid lists payment ids (from get_current_account upcoming, or get_month) that have already gone out and are in this balance — they are ticked paid. Returns the difference from what the planner expected. name/logo/overdraft set the account details.',
      inputSchema: obj({ balance: num('Balance in GBP'), date: str('YYYY-MM-DD (default today)'), already_paid: { type: 'array', items: { type: 'string' }, description: 'Payment ids already gone out' }, note: str('Note'), name: str('Account name'), logo: str('Website for the logo'), overdraft: num('Overdraft limit') }, ['balance']),
      run: (a) => mutate((D) => {
        const date = a.date || C.today(); if (!C.isDate(date)) throw new Error('date must be YYYY-MM-DD');
        const r = C.setCurrentBalance(D, a.balance, { date, alreadyPaid: a.already_paid || [], note: a.note || '' });
        if (a.name) D.current.name = a.name; if (a.logo !== undefined) D.current.logo = cleanLogo(a.logo); if (a.overdraft !== undefined) D.current.overdraft = a.overdraft;
        D.current.name ||= 'Current account';
        return { ...r, account: C.currentAccount(D, C.today()) };
      }),
    },
    {
      name: 'add_current_account_transaction', title: 'Record spending or money in',
      description: 'Record money in or out of the current account that is not in the plan (negative amount = spending). remove=true deletes the one with this id.',
      inputSchema: obj({ amount: num('Amount, negative for spending'), date: str('YYYY-MM-DD (default today)'), note: str('What for'), id: str('Transaction id to remove'), remove: bool('Remove it') }),
      run: (a) => mutate((D) => {
        if (!D.current) throw new Error('Set the current account up first with set_current_balance');
        D.current.moves ||= [];
        if (a.remove) { D.current.moves = D.current.moves.filter(x => x.id !== a.id); }
        else { if (!a.amount) throw new Error('amount is required'); D.current.moves.push({ id: C.uid(), date: a.date || C.today(), amount: C.round2(a.amount), note: a.note || '' }); }
        const A = C.currentAccount(D); return { balance: A.balance, before_payday: A.before_payday };
      }),
    },
    {
      name: 'get_contracts', title: 'Contracts',
      description: 'Contracts being tracked (phone, broadband, mortgage deals, ...): start, end, months left, when the "shop around" reminder goes out, status (active, shop-around, ended).',
      inputSchema: obj({}), annotations: { readOnlyHint: true },
      run: async () => ({ contracts: C.contractList((await read()).data) }),
    },
    {
      name: 'set_contract', title: 'Add or change a contract',
      description: `Track a contract so a phone notification goes out before it ends (default 30 days, 90 for a mortgage deal). Give end, or start + months (end = the day before start + months). kind: ${Object.keys(C.CONTRACT_KINDS).join(', ')}. Link payee (bill code) or debt (id) for its logo. Omit id to add.`,
      inputSchema: obj({ id: str('Contract id to change'), name: str('Name, e.g. "iD Mobile — Pixel 11 Pro"'), kind: str('Kind', { enum: Object.keys(C.CONTRACT_KINDS) }), start: str('Start YYYY-MM-DD'), months: num('Length in months'), end: str('Last day tied in, YYYY-MM-DD'), remind_days: num('Days before the end to remind'), payee: str('Bill payee code'), debt: str('Debt id'), note: str('Note'), remove: bool('Delete this contract') }),
      run: (a) => mutate((D) => {
        D.contracts ||= [];
        if (a.remove) { const n = D.contracts.length; D.contracts = D.contracts.filter(x => x.id !== a.id); if (n === D.contracts.length) throw new Error('No contract ' + a.id); return { removed: a.id }; }
        let c = a.id ? D.contracts.find(x => x.id === a.id) : null;
        if (a.id && !c) throw new Error('No contract ' + a.id);
        if (!c) { c = { id: C.uid() }; D.contracts.push(c); }
        for (const k of ['name', 'kind', 'start', 'months', 'end', 'remind_days', 'note']) if (a[k] !== undefined) c[k] = a[k];
        if (a.payee !== undefined) c.payee = a.payee ? resolvePayee(D, a.payee) : null;
        if (a.debt !== undefined) c.debt = a.debt || null;
        for (const k of ['start', 'end']) if (c[k] && !C.isDate(c[k])) throw new Error(k + ' must be YYYY-MM-DD');
        if (!C.contractEnd(c)) throw new Error('Give an end date, or a start date and length in months');
        return C.contractList(D).find(x => x.id === c.id);
      }),
    },
    {
      name: 'get_payday_plan', title: 'Payday plan',
      description: 'How much to move on the next payday: keeps a buffer in the current account through to the following payday (default £1,200), tops the spending account back up to its buffer (default £1,200, using the latest Trading 212 balance), then splits the rest between the Cash ISA (until the emergency fund target of N months of bills is met) and the Stocks ISA, within the ISA allowance. Pass keep_current, keep_invest or emergency_months with save=true to change the settings.',
      inputSchema: obj({ keep_current: num('£ to keep in the current account'), keep_invest: num('£ to keep in the spending account'), invest_min: num('Always send the spending account at least this much on payday, even when it is at its buffer (default 50)'), emergency_months: num('Emergency fund target in months of bills'), invest_spend: num('Fallback monthly card spending from the spending account, used until there are four weeks of Trading 212 balances to work it out from'), add_transfers: bool('Put a transfer payment on each payday in every month for the plan\'s amounts'), save: bool('Save these settings'), refresh: bool('Fetch the latest Trading 212 balances first'), months_ahead: num('Also show the projected transfers for this many paydays') }),
      run: async (a) => {
        if (a.refresh && t212 && t212.status(curP()).configured) { try { await t212.sync({ profile: curP() }); } catch {} }
        const keysIn = Object.fromEntries(['keep_current', 'keep_invest', 'invest_min', 'emergency_months', 'invest_spend', 'add_transfers'].filter(k => a[k] != null).map(k => [k, a[k]]));
        const withAhead = (D, P0) => { const P = { ...P0, card_spending: C.investSpending(D) }; if (!a.months_ahead) return P; const X = C.projectAccounts(D); return { ...P, ahead: X ? Object.entries(X.transfers).slice(0, +a.months_ahead).map(([k, T]) => ({ month: k, payday: C.periodStart(D, k), ...T })) : [] }; };
        if (a.save && Object.keys(keysIn).length) return mutate((D) => { D.settings.plan = { ...(D.settings.plan || {}), ...keysIn }; C.applyPlanTransfers(D); return withAhead(D, C.paydayPlan(D)); });
        const D = JSON.parse(JSON.stringify((await read()).data)); D.settings.plan = { ...(D.settings.plan || {}), ...keysIn };
        return withAhead(D, C.paydayPlan(D));
      },
    },
    {
      name: 'record_payday_plan', title: 'Record the payday moves',
      description: 'After the user has moved the money: takes each amount off the current account and records it as paid into the Cash ISA / other manual accounts (Trading 212 accounts pick up the real deposit when they sync). Uses the plan\'s suggested moves unless amounts are given.',
      inputSchema: obj({ invest: num('Amount moved to the spending account'), cash_isa: num('Amount moved to the Cash ISA (or the savings account when there is no Cash ISA)'), stocks_isa: num('Amount moved to the Stocks ISA') }),
      run: (a) => mutate((D) => {
        const P = C.paydayPlan(D); if (P.needs) throw new Error('Set the current account up first');
        let moves = P.moves;
        if (['invest', 'cash_isa', 'stocks_isa'].some(k => a[k] != null)) {
          const accs = (D.savings || {}).accounts || [], S = P.settings;
          const find = (k) => k === 'invest' ? P.invest && P.invest.id : (accs.find(x => x.id === S[k]) || accs.find(x => x.type === k) || (k === 'cash_isa' ? accs.find(x => x.type === 'savings') : null) || {}).id;
          moves = ['invest', 'cash_isa', 'stocks_isa'].filter(k => +a[k] > 0).map(k => ({ to: k, account: find(k), name: (accs.find(x => x.id === find(k)) || {}).name || k, amount: +a[k] }));
        }
        C.recordPlan(D, moves);
        return { recorded: moves, current_account: C.currentAccount(D).balance };
      }),
    },
    {
      name: 'list_payslips', title: 'Payslips',
      description: 'Recorded payslips for a UK tax year (6 Apr–5 Apr) with totals and how actual tax, NI and take-home compare with the calculator estimate. Also shows which months still have an estimated salary.',
      inputSchema: obj({ tax_year: num('Starting year of the tax year, e.g. 2027 for 2027/28. Defaults to the latest with payslips.') }),
      annotations: { readOnlyHint: true },
      run: async ({ tax_year }) => {
        const D = (await read()).data, slips = D.payslips || [];
        const ty = tax_year || (slips.length ? Math.max(...slips.map(s => C.taxYearOf(s.payDate))) : C.taxYearOf(C.today()));
        const unverified = C.keys(D).flatMap(k => D.periods[k].items.filter(i => i.payee === 'SALARY' && i.kind === 'in' && !i.verified).map(i => ({ month: k, date: i.date, estimated: i.amount })));
        return { ...C.payslipYear(D, ty), salaries_still_estimated: unverified };
      },
    },
    {
      name: 'get_earnings_history', title: 'Earnings history',
      description: 'How pay has changed over time, from all recorded payslips: basic salary now and growth since the first payslip, every pay rise (from the basic salary line), and gross/tax/NI/pension/net per UK tax year with year-on-year change. Set include_months for the month-by-month figures.',
      inputSchema: obj({ include_months: bool('Also return every payslip month (gross, net, basic, overtime)') }),
      annotations: { readOnlyHint: true },
      run: async ({ include_months }) => {
        const D = (await read()).data, H = C.earningsHistory(D);
        if (!H) return { message: 'No payslips recorded yet. The user can bulk-upload PDFs or import a CSV on the Pay tab, or share payslips here for record_payslip.' };
        if (!include_months) delete H.months;
        return H;
      },
    },
    {
      name: 'record_payslip', title: 'Record a payslip',
      description: 'Save the figures from a payslip the user has shared. By default links net pay to the salary payment in that pay period and marks it verified (replacing the estimate). Check the figures with the user first. If the pension is salary sacrifice, gross is usually already after the pension.',
      inputSchema: obj({
        pay_date: str('Pay date YYYY-MM-DD'), gross: num('Gross pay this period'), tax: num('Income tax (PAYE) this period'), ni: num('Employee National Insurance this period'),
        pension: num('Employee pension contribution this period'), pension_salary_sacrifice: bool('true if the pension was taken before gross (salary sacrifice)'),
        student_loan: num('Student/postgraduate loan'), other_deductions: num('Any other deductions'), net: num('Net pay'), tax_code: str('Tax code, e.g. 1257L'), note: str('e.g. "includes overtime"'),
        basic: num('Basic salary line for this period (used to spot pay rises)'), overtime: num('Overtime paid this period'), bonus: num('Bonus paid this period'), employer_pension: num('Employer pension contribution shown on the payslip (not deducted from pay)'),
        link_to_salary: bool('Use net pay as that month\'s verified salary (default true)'),
        frequency: { type: 'string', enum: ['monthly', 'weekly', 'fortnightly', 'four_weekly'], description: 'How often this pay is paid (default monthly). Weekly payslips are scaled to monthly figures in the earnings history.' },
      }, ['pay_date', 'gross', 'net']),
      run: (a) => mutate((D) => {
        if (!C.isDate(a.pay_date)) throw new Error('pay_date must be YYYY-MM-DD');
        const slip = C.normaliseSlip({
          id: C.uid().replace(/[^a-z0-9]/g, '').padEnd(10, '0'), payDate: a.pay_date, gross: a.gross, tax: a.tax, ni: a.ni, pension: a.pension,
          pensionSacrifice: a.pension_salary_sacrifice ?? D.pay.pensionType === 'sacrifice', studentLoan: a.student_loan, other: a.other_deductions, net: a.net,
          taxCode: (a.tax_code || '').toUpperCase(), note: a.note || '', file: false, source: 'claude', basic: a.basic, overtime: a.overtime, bonus: a.bonus, employerPension: a.employer_pension, freq: a.frequency,
        });
        D.payslips = D.payslips || [];
        const dup = D.payslips.find(s => s.payDate === slip.payDate && Math.abs(s.net - slip.net) < 0.01);
        if (dup) throw new Error(`A payslip for ${slip.payDate} with net ${slip.net} is already recorded (id ${dup.id}).`);
        D.payslips.push(slip);
        const link = a.link_to_salary === false ? { linked: false } : C.applyPayslip(D, slip);
        return { recorded: slip, adds_up: Math.abs(slip.difference) < 0.01, salary: link };
      }),
    },
    {
      name: 'delete_payslip', title: 'Delete a payslip', description: 'Remove a recorded payslip; its month\'s salary goes back to estimated. Confirm with the user first.',
      inputSchema: obj({ id: str('Payslip id') }, ['id']), annotations: { destructiveHint: true },
      run: ({ id }) => mutate((D) => { const s = (D.payslips || []).find(x => x.id === id); if (!s) throw new Error(`No payslip ${id}`); C.unlinkPayslip(D, id); D.payslips = D.payslips.filter(x => x !== s); return { deleted: s, note: s.file ? 'The stored PDF stays on the server until deleted in the app.' : undefined }; }),
    },
    {
      name: 'calculate_take_home', title: 'Take-home pay',
      description: 'UK PAYE take-home estimate (tax, NI, pension) from the saved pay settings. Override any input to try a what-if; set save=true to store the new inputs.',
      inputSchema: obj({ salary: num('Annual salary'), benefits: num('Taxable benefits (P11D)'), pension_percent: num('Pension %'), pension_type: { type: 'string', enum: ['sacrifice', 'netpay', 'ras'] }, allowance: num('Tax-free allowance (tax code x10)'), other_deductions: num('Other yearly deductions'), save: bool('Save these inputs') }),
      run: async (a) => {
        const apply = (p) => {
          const map = { salary: 'salary', benefits: 'benefits', pension_percent: 'pensionPct', pension_type: 'pensionType', allowance: 'allowance', other_deductions: 'otherDeductions' };
          for (const [k, v] of Object.entries(map)) if (a[k] !== undefined) p[v] = a[k];
          return p;
        };
        if (a.save) return mutate((D) => ({ inputs: apply(D.pay), result: C.calcPay(D.pay), saved: true }));
        const D = (await read()).data, p = apply(JSON.parse(JSON.stringify(D.pay)));
        return { inputs: p, result: C.calcPay(p), saved: false };
      },
    },
  ];
}

function createMcp(store) {
  const P = store.profiles;
  const list = tools(store);
  if (P) {
    // every budget tool works on one profile: the main one unless `profile` (an id or name) is given
    for (const t of list) {
      t.inputSchema = { ...t.inputSchema, properties: { ...(t.inputSchema.properties || {}), profile: { type: 'string', description: 'Whose budget: a profile name or id from list_profiles. Leave out for the main profile.' } } };
      const run = t.run;
      t.run = (a) => {
        const { profile, ...rest } = a || {};
        let id = P.owner();
        if (profile !== undefined && profile !== null && profile !== '') { const f = P.find(profile); if (!f) throw new Error(`No profile "${profile}". Profiles: ${P.list().map(x => x.name).join(', ')}`); id = f.id; }
        return P.runAs(id, () => run(rest));
      };
    }
    list.unshift(
      { name: 'list_profiles', title: 'List profiles', description: 'The people with their own budget in the planner. Every other tool takes an optional profile (name or id); without it, tools use the main profile.',
        inputSchema: { type: 'object', properties: {} }, run: async () => ({ profiles: P.list(), main: P.owner() }) },
      { name: 'add_profile', title: 'Add a profile', description: 'Create a new, empty budget for another person. They can be given their own sign-in password in the app (Settings → Profiles); passwords are never set through Claude.',
        inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'Their name' } }, required: ['name'] }, run: async ({ name }) => ({ created: await P.create(name), next: 'Add their bills with set_recurring_bill and profile set to this name. To let them sign in, set a password for them in the app under Settings → Profiles.' }) },
      { name: 'rename_profile', title: 'Rename a profile', description: 'Change the name shown for a profile (e.g. the main profile from "Me" to the person\'s name).',
        inputSchema: { type: 'object', properties: { which: { type: 'string', description: 'Current name or id' }, name: { type: 'string', description: 'New name' } }, required: ['which', 'name'] }, run: async ({ which, name }) => ({ renamed: await P.rename(which, name) }) },
    );
  }
  const byName = Object.fromEntries(list.map(t => [t.name, t]));
  const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
  const err = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

  async function one(msg) {
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return err(msg?.id ?? null, -32600, 'Invalid request');
    if (msg.id === undefined || msg.id === null) return null; // notification
    const p = msg.params || {};
    switch (msg.method) {
      case 'initialize':
        return ok(msg.id, { protocolVersion: PROTOCOLS.includes(p.protocolVersion) ? p.protocolVersion : PROTOCOLS[1], capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'budget-planner', title: 'Budget Planner', version: '1.0.0' }, instructions: INSTRUCTIONS });
      case 'ping': return ok(msg.id, {});
      case 'tools/list': return ok(msg.id, { tools: list.map(({ run, ...t }) => t) });
      case 'tools/call': {
        const t = byName[p.name];
        if (!t) return err(msg.id, -32602, `Unknown tool ${p.name}`);
        try {
          const res = await t.run(p.arguments || {});
          return ok(msg.id, { content: [{ type: 'text', text: JSON.stringify(res, null, 1) }] });
        } catch (e) {
          return ok(msg.id, { content: [{ type: 'text', text: 'Error: ' + e.message }], isError: true });
        }
      }
      case 'resources/list': return ok(msg.id, { resources: [] });
      case 'prompts/list': return ok(msg.id, { prompts: [] });
      default: return err(msg.id, -32601, `Method not found: ${msg.method}`);
    }
  }
  return async function handle(body) {
    if (Array.isArray(body)) { const r = (await Promise.all(body.map(one))).filter(Boolean); return r.length ? r : null; }
    return one(body);
  };
}

module.exports = { createMcp };
