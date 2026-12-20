'use strict';
// Reminder notifications (Web Push): bills due today, bills still unticked the day after,
// payday, and an optional weekly summary. Runs once a day at the chosen time.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const webpush = require('web-push');
const C = require('./core');

const DEFAULTS = { enabled: true, time: '09:00', dueToday: true, overdue: true, payday: true, weekly: true, baseRate: true, contracts: true, yearly: true, plan: true };

function createNotifier({ dataDir, readStore, mutate, secret, contact, profiles = null }) {
  // profiles: { list, owner, runAs, current, canSee } — each device subscription belongs to a person (user); a profile's
  // reminders go to the devices of everyone who can see that profile, titled with its name for people who see several.
  const P = profiles || { list: () => [{ id: 'main', name: 'Me', owner: true }], owner: () => 'main', runAs: (id, fn) => fn(), current: () => 'main', canSee: () => true };
  const subUser = (x) => x.user || P.owner();
  const keyFile = path.join(dataDir, 'vapid.json'), subFile = path.join(dataDir, 'push-subscriptions.json'), stateFile = path.join(dataDir, 'notify-state.json');
  let vapid;
  try { vapid = JSON.parse(fs.readFileSync(keyFile, 'utf8')); } catch { vapid = webpush.generateVAPIDKeys(); fs.writeFileSync(keyFile, JSON.stringify(vapid), { mode: 0o600 }); }
  webpush.setVapidDetails(contact || 'mailto:budget-planner@localhost', vapid.publicKey, vapid.privateKey);
  const load = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
  let subs = load(subFile, []), state = load(stateFile, { lastRun: null, sent: {}, snooze: {} });
  const saveSubs = () => fsp.writeFile(subFile, JSON.stringify(subs, null, 1));
  const saveState = () => fsp.writeFile(stateFile, JSON.stringify(state));

  // signed, single-purpose tokens so notification buttons work without a login
  const sign = (o) => { const b = Buffer.from(JSON.stringify(o)).toString('base64url'); return b + '.' + crypto.createHmac('sha256', secret + ':notify').update(b).digest('base64url'); };
  const verify = (t) => {
    const [b, s] = String(t || '').split('.'); if (!b || !s) return null;
    const want = crypto.createHmac('sha256', secret + ':notify').update(b).digest('base64url');
    if (s.length !== want.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(want))) return null;
    try { const o = JSON.parse(Buffer.from(b, 'base64url').toString()); return o.exp > Date.now() ? o : null; } catch { return null; }
  };

  async function sendTo(list, payloadFor) {
    let ok = 0;
    for (const s of list) {
      try { await webpush.sendNotification(s, JSON.stringify(payloadFor(s)), { TTL: 12 * 3600, urgency: 'normal' }); ok++; }
      catch (e) { if (e.statusCode === 404 || e.statusCode === 410) { subs = subs.filter(x => x.endpoint !== s.endpoint); await saveSubs(); } else console.log('push failed:', e.statusCode || '', e.message); }
    }
    return ok;
  }
  // everyone who can see this profile; the title says whose it is when there's more than one profile they can see
  function sendProfile(profile, payload) {
    const prof = P.list().find(x => x.id === profile), several = (u) => P.list().filter(x => P.canSee(u, x.id)).length > 1;
    const to = subs.filter(x => P.canSee(subUser(x), profile));
    return sendTo(to, (x) => several(subUser(x)) && prof ? { ...payload, title: `${prof.name} · ${payload.title}`, profile } : { ...payload, profile });
  }
  const sendAll = (payload) => sendProfile(P.current(), payload);

  const money = (n) => '£' + (+n).toLocaleString('en-GB', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
  function itemsOf(D) { return C.keys(D).flatMap(k => D.periods[k].items.map(i => ({ ...i, month: k, name: i.label || C.payee(D, i.payee).name }))); }
  const itemActions = (i) => ({ token: sign({ i: i.id, k: i.month, p: P.current(), exp: Date.now() + 21 * 864e5 }), actions: [{ action: 'paid', title: '✓ Mark paid' }, { action: 'snooze', title: 'Remind me tomorrow' }] });

  // Work out today's reminders. `force` ignores the already-sent log (for "send today's reminders now").
  function plan(D, today, force = false) {
    const S = { ...DEFAULTS, ...(D.settings.notify || {}) }, out = [];
    if (S.enabled === false) return out;
    const items = itemsOf(D), y = C.addDays(today, -1), wasSent = (k) => !force && state.sent[k];
    const unpaidOut = items.filter(i => i.kind === 'out' && !i.paid);
    if (S.dueToday) {
      const due = unpaidOut.filter(i => i.date === today && !wasSent('due:' + i.id));
      if (due.length > 4) out.push({ key: due.map(i => 'due:' + i.id), title: `${due.length} bills due today`, body: `${money(C.sum(due.map(i => i.amount)))} in total: ${due.slice(0, 5).map(i => i.name).join(', ')}${due.length > 5 ? '…' : ''}`, url: `/#month`, tag: 'due-' + today });
      else for (const i of due) out.push({ key: ['due:' + i.id], title: `${i.name} ${money(i.amount)} due today`, body: i.note || 'Tick it off once it has gone out.', url: `/#month`, tag: 'item-' + i.id, ...itemActions(i) });
    }
    if (S.overdue) {
      const late = unpaidOut.filter(i => (i.date === y || state.snooze[i.id] === today) && !wasSent('late:' + i.id + ':' + today));
      for (const i of late) out.push({ key: ['late:' + i.id + ':' + today], title: `Did ${i.name} ${money(i.amount)} go out?`, body: state.snooze[i.id] === today ? 'Your reminder from yesterday — it isn’t ticked off yet.' : 'It was due yesterday and isn’t ticked off yet.', url: `/#month`, tag: 'item-' + i.id, ...itemActions(i) });
    }
    if (S.payday) {
      const pay = items.filter(i => i.payee === 'SALARY' && i.kind === 'in' && i.date === today && !wasSent('pay:' + i.id));
      for (const i of pay) out.push({ key: ['pay:' + i.id], title: 'Payday 🎉', body: i.verified ? `${money(i.amount)} expected today.` : `${money(i.amount)} expected today — upload your payslip to verify it.`, url: '/#pay', tag: 'payday-' + today });
    }
    if (S.weekly && C.parse(today).getDay() === 0 && !wasSent('week:' + today)) {
      const end = C.addDays(today, 7), week = unpaidOut.filter(i => i.date > today && i.date <= end).sort((a, b) => a.date.localeCompare(b.date));
      if (week.length) out.push({ key: ['week:' + today], title: `This week: ${week.length} bill${week.length > 1 ? 's' : ''}, ${money(C.sum(week.map(i => i.amount)))}`, body: week.slice(0, 5).map(i => `${C.dateLabel(i.date).replace(/ \d{4}$/, '')} ${i.name} ${money(i.amount)}`).join(' · ') + (week.length > 5 ? ' …' : ''), url: '/#overview', tag: 'week-' + today });
    }
    if (S.contracts) {
      for (const c of C.contractList(D, today)) {
        if (!c.end) continue;
        // a week-long window so a day the server was down doesn't lose it (sent keys are kept 40 days)
        if (c.remind_on && today >= c.remind_on && today <= C.addDays(c.remind_on, 6) && c.days_left >= 0 && !wasSent('contract:' + c.id + ':' + c.end))
          out.push({ key: ['contract:' + c.id + ':' + c.end], title: `${c.name} ends ${C.dateLabel(c.end)}`, body: c.kind === 'mortgage' ? `Your deal ends in ${Math.round(c.days_left / 30.44)} months — time to look at new rates so you don’t fall onto the standard variable rate.` : c.kind === 'phone' ? `${c.days_left} days left on the contract — time to look for a SIM-only deal.` : `${c.days_left} days left — time to shop around for a better deal.`, url: '/#bills', tag: 'contract-' + c.id });
        if (today > c.end && today <= C.addDays(c.end, 7) && !wasSent('contract-end:' + c.id + ':' + c.end))
          out.push({ key: ['contract-end:' + c.id + ':' + c.end], title: `${c.name}: out of contract`, body: 'Your contract has ended — if you haven’t switched yet, you may be paying more than you need to.', url: '/#bills', tag: 'contract-end-' + c.id });
      }
    }
    if (S.yearly) {
      // on the first day of each pay period: the yearly/quarterly bills that land in it
      const k = C.keys(D).find(k => C.periodStart(D, k) === today);
      if (k && !wasSent('yearly:' + k)) {
        const ys = C.yearlyBillsIn(D, k).filter(x => !x.paid);
        if (ys.length) out.push({ key: ['yearly:' + k], title: ys.length === 1 ? `${ys[0].name} due this month` : `${ys.length} yearly bills this month`, body: ys.map(x => `${x.name} ${money(x.amount)} (${C.dateLabel(x.date).replace(/ \d{4}$/, '')})`).join(' · '), url: '/#month', tag: 'yearly-' + k });
      }
    }
    if (S.plan && D.current) {
      const P = C.paydayPlan(D, today);
      if (P.payday === today && P.moves && P.moves.length && !wasSent('plan:' + today))
        out.push({ key: ['plan:' + today], title: `Payday plan: move ${money(P.total_to_move)}`, body: P.moves.map(m => `${money(m.amount)} → ${m.name}`).join(' · ') + ` · keeps ${money(P.current.keep)} in ${P.current.name}`, url: '/#overview', tag: 'plan-' + today });
    }
    return out;
  }

  // one profile's reminders (in its context); sent-log keys are per profile so two budgets don't silence each other
  async function runOne(force) {
    const id = P.current(), pre = id === P.owner() ? '' : `p:${id}:`;
    const D = (await readStore()).data, today = C.today();
    const mine = Object.entries(state.sent).filter(([k]) => pre ? k.startsWith(pre) : !k.startsWith('p:')).map(([k, v]) => [k.slice(pre.length), v]);
    const sentView = { ...state, sent: Object.fromEntries(mine) };
    const real = state; state = sentView; let msgs; try { msgs = plan(D, today, force); } finally { state = real; }
    let sent = 0;
    for (const m of msgs) { const { key, ...payload } = m; const n = await sendProfile(id, payload); if (n) { sent++; for (const k of key) state.sent[pre + k] = today; } }
    return { msgs, sent };
  }
  async function run({ force = false, only = null } = {}) {
    const today = C.today(); let all = [], sent = 0;
    for (const p of P.list()) {
      if (only && p.id !== only) continue;
      const r = await P.runAs(p.id, () => runOne(force)).catch(e => { console.log(`[${p.name}] reminders failed:`, e.message); return { msgs: [], sent: 0 }; });
      all = all.concat(r.msgs.map(m => P.list().length > 1 ? `${p.name}: ${m.title}` : m.title)); sent += r.sent;
    }
    const msgs = all;
    // keep the log short
    const cutoff = C.addDays(today, -40);
    for (const [k, v] of Object.entries(state.sent)) if (v < cutoff) delete state.sent[k];
    for (const [k, v] of Object.entries(state.snooze)) if (v < today) delete state.snooze[k];
    if (!force) state.lastRun = today;
    await saveState();
    if (msgs.length) console.log(`Reminders: ${sent}/${msgs.length} sent to ${subs.length} device(s)`);
    return { planned: msgs, sent, devices: subs.length };
  }

  // once a day at the chosen time (server time zone; TZ=Europe/London in docker-compose)
  async function tick() {
    try {
      const D = (await P.runAs(P.owner(), () => readStore())).data, S = { ...DEFAULTS, ...(D.settings.notify || {}) };
      if (!subs.length) return;
      const now = new Date(), today = C.today(), hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      if (state.lastRun === today || hhmm < S.time) return;
      await run();
    } catch (e) { console.log('reminder run failed:', e.message); }
  }
  setInterval(tick, 60e3).unref(); setTimeout(tick, 15e3).unref();

  async function action(token, act) {
    const t = verify(token); if (!t) return { status: 403, body: { error: 'This reminder has expired — open the app instead.' } };
    if (act === 'snooze') { state.snooze[t.i] = C.addDays(C.today(), 1); await saveState(); return { status: 200, body: { ok: true, message: 'I’ll remind you tomorrow.' } }; }
    if (act === 'paid') {
      const r = await P.runAs(t.p && P.list().some(x => x.id === t.p) ? t.p : P.owner(), () => mutate((D) => {
        const p = D.periods[t.k], it = p && p.items.find(i => i.id === t.i);
        if (!it) throw new Error('That payment no longer exists.');
        it.paid = true; return { name: it.label || C.payee(D, it.payee).name, amount: it.amount };
      })).catch(e => ({ error: e.message }));
      if (r.error) return { status: 404, body: { error: r.error } };
      delete state.snooze[t.i]; await saveState();
      return { status: 200, body: { ok: true, message: `${r.name} ${money(r.amount)} marked as paid.` } };
    }
    return { status: 400, body: { error: 'Unknown action' } };
  }

  return {
    publicKey: vapid.publicKey,
    subscribe(sub, ua, user) {
      if (!sub || typeof sub.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) throw new Error('bad subscription');
      subs = subs.filter(s => s.endpoint !== sub.endpoint);
      subs.push({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, ua: String(ua || '').slice(0, 120), user: user || P.owner(), added: new Date().toISOString() });
      return saveSubs();
    },
    unsubscribe(endpoint) { subs = subs.filter(s => s.endpoint !== endpoint); return saveSubs(); },
    status: (user) => ({ devices: subs.filter(s => !user || subUser(s) === user).map(s => ({ ua: s.ua, added: s.added, endpoint: s.endpoint.slice(0, 40) + '…' })), lastRun: state.lastRun }),
    test: (user) => sendTo(subs.filter(s => !user || subUser(s) === user), () => ({ title: 'Budget Planner reminders are on ✓', body: 'You’ll get bill reminders on this device.', url: '/#settings', tag: 'test' })),
    removeUser: (user) => { subs = subs.filter(s => subUser(s) !== user); return saveSubs(); },
    run, action, plan, DEFAULTS, sendAll, sendProfile,
  };
}

module.exports = { createNotifier, DEFAULTS };
