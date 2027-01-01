'use strict';
/* Budget Planner front end — vanilla JS, no build step. */

// ---------------------------------------------------------------- state
let D = null;            // the budget document
let REV = 0;             // server revision
let view = 'overview', year = null, selKey = null;
let saveTimer = null, saving = false, dirty = false;

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const main = $('#main');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 12);
const sum = (a) => a.reduce((s, x) => s + (+x || 0), 0);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const CATS = { Income: '#2fbf86', Housing: '#5b7cfa', Utilities: '#14b8a6', Home: '#8b5cf6', Insurance: '#a855f7', Car: '#f59e0b', Entertainment: '#ec4899', Subscriptions: '#f472b6', Food: '#84cc16', Debt: '#ef5f4e', Savings: '#0ea5e9', Other: '#64748b' };

// ---------------------------------------------------------------- money & dates
function money(n, { sign = false, pence = null } = {}) {
  n = +n || 0;
  const p = pence ?? Math.abs(n % 1) > 0.004;
  const s = Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: p ? 2 : 0, maximumFractionDigits: p ? 2 : 0 });
  return (n < -0.004 ? '−' : sign && n > 0.004 ? '+' : '') + '£' + s;
}
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d || 1); };
const today = () => iso(new Date());
const daysIn = (y, m) => new Date(y, m, 0).getDate();
const keyParts = (k) => k.split('-').map(Number);
const nextKey = (k) => { const [y, m] = keyParts(k); return m === 12 ? `${y + 1}-01` : `${y}-${pad(m + 1)}`; };
const prevKey = (k) => { const [y, m] = keyParts(k); return m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`; };
const keyLabel = (k, long) => { const [y, m] = keyParts(k); return long ? `${MONTHS[m - 1]} ${y}` : MONTHS[m - 1]; };
const fmtDate = (s, withDay = true) => { const d = parse(s); return `${withDay ? DAYS[d.getDay()] + ' ' : ''}${d.getDate()} ${MONTHS[d.getMonth()]}`; };
const daysUntil = (s) => Math.round((parse(s) - parse(today())) / 864e5);
const whenLabel = (n) => n === 0 ? 'today' : n === 1 ? 'tomorrow' : n === -1 ? 'yesterday' : n > 0 ? `in ${n} days` : `${-n} days ago`;
const ordinal = (n) => n + (['th', 'st', 'nd', 'rd'][(n % 100 > 10 && n % 100 < 14) ? 0 : n % 10] || 'th');

const defaultPayday = (k) => Core.defaultPayday(D, k);
const periodStart = (k) => D.periods[k]?.payday || defaultPayday(k);
const periodEnd = (k) => { const d = parse(periodStart(nextKey(k))); d.setDate(d.getDate() - 1); return iso(d); };
const keys = () => Object.keys(D.periods).sort();
const yearKeys = (y) => keys().filter(k => k.startsWith(y + '-'));
const years = () => [...new Set(keys().map(k => +k.slice(0, 4)))];
function currentKey() {
  const t = today(), ks = keys();
  let cur = ks[0];
  for (const k of ks) if (periodStart(k) <= t) cur = k;
  return cur;
}

// ---------------------------------------------------------------- payees & logos
function payee(code) { return D.payees[code] || { name: code || 'Unknown', category: 'Other', logo: '' }; }
const itemName = (it) => it.label || payee(it.payee).name;
function initials(name) {
  const w = String(name).split(/[^A-Za-z0-9]+/).filter(Boolean);
  return (w.length > 1 ? w[0][0] + w[1][0] : (w[0] || '?').slice(0, 2)).toUpperCase();
}
function logo(p, size = '') {
  const color = p.color || CATS[p.category] || CATS.Other;
  const src = (p.logo || '').trim();
  return `<div class="logo ${size}" style="background:${esc(color)}">${esc(initials(p.name))}${src ? `<img loading="lazy" alt="" src="/api/logo?src=${encodeURIComponent(src)}">` : ''}</div>`;
}
document.addEventListener('error', (e) => { if (e.target.tagName === 'IMG' && e.target.closest('.logo')) e.target.remove(); }, true);
function codeFromName(name) {
  let base = String(name).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'PAYEE', code = base, i = 2;
  while (D.payees[code]) code = base + i++;
  return code;
}

// ---------------------------------------------------------------- totals
function periodTotals(k) {
  const its = D.periods[k]?.items || [];
  const inc = sum(its.filter(i => i.kind === 'in').map(i => i.amount));
  const out = sum(its.filter(i => i.kind === 'out').map(i => i.amount));
  const paidOut = sum(its.filter(i => i.kind === 'out' && i.paid).map(i => i.amount));
  return { inc, out, left: inc - out, paidOut, toPay: out - paidOut };
}

// ---------------------------------------------------------------- recurring generation
const recurringFor = (k, only) => Core.recurringFor(D, k, only);
function fillFromRecurring(k) {
  const p = D.periods[k];
  const have = new Set(p.items.map(i => i.payee + '|' + i.kind));
  const add = recurringFor(k).filter(i => !have.has(i.payee + '|' + i.kind));
  p.items.push(...add);
  return add.length;
}

// ---------------------------------------------------------------- debts (daily interest, see lib/core.js)
let BASE = { series: Core.BASE_RATE_FALLBACK, current: Core.BASE_RATE_FALLBACK[Core.BASE_RATE_FALLBACK.length - 1], live: false };
const baseSeries = () => Core.mergeBaseRates(BASE.series, D.baseRates);
const projCache = new Map();
function debtStats(d) {
  const k = JSON.stringify([d, REV]);
  if (!projCache.has(k)) { if (projCache.size > 60) projCache.clear(); projCache.set(k, Core.debtProjection(D, d, baseSeries())); }
  return projCache.get(k);
}
const dLabel = (s) => s ? Core.dateLabel(s) : '';
const mLabel = (s) => s ? `${MONTHS[+s.slice(5, 7) - 1]} ${s.slice(0, 4)}` : '';

// ---------------------------------------------------------------- pay calculator
function calcPay(p) {
  const R = p.rates, s = +p.salary || 0, ben = +p.benefits || 0, pen = s * (+p.pensionPct || 0) / 100;
  let taxPay = s, niPay = s, penFromPay = pen, ext = 0;
  if (p.pensionType === 'sacrifice') { taxPay = s - pen; niPay = s - pen; }
  else if (p.pensionType === 'netpay') { taxPay = s - pen; }
  else { penFromPay = pen * 0.8; ext = pen; } // relief at source: % is the gross contribution
  const income = taxPay + ben;
  let allow = +p.allowance || 0;
  if (income - ext > R.taperFrom) allow = Math.max(0, allow - (income - ext - R.taperFrom) / 2);
  const taxable = Math.max(0, income - allow), b1 = R.basicLimit + ext, b2 = R.higherLimit + ext;
  const tax = Math.min(taxable, b1) * R.basic / 100 + Math.max(0, Math.min(taxable, b2) - b1) * R.higher / 100 + Math.max(0, taxable - b2) * R.additional / 100;
  const ni = Math.max(0, Math.min(niPay, R.niUEL) - R.niPT) * R.niMain / 100 + Math.max(0, niPay - R.niUEL) * R.niUpper / 100;
  const other = +p.otherDeductions || 0;
  const take = s - penFromPay - tax - ni - other;
  return { s, ben, pen, penFromPay, tax, ni, other, take, allow, taxable };
}

// ---------------------------------------------------------------- sync
const syncEl = $('#sync');
function setSync(t, err) { syncEl.textContent = t; syncEl.classList.toggle('err', !!err); }
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, 2600); }
async function api(path, opts = {}) {
  const r = await fetch(path, { credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, ...opts });
  if (r.status === 401) { if (!document.body.classList.contains('locked')) showLogin(); throw new Error('auth'); }
  return r;
}
// the server's code fingerprint when this page loaded: if a data refresh brings a different one, the app was redeployed
let APPV = null;
const newVersion = (r) => { const v = r.headers.get('X-App-Version'); if (!v) return false; if (!APPV) APPV = v; return v !== APPV; };
async function load() {
  const r = await api('/api/data'); newVersion(r);
  const j = await r.json();
  D = j.data; REV = j.rev;
  setSync(j.savedAt ? 'Saved ' + new Date(j.savedAt).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' }) : 'Loaded');
}
let EDITS = 0;
function commit() { try { Core.applyPlanTransfers(D); } catch (e) { console.warn(e); } EDITS++; projCache.clear(); BALS = null; dirty = true; render(); clearTimeout(saveTimer); saveTimer = setTimeout(save, 500); setSync('Saving…'); }
async function save() {
  if (saving) { saveTimer = setTimeout(save, 300); return; }
  saving = true;
  try {
    const r = await api('/api/data', { method: 'PUT', body: JSON.stringify({ rev: REV, data: D, profile: PROFILES?.current }) });
    if (r.status === 409) { const j = await r.json(); if (j.error === 'profile changed') { dirty = false; toast('Switched profile in another tab — reloading'); return setTimeout(() => location.reload(), 800); } D = j.data; REV = j.rev; dirty = false; render(); toast('Changed on another device — reloaded the latest copy'); setSync('Reloaded'); }
    else if (r.ok) { const j = await r.json(); REV = j.rev; dirty = false; setSync('Saved ✓'); }
    else throw new Error(r.status);
  } catch (e) {
    if (e.message !== 'auth') { setSync('Offline — retrying', true); saveTimer = setTimeout(save, 5000); }
  } finally { saving = false; }
}
async function pull() {
  if (document.visibilityState !== 'visible' || dirty || saving || !D || !wrap.hidden || document.activeElement?.matches('input,select')) return;
  try { const r = await api('/api/data');
    if (newVersion(r)) { toast('App updated — reloading'); return setTimeout(() => location.reload(), 900); } // nothing unsaved: pull only runs when idle
    const j = await r.json(); if (j.rev !== REV && !dirty) { D = j.data; REV = j.rev; render(); toast('Updated with the latest changes'); } } catch {}
}
document.addEventListener('visibilitychange', pull);
setInterval(pull, 20000);

// ---------------------------------------------------------------- rendering
function go(v) { view = v; location.hash = v; render(); window.scrollTo(0, 0); }
function render() {
  $$('#nav a').forEach(a => a.classList.toggle('active', a.dataset.view === view));
  const fn = { overview: vOverview, month: vMonth, bills: vBills, debts: vDebts, savings: vSavings, pay: vPay, settings: vSettings }[view] || vOverview;
  try { main.innerHTML = whoBar() + fn(); }
  catch (e) { console.error(e); main.innerHTML = `<div class="card taped" style="margin-top:20px"><div class="empty">Something went wrong showing this page.</div><p class="sub" style="text-align:center">${esc(e.message)} — the other pages still work. Please report this so it can be fixed.</p></div>`; }
  if (view === 'month') { const c = $('.chips'), on = $('.chip.on'); if (c && on) c.scrollLeft = on.offsetLeft - (c.clientWidth - on.offsetWidth) / 2; tabArrows(); }
  if (view === 'pay') payLive();
  if (view === 'settings') { refreshPushUI(); fillIntegrations(); fillPasskeys(); fillProfiles(); }
}
function tabArrows() {
  const c = $('.chips'); if (!c) return;
  const upd = () => { const bar = c.parentElement; bar.classList.toggle('can-l', c.scrollLeft > 2); bar.classList.toggle('can-r', c.scrollLeft + c.clientWidth < c.scrollWidth - 2); };
  c.onscroll = upd; upd();
}
window.addEventListener('resize', () => view === 'month' && tabArrows());
const yearSeg = () => `<div class="seg">${years().filter(y => yearKeys(y).length > 1 || y === year).map(y => `<button data-act="year" data-y="${y}" class="${y === year ? 'on' : ''}">${y}</button>`).join('')}</div>`;

// ---- overview
const openCats = new Set();
function vOverview() {
  const ks = yearKeys(year), T = ks.map(k => ({ k, ...periodTotals(k) }));
  const inc = sum(T.map(t => t.inc)), out = sum(T.map(t => t.out)), left = inc - out, paid = sum(T.map(t => t.paidOut));
  const t = today();
  const upcoming = keys().flatMap(k => D.periods[k].items.map(i => ({ ...i, k }))).filter(i => i.kind === 'out' && !i.paid && i.date >= t).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 7);
  const cats = {}, catPayees = {};
  for (const k of ks) for (const i of D.periods[k].items) if (i.kind === 'out') {
    const c = payee(i.payee).category || 'Other'; cats[c] = (cats[c] || 0) + i.amount;
    const cp = (catPayees[c] ||= {}), e = (cp[i.payee] ||= { code: i.payee, amount: 0, count: 0 }); e.amount += i.amount; e.count++;
  }
  const catList = Object.entries(cats).sort((a, b) => b[1] - a[1]), catMax = catList[0]?.[1] || 1;
  const debtNow = sum(D.debts.map(d => debtStats(d).now)), debtEnd = sum(D.debts.map(d => debtStats(d).endOf(year)));
  return `
  <div class="head"><div><h1>The <span class="yr">${year}</span> plan</h1><div class="sub">${ks.length} pay periods planned</div></div>${yearSeg()}</div>
  <div class="grid g3">
    <div class="card stat hero"><div class="label">Left over this year</div><div class="value ${left >= 0 ? 'pos' : 'neg'} num">${money(left)}</div><div class="hint">${money(ks.length ? left / ks.length : 0)} a month on average</div></div>
    <div class="card stat"><div class="label">Money in</div><div class="value num">${money(inc)}</div><div class="hint">${(() => { const sal = ks.flatMap(k => D.periods[k].items.filter(i => i.payee === 'SALARY' && i.kind === 'in')); return `${sal.filter(i => i.verified).length} of ${sal.length} salaries verified`; })()}</div></div>
    <div class="card stat"><div class="label">Money out</div><div class="value num">${money(out)}</div><div class="hint">${money(paid)} paid so far · ${out ? Math.round(paid / out * 100) : 0}%</div></div>
  </div>
  ${currentCard()}
  ${planCard()}
  <div class="card" style="margin-top:14px">
    <div class="head" style="margin-bottom:8px"><b>Month by month</b><div class="legend"><span><i style="background:var(--in)"></i>In</span><span><i style="background:var(--out)"></i>Out</span></div></div>
    ${barChart(T)}
  </div>
  <div class="grid g2" style="margin-top:14px">
    <div><h2>Coming up</h2><div class="list">${upcoming.length ? upcoming.map(i => itemRow(i, i.k)).join('') : '<div class="empty">Nothing due 🎉</div>'}</div></div>
    <div><h2>Where it goes in ${year}</h2><div class="card">${catList.map(([c, v]) => {
      const open = openCats.has(c), list = Object.values(catPayees[c] || {}).sort((x, y) => y.amount - x.amount);
      return `<div class="cat ${open ? 'open' : ''}"><button class="cat-row" data-act="cat" data-c="${esc(c)}" aria-expanded="${open}"><span><i class="chev">›</i>${esc(c)} <small class="sub">${list.length}</small></span><div class="bar"><i style="width:${v / catMax * 100}%;background:${CATS[c] || CATS.Other}"></i></div><span class="amt num">${money(Math.round(v))}</span></button>
        ${open ? `<div class="cat-items">${list.map(e => { const p = payee(e.code); return `<div class="cat-item">${logo(p, 'sm')}<span class="nm">${esc(p.name)}<small class="sub">${e.count === 1 ? 'once' : e.count + ' payments'}${e.count > 1 ? `, ~${money(Math.round(e.amount / e.count * 100) / 100)} each` : ''}</small></span><span class="amt num">${money(Math.round(e.amount * 100) / 100)}</span></div>`; }).join('')}</div>` : ''}</div>`;
    }).join('') || '<div class="empty">No outgoings yet</div>'}</div>
      <h2>Debt</h2><div class="card grid g3" data-act="nav" data-v="debts" style="cursor:pointer">
        <div class="stat"><div class="label">Now</div><div class="value num">${money(Math.round(debtNow))}</div></div>
        <div class="stat"><div class="label">End of ${year}</div><div class="value num pos">${money(Math.round(debtEnd))}</div><div class="hint">${money(Math.round(debtNow - debtEnd))} cleared</div></div>
      </div>
      ${accounts().length ? (() => { const S = Core.savingsSummary(D, { debtsNow: debtNow }); return `<h2>Savings</h2><div class="card grid g3" data-act="nav" data-v="savings" style="cursor:pointer">
        <div class="stat"><div class="label">Saved</div><div class="value num">${money(Math.round(S.total))}</div><div class="hint">pensions ${money(Math.round(S.pensions))}</div></div>
        <div class="stat"><div class="label">Net worth</div><div class="value num ${S.net_worth >= 0 ? 'pos' : 'neg'}">${money(Math.round(S.net_worth))}</div><div class="hint">${S.assets ? `incl. ${money(Math.round(S.assets))} assets, ` : ''}after debts</div></div>
        ${S.isa && (S.isas || S.isa.used) ? `<div class="stat"><div class="label">ISA left</div><div class="value num">${money(Math.round(S.isa.left))}</div><div class="hint">${S.isa.tax_year}</div></div>` : ''}
      </div>`; })() : ''}
    </div>
  </div>`;
}
function barChart(T) {
  const narrow = window.innerWidth < 600, W = narrow ? 380 : 760, H = narrow ? 230 : 250, L = narrow ? 34 : 46, B = 28, top = 18, n = Math.max(T.length, 1);
  const max = Math.max(1, ...T.map(t => Math.max(t.inc, t.out)));
  const step = Math.pow(10, Math.floor(Math.log10(max))) / 2, ymax = Math.ceil(max / step) * step;
  const y = (v) => top + (H - top - B) * (1 - v / ymax), gw = (W - L) / n, bw = Math.min(22, gw / 3.2);
  let s = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Income and outgoings per month">`;
  for (let v = 0; v <= ymax + 0.1; v += ymax / 4) s += `<line class="grid" x1="${L}" x2="${W}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${v >= 1000 ? '£' + (v / 1000).toFixed(v % 1000 ? 1 : 0) + 'k' : '£' + v}</text>`;
  T.forEach((t, i) => {
    const cx = L + gw * i + gw / 2;
    s += `<rect class="bin" x="${cx - bw - 1.5}" y="${y(t.inc)}" width="${bw}" height="${y(0) - y(t.inc)}" rx="4"/>`;
    s += `<rect class="bout" x="${cx + 1.5}" y="${y(t.out)}" width="${bw}" height="${y(0) - y(t.out)}" rx="4"/>`;
    s += `<text class="ax" x="${cx}" y="${H - 8}" text-anchor="middle">${narrow ? keyLabel(t.k)[0] : keyLabel(t.k)}</text>`;
    if (!narrow) s += `<text x="${cx}" y="${y(Math.max(t.inc, t.out)) - 5}" text-anchor="middle" style="fill:${t.left >= 0 ? 'var(--in)' : 'var(--out)'}">${money(Math.round(t.left))}</text>`;
    s += `<rect class="hot" data-act="goto" data-k="${t.k}" x="${L + gw * i}" y="0" width="${gw}" height="${H}"><title>${keyLabel(t.k, true)}: in ${money(t.inc)}, out ${money(t.out)}, left ${money(t.left)}</title></rect>`;
  });
  return s + '</svg>';
}
// ---- energy bill estimate (from Home Assistant's Octopus cost sensors)
const ESTM = { actual: 'usage', so_far_plus_recent: 'so far + forecast', recent_average: 'forecast', last_year: 'same dates last year' };
const usageLabel = (e) => { const a = e.from, b = e.to; return a.slice(8) === '01' && b.slice(0, 7) === a.slice(0, 7) && Core.addDays(b, 1).slice(8) === '01' ? MONTHS[+a.slice(5, 7) - 1] + ' ' + a.slice(0, 4) : `${fmtDate(a, false)} – ${fmtDate(b, false)}`; };
function energyLine(e) {
  return `${usageLabel(e)} ${ESTM[e.method] || ''}: ${money(e.electricity)} elec + ${money(e.gas)} gas${e.net_export && e.export ? ` − ${money(e.export)} export` : ''}`;
}
function energyPanel(it) {
  const e = Core.energyForItem(D, it) || it.est; if (!e) return '';
  const pct = e.days ? Math.round(e.known_days / e.days * 100) : 0;
  return `<div class="card" style="padding:12px 14px;margin:0 0 12px;background:var(--paper-2)">
    <div class="sub" style="margin-bottom:6px">Home Assistant estimate for <b>${esc(usageLabel(e))}</b>${e.method === 'actual' ? ' (complete)' : e.method === 'last_year' ? ` — based on the same dates last year` : ` — ${e.known_days} of ${e.days} days used so far, the rest at the recent daily average`}</div>
    <div class="kv" style="margin-top:0"><div><div class="k">Electricity</div><div class="v num">${money(e.electricity, { pence: true })}</div></div><div><div class="k">Gas</div><div class="v num">${money(e.gas, { pence: true })}</div></div><div><div class="k">Export${e.net_export ? '' : ' (not deducted)'}</div><div class="v num">−${money(e.export, { pence: true })}</div></div><div><div class="k">Bill</div><div class="v num"><b>${money(e.total, { pence: true })}</b></div></div></div>
    ${e.method !== 'actual' && e.method !== 'last_year' ? `<div class="bar" style="margin-top:8px;height:6px"><i style="width:${pct}%"></i></div>` : ''}
    <p class="sub" style="margin:8px 0 0">Includes standing charges. ${it.manual ? `You set this payment yourself, so it isn’t updated. <a href="#" data-s="use-est">Use the estimate</a>` : it.paid ? '' : 'This payment follows the estimate and updates every hour until it’s paid.'} <a href="#" data-s="energy-settings">Settings</a></p></div>`;
}
function energySettingsSheet() {
  const S = Core.energySettings(D), E = D.energy || {}, ds = Object.keys(E.days || {}).sort();
  openSheet(`<h3>Energy bill estimate</h3>
    <p class="sub" style="margin-top:-8px">Uses the Octopus Energy integration in Home Assistant: each day’s electricity and gas cost (standing charges included), less export earnings. ${ds.length ? `Data from ${dLabel(ds[0])} to ${dLabel(ds[ds.length - 1])}${E.synced ? `, synced ${ago(E.synced)}` : ''}.` : 'No data yet — connect Home Assistant below.'}</p>
    <div class="frow">${F('Energy bill payee', `<select name="epayee">${payeeOptions(S.payee)}</select>`)}${F('Statement periods start on', `<select name="sday">${Array.from({ length: 28 }, (_, i) => `<option value="${i + 1}" ${+S.statement_day === i + 1 ? 'selected' : ''}>${i === 0 ? '1st (calendar months)' : ordinal(i + 1)}</option>`).join('')}</select>`, 'The bill you pay covers the last whole period before the payment date')}</div>
    <label class="toggle"><input type="checkbox" name="netx" ${S.net_export ? 'checked' : ''}> Take export earnings off the bill</label>
    <label class="toggle"><input type="checkbox" name="auto" ${S.auto ? 'checked' : ''}> Keep unpaid energy payments set to the estimate</label>
    <div class="sheet-actions"><button class="btn" data-s="cancel">Cancel</button><button class="btn primary" data-s="save">Save</button></div>`, (el) => {
    el.onclick = (e) => {
      const a = e.target.closest('[data-s]')?.dataset.s; if (!a) return;
      if (a === 'cancel') return closeSheet();
      D.energy ||= {}; D.energy.settings = { payee: val('epayee'), statement_day: +val('sday') || 1, net_export: el.querySelector('[name=netx]').checked, auto: el.querySelector('[name=auto]').checked };
      const ch = Core.applyEnergyEstimates(D); closeSheet(); commit(); toast(ch.length ? `Updated ${ch.length} energy payment${ch.length === 1 ? '' : 's'}` : 'Saved');
    };
  });
}
// Estimated balance after each payment: Nationwide (current account) or the Trading 212 spending account
let BALS = null, BALS_REV = null;
function balances() { if (!BALS || BALS_REV !== REV) { try { BALS = Core.projectAccounts(D) || { balances: {} }; } catch (e) { console.warn(e); BALS = { balances: {} }; } BALS_REV = REV; } return BALS; }
const shortAcct = (n) => !n ? '' : /trading\s*212|t212/i.test(n) ? 'T212' : n.split(/\s+/)[0];
function balLine(i, k) {
  if (i.paid) return '';
  const P = balances(), b = P.balances[i.plan ? `plan:${k}:${i.plan}` : i.id]; if (!b) return '';
  const name = shortAcct(b.acct === 'invest' ? P.accounts.invest : P.accounts.current);
  const tip = b.acct === 'invest' ? 'Estimated Trading 212 Invest balance after this — before any card spending' : 'Estimated balance after this payment';
  const to = b.to ? `<div class="bal num" title="${b.to.acct === 'invest' ? 'Estimated balance once this lands — before card spending' : 'Estimated value once this lands, not counting market moves'}">${esc(b.to.acct === 'invest' ? 'T212 Invest' : b.to.acct === 'stocks_isa' ? 'Stocks ISA' : 'Cash ISA')} ${money(b.to.after)}</div>` : '';
  return `<div class="bal num ${b.after < 0 ? 'neg' : ''}" title="${tip}">${esc(name)} ${money(b.after)}</div>${to}`;
}
// Under a debt payment: what's left on that debt once it's paid
function debtLeft(i) {
  if (i.kind !== 'out') return '';
  const d = (D.debts || []).find(x => x.payee && x.payee === i.payee); if (!d) return '';
  const a = Core.debtAfterPayment(D, i, baseSeries(), debtStats(d).full); if (!a) return '';
  if (a.already_cleared) return `<div class="desc debt-left warn">${esc(d.name)} is paid off by ${dLabel(a.already_cleared)} — this payment may not be needed</div>`;
  return `<div class="desc debt-left">${a.cleared ? `<b>Clears ${esc(d.name)}</b> 🎉` : `Remaining balance after payment: <b class="num">${money(a.balance_after, { pence: true })}</b>`}</div>`;
}
function itemRow(i, k) {
  const p = payee(i.payee);
  const desc = [fmtDate(i.date), p.category, i.est ? energyLine(i.est) : '', i.note].filter(Boolean).map(esc).join(' · ');
  const badge = i.planned != null && Math.abs(i.planned - i.amount) >= 0.01 ? `<span class="badge est" title="Planned ${money(i.planned, { pence: true })}">${i.amount > i.planned ? '▲' : '▼'} ${money(Math.abs(i.amount - i.planned), { pence: true })}</span>` : i.unplanned ? '<span class="badge est" title="Found on your bank statement">Unplanned</span>' : i.est && !i.paid ? (i.manual ? `<span class="badge" title="Home Assistant estimate ${money(i.est.total, { pence: true })}">Est. ${money(i.est.total)}</span>` : `<span class="badge est" title="From Home Assistant — updates hourly">${i.est.method === 'actual' ? 'Usage' : 'Estimate'}</span>`) : i.plan && !i.paid ? '<span class="badge est" title="From the payday plan — updates as bills change until you tick it">Payday plan</span>' : i.payee === 'SALARY' && i.kind === 'in' ? (i.verified ? '<span class="badge ok" title="Matches your payslip">✓ Payslip</span>' : '<span class="badge est" title="Planned figure — upload the payslip to verify">Estimated</span>') : '';
  return `<div class="item ${i.paid ? 'paid' : ''}" data-act="edit-item" data-k="${k}" data-id="${i.id}">
    ${logo(p)}<div class="meta"><div class="name">${esc(itemName(i))} ${badge}</div><div class="desc">${desc}</div>${debtLeft(i)}</div>
    ${i.paid ? `<span class="stamp ${i.kind === 'in' ? 'in' : ''}">${i.kind === 'in' ? 'Received' : 'Paid'}</span>` : ''}
    <div class="amtcol"><div class="amt num ${i.kind === 'in' ? 'pos' : ''}">${i.kind === 'in' ? '+' : i.kind === 'move' ? '→ ' : ''}${money(i.amount)}</div>${balLine(i, k)}</div>
    <button class="check ${i.paid ? 'on' : ''}" data-act="toggle-paid" data-k="${k}" data-id="${i.id}" aria-label="${i.kind === 'in' ? 'Received' : 'Paid'}"><svg viewBox="0 0 24 24"><path d="M4 13.5c2 1.2 3.6 3 4.8 5.2C11.5 12 15.2 7 21 3"/></svg></button>
  </div>`;
}

// ---- month
function vMonth() {
  if (!D.periods[selKey]) selKey = currentKey();
  const k = selKey, p = D.periods[k], T = periodTotals(k), cur = currentKey();
  // Tabs show one year at a time (max 12), with a year switcher, so none are hidden off the edge.
  const ky = +k.slice(0, 4), ys = years(), lastKey = keys().slice(-1)[0];
  const chips = yearKeys(ky).map(kk => { const t = periodTotals(kk); return `<button class="chip ${kk === k ? 'on' : ''} ${kk === cur ? 'now' : ''}" data-act="goto" data-k="${kk}"><b>${keyLabel(kk)} ${kk.slice(2, 4)}</b><small class="num">${money(Math.round(t.left))}</small></button>`; }).join('');
  const yi = ys.indexOf(ky);
  const ySwitch = `<div class="tabyears"><button class="btn sm ghost" data-act="month-year" data-y="${ys[yi - 1] ?? ''}" ${yi > 0 ? '' : 'disabled'} aria-label="Previous year">‹</button><div class="seg">${ys.map(y => `<button data-act="month-year" data-y="${y}" class="${y === ky ? 'on' : ''}">${y}</button>`).join('')}</div><button class="btn sm ghost" data-act="month-year" data-y="${ys[yi + 1] ?? ''}" ${yi < ys.length - 1 ? '' : 'disabled'} aria-label="Next year">›</button></div>`;
  const rank = (i) => i.kind === 'in' ? 0 : i.kind === 'move' ? 2 + ['invest', 'cash_isa', 'stocks_isa'].indexOf(i.plan) / 10 : 1;
  const items = [...p.items].sort((a, b) => a.date.localeCompare(b.date) || rank(a) - rank(b) || (a.kind === 'in' ? b.amount - a.amount : a.amount - b.amount));
  let list = '', last = '';
  for (const i of items) {
    if (i.date !== last) {
      const n = daysUntil(i.date), open = items.some(x => x.date === i.date && !x.paid);
      const when = n >= 0 ? whenLabel(n) : open ? whenLabel(n) : '';
      list += `<div class="daysep">${fmtDate(i.date)}${when ? ` <span class="when ${n < 0 ? 'late' : n === 0 ? 'today' : ''}">${when}</span>` : ''}</div>`;
      last = i.date;
    }
    list += itemRow(i, k);
  }
  return `
  <div class="head"><div><h1>${keyLabel(k, true)}</h1><div class="sub">Pay period ${fmtDate(periodStart(k), false)} – ${fmtDate(periodEnd(k), false)} · <a href="#" data-act="edit-payday">payday ${fmtDate(periodStart(k))}</a></div></div>
    <div class="row-btns"><button class="btn sm primary" data-act="stmt">⇪ Import statement</button><button class="btn sm" data-act="fill">↻ Add missing bills</button><button class="btn sm" data-act="all-paid">✓ Mark all paid</button><button class="btn sm ghost danger" data-act="del-period">Delete</button></div></div>
  ${ySwitch}
  <div class="tabbar"><button class="tabarrow l" data-act="tab-scroll" data-dir="-1" aria-label="Scroll tabs left">‹</button><div class="chips">${chips}${k.slice(0, 4) === lastKey.slice(0, 4) ? '<button class="chip" data-act="new-period"><b>＋</b><small>Next month</small></button>' : ''}</div><button class="tabarrow r" data-act="tab-scroll" data-dir="1" aria-label="Scroll tabs right">›</button></div>
  <div class="grid g3">
    <div class="card stat"><div class="label">In</div><div class="value num pos">${money(T.inc)}</div><div class="hint">${(() => { const sal = p.items.filter(i => i.payee === 'SALARY' && i.kind === 'in'); const nxt = sal.filter(i => !i.paid && daysUntil(i.date) >= 0).map(i => daysUntil(i.date)).sort((a, b) => a - b)[0]; const v = !sal.length ? '' : sal.every(i => i.verified) ? '✓ Salary verified' : 'Salary estimated'; return [nxt != null ? `<b>Payday ${whenLabel(nxt)}</b>` : '', v].filter(Boolean).join(' · '); })()}</div></div>
    <div class="card stat"><div class="label">Out</div><div class="value num">${money(T.out)}</div><div class="bar" style="margin-top:10px"><i style="width:${T.out ? T.paidOut / T.out * 100 : 0}%"></i></div><div class="hint">${money(T.paidOut)} paid · ${money(T.toPay)} to go</div></div>
    <div class="card stat hero"><div class="label">Left over</div><div class="value num ${T.left >= 0 ? 'pos' : 'neg'}">${money(T.left)}</div>${(() => { const mv = sum(p.items.filter(i => i.kind === 'move').map(i => i.amount)); return mv ? `<div class="hint">${money(mv)} to savings on payday</div>` : ''; })()}</div>
  </div>
  <h2>Payments</h2>
  <div class="list">${list || '<div class="empty">No items yet — tap “Add missing bills” to fill from your recurring bills.</div>'}</div>
  <button class="fab" data-act="add-item" aria-label="Add item">+</button>`;
}

// ---- bills
function schedule(r) {
  const day = r.day === 'payday' ? 'on payday' : r.day === 'last' ? 'last day' : 'on the ' + ordinal(+r.day);
  if (r.freq === 'weekly') return `Weekly · every ${Core.WEEKDAYS[r.weekday ?? 4]}`;
  if (r.freq === 'monthly') return `Monthly · ${day}`;
  const ms = (r.months || []).map(m => MONTHS[m - 1]).join(', ');
  return `${r.freq === 'quarterly' ? 'Quarterly' : 'Yearly'} · ${ms || '—'} · ${day}`;
}
const perYear = (r) => Core.recurringAmount(r) * Core.perYearCount(r);
function vBills() {
  const R = D.recurring, outR = R.filter(r => (r.kind || 'out') === 'out');
  const monthly = sum(outR.filter(r => r.freq === 'monthly').map(r => Core.recurringAmount(r))) + sum(outR.filter(r => r.freq === 'weekly').map(r => Core.recurringAmount(r) * 52 / 12));
  const yearly = sum(outR.map(perYear)), incYear = sum(R.filter(r => r.kind === 'in').map(perYear));
  const row = (r) => { const p = payee(r.payee); return `<div class="item" data-act="edit-rec" data-id="${r.id}">${logo(p)}<div class="meta"><div class="name">${esc(p.name)}</div><div class="desc">${esc(schedule(r))}${(() => { const nx = (r.prices || []).find(s => s.from > today()); return nx ? ` · ${money(+nx.amount)} from ${fmtDate(nx.from, false)} ${nx.from.slice(0, 4)}` : ''; })()}</div></div><div style="text-align:right"><div class="amt num ${r.kind === 'in' ? 'pos' : ''}">${money(Core.recurringAmount(r))}</div><div class="desc num">${money(perYear(r))}/yr</div></div></div>`; };
  const section = (title, list) => list.length ? `<h2>${title}</h2><div class="list">${list.map(row).join('')}</div>` : '';
  const used = new Set([...R.map(r => r.payee), ...D.debts.map(d => d.payee)]);
  const others = Object.entries(D.payees).filter(([c]) => !used.has(c));
  return `
  <div class="head"><div><h1>Recurring bills</h1><div class="sub">These fill each new month automatically. Prices change? Edit here and tick “update future months”.</div></div><button class="btn primary" data-act="add-rec">＋ Add bill</button></div>
  <div class="grid g3">
    <div class="card stat"><div class="label">Every month</div><div class="value num">${money(monthly)}</div><div class="hint">Monthly bills${outR.some(r => r.freq === 'weekly') ? ' + weekly ones averaged' : ''}</div></div>
    <div class="card stat"><div class="label">Per year, all bills</div><div class="value num">${money(yearly)}</div><div class="hint">${money(yearly / 12)} a month on average</div></div>
    <div class="card stat"><div class="label">Set aside for yearly bills</div><div class="value num">${money(sum(outR.filter(r => r.freq !== 'monthly' && r.freq !== 'weekly').map(perYear)) / 12)}</div><div class="hint">per month to cover the one-offs</div></div>
  </div>
  ${contractsPart()}
  ${section('Income', R.filter(r => r.kind === 'in'))}
  ${section('Weekly', outR.filter(r => r.freq === 'weekly'))}
  ${section('Monthly', outR.filter(r => r.freq === 'monthly').sort((a, b) => b.amount - a.amount))}
  ${section('Quarterly', outR.filter(r => r.freq === 'quarterly'))}
  ${section('Yearly', outR.filter(r => r.freq === 'annual').sort((a, b) => (a.months[0] || 0) - (b.months[0] || 0)))}
  ${others.length ? `<h2>Other payees</h2><div class="list">${others.map(([c, p]) => `<div class="item" data-act="edit-payee" data-code="${esc(c)}">${logo(p)}<div class="meta"><div class="name">${esc(p.name)}</div><div class="desc">${esc(p.category)} · ${esc(c)}</div></div></div>`).join('')}</div>` : ''}
  <p class="sub" style="margin-top:14px">Income total from recurring: ${money(incYear)}/yr.</p>`;
}

// ---- debts
// The next planned payment on a debt (its linked payee), else its usual monthly payment
function debtNextPay(d) {
  const t = today();
  const it = d.payee ? keys().flatMap(k => D.periods[k].items).filter(i => i.payee === d.payee && i.kind === 'out' && !i.paid && i.date >= t).sort((a, b) => a.date.localeCompare(b.date))[0] : null;
  return it ? { amount: +it.amount, date: it.date } : { amount: Core.paymentOn(d, t), date: null };
}
function vDebts() {
  const S = D.debts.map(d => ({ d, ...debtStats(d) }));
  const now = sum(S.map(s => s.now)), end = sum(S.map(s => s.endOf(year)));
  const free = S.length && S.every(s => s.full.payoff) ? S.map(s => s.full.payoff).sort().pop() : null;
  const live = S.filter(s => s.now > 0.005), monthly = sum(live.map(s => debtNextPay(s.d).amount));
  const bs = baseSeries(), bNow = bs[bs.length - 1];
  const cards = S.map(({ d, full, now, accrued, rateNow, next, sched, expected, monthsToGo }) => {
    const p = { name: d.name, logo: d.logo || payee(d.payee).logo, category: 'Debt' };
    const start = +d.balance || 0, done = start ? 1 - now / start : 1;
    const rateTxt = (r) => r.entry && r.entry.margin != null && r.entry.margin !== '' ? `${r.apr}% <span class="sub">(base ${r.base}% + ${r.entry.margin}%)</span>` : `${r.apr}%`;
    return `<div class="card debt" data-act="edit-debt" data-id="${esc(d.id)}" style="cursor:pointer">
      <div class="top">${logo(p, 'lg')}<div style="flex:1;min-width:0"><b>${esc(d.name)}</b><div class="sub">${rateNow.apr ? rateTxt(rateNow) + ' now' : 'Interest free'}${d.payee ? ' · tracks ' + esc(payee(d.payee).name) : ''}</div></div>
        <div style="text-align:right"><div class="value num" style="font:600 24px var(--serif)">${money(now, { pence: rateNow.apr > 0 })}</div><div class="sub">${d.balanceDate ? 'today' : 'now'}${accrued > 0.005 ? ` · incl. ${money(accrued, { pence: true })} interest` : ''}</div></div></div>
      ${payStrip(d, now, next)}
      ${progPart(d, done)}
      ${freePart(d)}
      ${next ? `<div class="note-hand" style="margin-top:10px;font-size:18px">From ${dLabel(next.from)}: ${next.tracker != null ? `tracker base + ${next.tracker}% → <b>${next.apr}%</b>` : `<b>${next.apr}%</b> fixed`}${next.payment ? `, ${money(next.payment, { pence: true })}/mo` : ''}${next.note ? ` · ${esc(next.note)}` : ''}</div>` : ''}
      <div class="kv">
        <div><div class="k">Paid off by</div><div class="v">${full.payoff ? mLabel(full.payoff) : '<span class="neg">Never at this rate</span>'}</div></div>
        <div><div class="k">Months to go</div><div class="v">${monthsToGo ?? '—'}${d.months ? ` <span class="sub">(you noted ${d.months})</span>` : ''}</div></div>
        <div><div class="k">Interest to pay</div><div class="v">${money(Math.round(full.interest))}</div></div>
        <div><div class="k">End of ${year}</div><div class="v">${money(Math.round(debtStats(d).endOf(year)))}</div></div>
        ${expected ? `<div><div class="k" title="What would clear it exactly at the end of the term, at today’s rate">To finish on term</div><div class="v">${money(expected, { pence: true })}</div></div>` : ''}
        ${d.balanceDate ? `<div><div class="k">Balance set</div><div class="v">${money(+d.balance, { pence: true })} <span class="sub">on ${dLabel(d.balanceDate)}</span></div></div>` : ''}
      </div>
      ${spark(full.pts)}
      ${rateNow.apr > 0 || (next && next.apr > 0) ? `<div class="row-btns" style="margin-top:10px"><button class="btn sm" data-act="whatif" data-id="${esc(d.id)}">What if I overpay?</button></div>` : ''}
    </div>`;
  }).join('');
  return `
  <div class="head"><div><h1>Debts</h1><div class="sub">Interest is worked out daily and added at month end; balances drop as you tick payments off. Bank of England base rate <b>${bNow ? bNow.rate + '%' : '—'}</b>${bNow ? ` since ${dLabel(bNow.from)}` : ''}${BASE.live ? '' : ' <span title="Live feed unavailable — using saved rates">(saved)</span>'}.</div></div><div class="row-btns">${yearSeg()}<button class="btn primary" data-act="add-debt">＋ Add debt</button></div></div>
  <div class="grid g4">
    <div class="card stat"><div class="label">Monthly payments</div><div class="value num">${money(monthly, { pence: monthly % 1 > 0 })}</div><div class="hint">across ${live.length} debt${live.length === 1 ? '' : 's'}</div></div>
    <div class="card stat"><div class="label">Owed today</div><div class="value num">${money(Math.round(now))}</div></div>
    <div class="card stat"><div class="label">End of ${year}</div><div class="value num pos">${money(Math.round(end))}</div><div class="hint">${money(Math.round(now - end))} cleared</div></div>
    <div class="card stat hero"><div class="label">Debt free</div><div class="value">${free ? mLabel(free) : '—'}</div></div>
  </div>
  <div class="grid g2" style="margin-top:16px">${cards || '<div class="empty">No debts 🎉</div>'}</div>
  ${solarPart()}`;
}
// Monthly payment, front and centre: amount, next due date, and any change coming with a new rate
function payStrip(d, now, next) {
  if (now <= 0.005) return `<div class="pay-strip done"><span class="k">Monthly payment</span><b>Paid off 🎉</b></div>`;
  const n = debtNextPay(d), pm = (v) => money(v, { pence: v % 1 > 0 });
  const change = next && next.payment && Math.abs(next.payment - n.amount) > 0.005 ? `<div class="pay-change">${pm(next.payment)}/mo from ${dLabel(next.from)}</div>` : '';
  return `<div class="pay-strip"><div><span class="k">Monthly payment</span>${n.date ? `<span class="due">next on ${dLabel(n.date)}</span>` : ''}</div><div style="text-align:right"><b class="num">${pm(n.amount)}</b>${change}</div></div>`;
}
// Progress: paid off since it was taken out (needs the original amount), and time through the term
function progPart(d, done) {
  const g = Core.debtProgress(d, debtStats(d));
  if (!g) return `<div class="bar" style="margin-top:14px" title="Add the amount originally borrowed to show real progress"><i style="width:${Math.max(0, Math.min(100, done * 100))}%"></i></div>`;
  const yrs = (y) => { const w = Math.floor(y), m = Math.round((y - w) * 12); return m === 12 ? `${w + 1} yrs` : `${w} yr${w === 1 ? '' : 's'}${m ? ` ${m} mo` : ''}`; };
  return `<div class="prog">
    <div class="prog-row"><span><b>${money(Math.round(g.paid))}</b> of ${money(Math.round(g.original))} paid off</span><b>${Math.round(g.pct)}%</b></div>
    <div class="bar"><i style="width:${g.pct}%"></i></div>
    ${g.time_pct != null ? `<div class="prog-row" style="margin-top:8px"><span>${yrs(g.years_in)} into ${g.end_is_term ? 'a' : 'an expected'} ${yrs(g.years_total)} ${g.end_is_term ? 'term' : 'payoff'}</span><b>${Math.round(g.time_pct)}%</b></div>
    <div class="bar time"><i style="width:${g.time_pct}%"></i></div>
    <div class="prog-axis"><span>${mLabel(g.start)}</span><span>${mLabel(g.end)}</span></div>` : ''}</div>`;
}
// 0% deal timeline: from the balance date to when interest starts, filled up to the day it's cleared
function freePart(d) {
  const f = Core.interestFree(debtStats(d)); if (!f) return '';
  const days = (a, b) => (Core.parse(b) - Core.parse(a)) / 864e5, span = Math.max(1, days(f.start, f.ends));
  const pos = (s) => Math.max(0, Math.min(100, days(f.start, s) / span * 100)).toFixed(1);
  const spare = f.spare_days >= 14 ? `${Math.floor(f.spare_days / 7)} weeks` : `${f.spare_days} day${f.spare_days === 1 ? '' : 's'}`;
  const msg = f.clears_in_time
    ? `Cleared <b>${dLabel(f.payoff)}</b> — ${spare} before ${f.rate_after}% kicks in`
    : `<b class="neg">${money(f.owed_when_it_ends, { pence: true })}</b> still owing when ${f.rate_after}% kicks in — pay about <b>${money(Math.ceil(f.monthly_needed))}/mo</b> to clear it a month early`;
  return `<div class="free ${f.clears_in_time ? 'ok' : 'late'}">
    <div class="free-head"><span>0% until <b>${dLabel(f.ends)}</b></span><span class="st">${f.clears_in_time ? '✓ On track' : '⚠ Won’t clear in time'}</span></div>
    <div class="free-bar" title="Filled up to the day it’s paid off"><i style="width:${f.clears_in_time ? pos(f.payoff) : 100}%"></i><b class="today" style="left:${pos(today())}%" title="Today"></b></div>
    <div class="free-axis"><span>${dLabel(f.start)}</span><span>0% ends</span></div>
    <div class="free-msg">${msg}</div></div>`;
}
function spark(pts) {
  if (pts.length < 2) return '';
  const W = 300, H = 60, max = Math.max(...pts.map(p => p.bal)) || 1;
  const xy = pts.map((p, i) => [i / (pts.length - 1) * W, 4 + (H - 8) * (1 - p.bal / max)]);
  const line = xy.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('');
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><path class="a" d="${line}L${W} ${H}L0 ${H}Z"/><path class="l" d="${line}" vector-effect="non-scaling-stroke"/></svg>`;
}

// ---- shared: a two-line chart (balance over time, or pot by age)
function lineChart(series, { h = 180, fmtX = (x) => x, fmtY = (y) => money(Math.round(y)) } = {}) {
  const all = series.flatMap(s => s.pts); if (all.length < 2) return '';
  const xs = all.map(p => p.x), ys = all.map(p => p.y), x0 = Math.min(...xs), x1 = Math.max(...xs), y1 = Math.max(...ys) || 1, W = 600, P = 8;
  const X = (x) => P + (x - x0) / ((x1 - x0) || 1) * (W - 2 * P), Y = (y) => h - 18 - y / y1 * (h - 30);
  const path = (s) => s.pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join('');
  return `<svg class="lchart" viewBox="0 0 ${W} ${h}" preserveAspectRatio="none" role="img">
    <line x1="${P}" x2="${W - P}" y1="${h - 18}" y2="${h - 18}" stroke="var(--rule)"/>
    ${series.map(s => `<path d="${path(s)}" fill="none" stroke="${s.color}" stroke-width="2.4" ${s.dash ? 'stroke-dasharray="6 5"' : ''} vector-effect="non-scaling-stroke"/>`).join('')}
    <text x="${P}" y="${h - 3}" class="ax">${esc(fmtX(x0))}</text><text x="${W - P}" y="${h - 3}" class="ax" text-anchor="end">${esc(fmtX(x1))}</text>
    <text x="${P}" y="11" class="ax">${esc(fmtY(y1))}</text></svg>
    <div class="legend" style="margin-top:4px">${series.map(s => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join('')}</div>`;
}
const dateNum = (s) => +s.slice(0, 4) + (+s.slice(5, 7) - 1) / 12;
const ago = (iso) => { if (!iso) return 'never'; const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 2 ? 'just now' : m < 90 ? m + ' min ago' : m < 48 * 60 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' days ago'; };
async function refreshFromServer() { if (dirty) return; await load(); projCache.clear(); render(); }

// ---- overpayment what-if
function whatIf(id) {
  const d = D.debts.find(x => x.id === id); if (!d) return;
  const W = (D.settings.whatif ||= {});
  openSheet(`<h3>What if I overpay ${esc(d.name)}?</h3>
    <div class="frow">${F('Extra each month (£)', `<input name="monthly" type="number" step="10" inputmode="decimal" value="${esc(W[id]?.monthly ?? 100)}">`)}${F('Starting', `<input name="from" type="date" value="${today()}">`)}</div>
    <div class="frow">${F('One-off lump sum (£)', `<input name="lump" type="number" step="100" inputmode="decimal" value="${esc(W[id]?.lump ?? '')}" placeholder="optional">`)}${F('On', `<input name="lumpDate" type="date" value="${today()}">`)}</div>
    <div class="frow">${F('Investing instead would grow at (% a year)', `<input name="growth" type="number" step="0.5" value="${esc(W.growth ?? 5)}">`)}<div></div></div>
    <div id="wi-out"></div>
    <div class="sheet-actions"><button class="btn" data-s="cancel">Close</button></div>`, (el) => {
    const draw = () => {
      const monthly = +val('monthly') || 0, lump = +val('lump') || 0, growth = val('growth') === '' ? 5 : +val('growth');
      const r = Core.overpayWhatIf(D, d, baseSeries(), { monthly, from: val('from') || today(), lumps: lump ? [{ date: val('lumpDate') || today(), amount: lump }] : [], growth });
      const inv = r.invest_instead;
      $('#wi-out', el).innerHTML = r.plan.never ? '<p class="neg">At the current payment this never gets paid off.</p>' : `
        <div class="grid sheet-stats" style="margin:6px 0 12px">
          <div class="card stat"><div class="label">Paid off</div><div class="value" style="font-size:22px">${r.what_if.payoff ? mLabel(r.what_if.payoff) : '—'}</div><div class="hint">instead of ${mLabel(r.plan.payoff)}</div></div>
          <div class="card stat"><div class="label">Sooner by</div><div class="value" style="font-size:22px">${r.months_sooner != null ? `${Math.floor(r.months_sooner / 12) ? Math.floor(r.months_sooner / 12) + 'y ' : ''}${r.months_sooner % 12}m` : '—'}</div></div>
          <div class="card stat"><div class="label">Interest saved</div><div class="value num pos" style="font-size:22px">${money(Math.round(r.interest_saved))}</div><div class="hint">of ${money(Math.round(r.plan.interest))}</div></div>
        </div>
        ${lineChart([{ name: 'As planned', color: 'var(--ink-2)', dash: true, pts: r.pts.plan.map(p => ({ x: dateNum(p.date), y: p.bal })) }, { name: 'With overpayments', color: 'var(--accent)', pts: r.pts.what.map(p => ({ x: dateNum(p.date), y: p.bal })) }], { fmtX: (x) => String(Math.floor(x)) })}
        ${inv && (monthly || lump) ? `<div class="card" style="margin-top:12px"><b>Or invest it instead?</b>
          <p class="sub" style="margin:6px 0 0">By ${mLabel(inv.by)}, at ${inv.growth}% a year:</p>
          <div class="kv"><div><div class="k">Overpay, then invest the freed-up payment</div><div class="v">${money(Math.round(inv.overpay_then_invest))}</div></div><div><div class="k">Invest the extra, debt runs to term</div><div class="v">${money(Math.round(inv.invest_extra))}</div></div></div>
          <p class="sub" style="margin:8px 0 0">${inv.better === 'overpay' ? 'Overpaying comes out ahead at this growth rate — and it’s a guaranteed return.' : `Investing comes out ${money(Math.round(inv.invest_extra - inv.overpay_then_invest))} ahead at ${inv.growth}% — but that growth isn’t guaranteed, and overpaying is a sure return at the debt’s rate.`} Ignores tax: in an ISA growth is tax-free.</p></div>` : ''}`;
      W[id] = { monthly, lump }; W.growth = growth;
    };
    el.oninput = draw; draw();
    el.onclick = (e) => { if (e.target.closest('[data-s=cancel]')) { closeSheet(); save(); } };
  });
}

// ---- solar payback (on the Debts page)
function solarPart() {
  const S = Core.solarSummary(D);
  if (!S) return `<h2>Solar payback</h2><div class="card"><p class="sub" style="margin-top:0">Track how fast your solar panels pay for themselves: what they cost against what they save on your energy bill each month.</p><button class="btn" data-act="solar-edit">Set up solar</button></div>`;
  const last = S.months.slice(-12), mx = Math.max(1, ...last.map(m => m.saving));
  return `<h2>Solar payback</h2>
  <div class="grid g4">
    <div class="card stat hero"><div class="label">Paid back</div><div class="value num">${S.pct != null ? Math.round(S.pct) + '%' : '—'}</div><div class="hint">${money(Math.round(S.saved))} of ${money(S.cost)}</div></div>
    <div class="card stat"><div class="label">Saving a year</div><div class="value num pos">${money(Math.round(S.per_year))}</div><div class="hint">${S.months.length >= 12 ? 'last 12 months' : S.months.length ? `${S.months.length} month${S.months.length > 1 ? 's' : ''} so far${(D.solar.expected_yearly ? ' + your estimate' : ', scaled up')}` : 'your estimate'}</div></div>
    <div class="card stat"><div class="label">Paid back by</div><div class="value" style="font-size:24px">${S.payback_month === 'paid back' ? 'Done 🎉' : S.payback_month ? mLabel(S.payback_month + '-01') : '—'}</div><div class="hint">${S.years_left != null && S.left ? `${S.years_left} years to go` : ''}</div></div>
    <div class="card stat"><div class="label">Generated</div><div class="value num">${Math.round(S.totals.generated).toLocaleString('en-GB')} kWh</div><div class="hint">${Math.round(S.totals.self_used).toLocaleString('en-GB')} used · ${Math.round(S.totals.exported).toLocaleString('en-GB')} exported</div></div>
  </div>
  <div class="card" style="margin-top:14px">
    <div class="head" style="margin-bottom:8px"><b class="note-hand" style="font-size:22px">Saved each month</b><div class="row-btns"><button class="btn sm" data-act="solar-month">＋ Add a month</button><button class="btn sm ghost" data-act="solar-edit">Settings</button></div></div>
    ${last.length ? `<div class="pbars">${last.map(m => `<div class="pb" title="${m.method === 'bills' ? `Would have cost ${money(m.without_system, { pence: true })}, actually ${money(m.actual_cost, { pence: true })}` : `${m.generated} kWh generated, ${m.exported} exported`}"><div class="stack" style="height:${m.saving / mx * 100}%"><i style="flex:1;background:var(--gold)"></i></div><small>${keyLabel(m.month)} ${m.month.slice(2, 4)}<br><b>${money(Math.round(m.saving))}</b></small></div>`).join('')}</div>`
      : `<p class="sub">No months yet. Add months by hand, or connect Home Assistant in Settings and they’ll fill in automatically.</p>`}
    <p class="sub">${S.months.some(m => m.method === 'bills') || S.baseline_rate ? `Saving = what the house used at the standard rate${S.tariff ? ` (Octopus’s standard tariff for your area, ${S.baseline_now}p now — updated automatically)` : ` (${S.baseline_now ?? '?'}p)`} − what the grid actually cost after export payments. That includes the battery’s cheap-rate charging.${S.synced ? ` Synced from Home Assistant ${ago(S.synced)}.` : ''}` : `Saving = solar you used yourself × ${S.import_rate ?? '?'}p + exported × ${S.export_rate ?? '?'}p. Battery charging from the grid isn’t counted.`}</p>
  </div>`;
}
function solarEdit() {
  const S = (D.solar ||= { entries: [] });
  openSheet(`<h3>Solar panels</h3>
    <div class="frow">${F('System cost (£)', `<input name="cost" type="number" step="1" value="${esc(S.cost ?? '')}">`)}${F('Installed', `<input name="installed" type="date" value="${esc(S.installed || '')}">`)}</div>
    <div class="frow">${F('Electricity price (p/kWh)', `<input name="import_rate" type="number" step="0.01" value="${esc(S.import_rate ?? '')}">`, 'What you’d pay to import')}${F('Export price (p/kWh)', `<input name="export_rate" type="number" step="0.01" value="${esc(S.export_rate ?? '')}">`, 'What you’re paid for export')}</div>
    <div class="frow">${F('Standard tariff (p/kWh)', `<input name="baseline_rate" type="number" step="0.01" value="${esc(S.baseline_rate ?? '')}" placeholder="${S.tariff ? 'automatic' : 'e.g. 26.32'}">`, S.tariff ? `Automatic: Octopus’s standard tariff for region ${esc(S.tariff.region)}, fetched daily. Only used if that can’t be fetched.` : 'What a normal tariff would charge. Set automatically once Home Assistant is connected.')}<div></div></div>
    <div class="frow">${F('Saved before tracking (£)', `<input name="saved_before" type="number" step="1" value="${esc(S.saved_before ?? '')}" placeholder="0">`)}${F('Expected saving a year (£)', `<input name="expected_yearly" type="number" step="1" value="${esc(S.expected_yearly ?? '')}" placeholder="used until real months exist">`)}</div>
    <div class="frow">${F('Paid for with', `<select name="debt"><option value="">—</option>${D.debts.map(d => `<option value="${esc(d.id)}" ${S.debt === d.id ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select>`)}<div></div></div>
    <div class="sheet-actions">${S.cost ? '<button class="btn danger" data-s="del">Remove</button>' : ''}<button class="btn" data-s="cancel">Cancel</button><button class="btn primary" data-s="save">Save</button></div>`, (el) => {
    el.onclick = (e) => {
      const s = e.target.closest('[data-s]')?.dataset.s; if (!s) return;
      if (s === 'cancel') return closeSheet();
      if (s === 'del') { if (confirm('Remove solar tracking and its months?')) { delete D.solar; closeSheet(); commit(); } return; }
      for (const k of ['cost', 'import_rate', 'export_rate', 'baseline_rate', 'saved_before', 'expected_yearly']) S[k] = val(k) === '' ? null : +val(k);
      S.installed = val('installed') || null; S.debt = val('debt') || null;
      closeSheet(); commit();
    };
  });
}
function solarMonth() {
  const S = (D.solar ||= { entries: [] }); S.entries ||= [];
  openSheet(`<h3>Solar month</h3>
    <div class="frow">${F('Month', `<input name="month" type="month" value="${prevKey(today().slice(0, 7))}">`)}<div></div></div>
    <div class="frow">${F('Generated (kWh)', `<input name="generated" type="number" step="0.1" inputmode="decimal">`)}${F('Exported (kWh)', `<input name="exported" type="number" step="0.1" inputmode="decimal">`)}</div>
    <div class="frow">${F('House used (kWh)', `<input name="consumption" type="number" step="0.1" inputmode="decimal" placeholder="optional">`)}${F('Grid bill (£)', `<input name="import_cost" type="number" step="0.01" inputmode="decimal" placeholder="optional">`, 'Electricity imported, before standing charge')}</div>
    <div class="frow">${F('Export earnings (£)', `<input name="export_value" type="number" step="0.01" inputmode="decimal" placeholder="optional">`)}<div></div></div>
    <div class="frow">${F('Saving (£) <span style="text-transform:none;font-weight:500">(optional)</span>', `<input name="saving" type="number" step="0.01" placeholder="worked out from the rates">`)}<div></div></div>
    <div class="sheet-actions"><button class="btn" data-s="cancel">Cancel</button><button class="btn primary" data-s="save">Save</button></div>`, (el) => {
    el.querySelector('[name=month]').onchange = () => { const e = S.entries.find(x => x.month === val('month')); if (e) { el.querySelector('[name=generated]').value = e.generated; el.querySelector('[name=exported]').value = e.exported; el.querySelector('[name=saving]').value = e.saving ?? ''; for (const k of ['consumption', 'import_cost', 'export_value']) el.querySelector(`[name=${k}]`).value = e[k] ?? ''; } };
    el.onclick = (e) => {
      const s = e.target.closest('[data-s]')?.dataset.s; if (!s) return;
      if (s === 'cancel') return closeSheet();
      if (!val('month')) return toast('Pick the month');
      S.entries = S.entries.filter(x => x.month !== val('month'));
      const opt = (k) => val(k) !== '' ? { [k]: +val(k) } : {};
      S.entries.push({ month: val('month'), generated: +val('generated') || 0, exported: +val('exported') || 0, ...opt('consumption'), ...opt('import_cost'), ...opt('export_value'), ...(val('consumption') !== '' && S.baseline_rate ? { baseline_rate: S.baseline_rate } : {}), ...opt('saving'), source: 'manual' });
      closeSheet(); commit();
    };
  });
}

// ---- retirement projection (on the Savings page)
function retirementPart() {
  const R = Core.retirementProjection(D);
  if (R.needs) return `<h2>Retirement</h2><div class="card"><p class="sub" style="margin-top:0">See what your pensions could be worth when you retire, in today’s money.</p><button class="btn" data-act="retire-edit">Set it up</button></div>`;
  const o = R.options, A = R.at_retirement;
  return `<h2>Retirement at ${A.age}</h2>
  <div class="grid g4">
    <div class="card stat hero"><div class="label">Pension pot at ${A.age}</div><div class="value num">${money(A.pot)}</div><div class="hint">today’s money · ${R.years_to_go} years away</div></div>
    <div class="card stat"><div class="label">Tax-free lump sum</div><div class="value num">${money(A.tax_free_lump)}</div><div class="hint">25% of the pot</div></div>
    <div class="card stat"><div class="label">Income from the pot</div><div class="value num">${money(A.monthly_income)}<small class="sub">/mo</small></div><div class="hint">${o.drawdown}% a year, before tax</div></div>
    <div class="card stat"><div class="label">With State Pension</div><div class="value num">${money(R.with_state_pension.monthly)}<small class="sub">/mo</small></div><div class="hint">from ${R.with_state_pension.from_age}</div></div>
  </div>
  <div class="card" style="margin-top:14px">
    <div class="head" style="margin-bottom:8px"><b class="note-hand" style="font-size:22px">Pot by age</b><button class="btn sm ghost" data-act="retire-edit">Assumptions</button></div>
    ${lineChart([{ name: 'Pensions (SIPP + workplace)', color: 'var(--accent)', pts: R.pts.map(p => ({ x: p.age, y: p.pot })) }], { fmtX: (x) => 'age ' + x })}
    ${R.milestones.length ? `<div class="kv">${R.milestones.map(m => `<div><div class="k">At ${m.age}</div><div class="v">${money(m.pot)}</div></div>`).join('')}</div>` : ''}
    <p class="sub">${esc(R.note)} Paying in ${money(o.workplace_monthly)}/mo to the workplace pension${+o.sipp_monthly ? ` and ${money(+o.sipp_monthly)}/mo to the SIPP (+25% relief)` : ''}${+o.salary_growth ? `, rising ${o.salary_growth}% a year` : ''}.</p>
  </div>`;
}
function retireEdit() {
  const cur = { ...Core.retirementDefaults(D), ...(D.settings.retire || {}) };
  const n = (k, label, step = 1, help = '') => F(label, `<input name="${k}" type="number" step="${step}" inputmode="decimal" value="${esc(cur[k] ?? '')}">`, help);
  openSheet(`<h3>Retirement assumptions</h3>
    <div class="frow">${n('birth_year', 'Year you were born')}${n('retire_age', 'Retire at age', 1, 'Pensions can be taken from 57 (from 2028)')}</div>
    <div class="frow">${n('growth', 'Growth % a year', 0.5)}${n('inflation', 'Inflation % a year', 0.5, 'Figures are in today’s money')}</div>
    <div class="frow">${n('workplace_monthly', 'Into workplace pension /mo (£)', 1, 'You + employer — from your latest payslip')}${n('sipp_monthly', 'Your SIPP payments /mo (£)', 1, 'Before the 25% tax relief')}</div>
    <div class="frow">${n('salary_growth', 'Pay rises above inflation %', 0.5)}${n('drawdown', 'Take from the pot each year %', 0.5, '4% is a common rule of thumb')}</div>
    <div class="frow">${n('state_pension', 'State Pension a year (£)', 1, 'Full new State Pension 2026/27: £12,548')}${n('state_pension_age', 'State Pension age', 1, '68 for people born after April 1978')}</div>
    <div class="sheet-actions"><button class="btn" data-s="cancel">Cancel</button><button class="btn primary" data-s="save">Save</button></div>`, (el) => {
    el.onclick = (e) => {
      const s = e.target.closest('[data-s]')?.dataset.s; if (!s) return;
      if (s === 'cancel') return closeSheet();
      const R = {}; for (const k of ['birth_year', 'retire_age', 'growth', 'inflation', 'workplace_monthly', 'sipp_monthly', 'salary_growth', 'drawdown', 'state_pension', 'state_pension_age']) if (val(k) !== '') R[k] = +val(k);
      if (!R.birth_year) return toast('Enter the year you were born');
      D.settings.retire = R; closeSheet(); commit();
    };
  });
}

// ---- bank statement import
function importStatement() {
  openSheet(`<h3>Import a bank statement</h3>
    <p class="sub" style="margin-top:-8px">Download a statement as <b>CSV</b> (or OFX) from Nationwide internet banking — or most UK banks — and pick it here. Nothing changes until you confirm.</p>
    <label class="btn primary">Choose statement file<input type="file" id="stmt-file" accept=".csv,.ofx,.qfx,text/csv" hidden></label>
    <div id="stmt-out" style="margin-top:14px"></div>`, (el) => {
    $('#stmt-file', el).onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      const buf = await f.arrayBuffer(); let text = new TextDecoder('utf-8').decode(buf);
      if (text.includes('�')) text = new TextDecoder('windows-1252').decode(buf); // Nationwide's £ sign
      let st; try { st = Core.parseStatement(text, f.name); } catch (err) { $('#stmt-out', el).innerHTML = `<p class="neg">${esc(err.message)}</p>`; return; }
      reviewStatement(st);
    };
  });
}
function reviewStatement(st) {
  const rows = Core.matchStatement(D, st.rows);
  const M = rows.filter(r => r.status === 'match'), U = rows.filter(r => r.status === 'unplanned'), done = rows.filter(r => r.status === 'imported').length;
  const cats = [...new Set(Object.values(D.payees).map(p => p.category))].sort();
  const payeeOpts = (sel) => `<option value="">New payee…</option>${Object.entries(D.payees).sort((a, b) => a[1].name.localeCompare(b[1].name)).map(([c, p]) => `<option value="${esc(c)}" ${c === sel ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}`;
  sheet.className = 'wide';
  openSheet(`<h3>${esc(st.file || 'Statement')}</h3>
    <p class="sub" style="margin-top:-8px">${st.account ? esc(st.account) + ' · ' : ''}${rows.length} transactions${rows.length ? `, ${dLabel(rows[0].date)} – ${dLabel(rows[rows.length - 1].date)}` : ''}${done ? ` · ${done} already imported` : ''}</p>
    <h4 style="margin:14px 0 6px">Matched to your bills (${M.length})</h4>
    ${M.length ? `<div class="stmt">${M.map(r => `<label class="srow"><input type="checkbox" data-tick="${r.id}" ${r.confidence !== 'low' ? 'checked' : ''}>
      <span><b>${esc(r.payment.name)}</b> <small class="sub">${dLabel(r.date)} · “${esc(r.description)}”${r.payment.paid ? ' · already ticked' : ''}</small>
      ${r.changed ? `<br><small class="${r.diff > 0 ? 'neg' : 'pos'}">Planned ${money(r.payment.amount, { pence: true })}, went out ${money(Math.abs(r.amount), { pence: true })} (${r.diff > 0 ? '+' : '−'}${money(Math.abs(r.diff), { pence: true })})</small> <label class="mini"><input type="checkbox" data-upd="${r.id}" checked> use actual amount</label>` : ''}</span>
      <b class="num ${r.amount > 0 ? 'pos' : ''}">${r.amount > 0 ? '+' : ''}${money(Math.abs(r.amount), { pence: true })}</b></label>`).join('')}</div>` : '<p class="sub">None.</p>'}
    <h4 style="margin:18px 0 6px">Not in your plan (${U.length})</h4>
    ${U.length ? `<p class="sub" style="margin:0 0 6px">Tick any you want added to the month as one-off payments.</p><div class="stmt">${U.map(r => `<div class="srow"><input type="checkbox" data-add="${r.id}" ${r.guess ? 'checked' : ''}>
      <span><b>${esc(r.description || '—')}</b> <small class="sub">${dLabel(r.date)}</small><br>
      <select data-payee="${r.id}" class="mini-sel">${payeeOpts(r.guess)}</select> <select data-cat="${r.id}" class="mini-sel">${cats.map(c => `<option ${c === (r.amount > 0 ? 'Income' : 'Other') ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></span>
      <b class="num ${r.amount > 0 ? 'pos' : ''}">${r.amount > 0 ? '+' : ''}${money(Math.abs(r.amount), { pence: true })}</b></div>`).join('')}</div>` : '<p class="sub">Nothing unplanned 👌</p>'}
    ${st.closing && D.current ? `<label class="toggle" style="margin-top:12px"><input type="checkbox" name="setbal" checked> Set ${esc(D.current.name || 'current account')} to <b>${money(st.closing.balance, { pence: true })}</b> (balance on ${fmtDate(st.closing.date, false)})</label>` : ''}
    <div class="sheet-actions"><button class="btn" data-s="cancel">Cancel</button><button class="btn primary" data-s="apply">Apply</button></div>`, (el) => {
    el.onclick = (e) => {
      const s = e.target.closest('[data-s]')?.dataset.s; if (!s) return;
      if (s === 'cancel') return closeSheet();
      const q = (sel) => el.querySelector(sel);
      const dec = rows.filter(r => r.status !== 'imported').map(r => {
        if (r.status === 'match') return q(`[data-tick="${r.id}"]`).checked ? { id: r.id, action: 'tick', update_amount: !!q(`[data-upd="${r.id}"]`)?.checked } : { id: r.id, action: 'skip' };
        return q(`[data-add="${r.id}"]`).checked ? { id: r.id, action: 'add', payee: q(`[data-payee="${r.id}"]`).value || null, category: q(`[data-cat="${r.id}"]`).value, name: r.description } : { id: r.id, action: 'skip' };
      });
      const res = Core.applyStatement(D, rows, dec);
      if (st.closing && D.current && el.querySelector('[name=setbal]')?.checked) Core.setCurrentBalance(D, st.closing.balance, { date: st.closing.date, note: 'From statement' });
      closeSheet(); commit(); toast(`Ticked ${res.ticked}${res.updated ? ` (${res.updated} amounts updated)` : ''} · added ${res.added}`);
    };
  });
}

// ---- Trading 212 and Home Assistant settings cards
async function fillIntegrations() {
  const t = $('#t212-card'), h = $('#ha-card'); if (!t && !h) return;
  try {
    const [ts, hs] = await Promise.all([api('/api/t212').then(r => r.json()), api('/api/solar-ha').then(r => r.json())]);
    if (h && hs.otherProfile) { h.innerHTML = `<p class="sub" style="margin-top:0">Home Assistant (solar and the energy bill estimate) is linked to <b>${esc(hs.otherProfile)}</b>’s budget.</p>`; h.dataset.done = '1'; }
    if (t) t.innerHTML = `<p class="sub" style="margin-top:0">Keeps each account’s value, fund split, deposits and dividends up to date, every 6 hours. Each Trading 212 account needs its own API key. The SIPP and Cash ISA aren’t in Trading 212’s API yet.</p>
      ${(ts.connections || []).map(c => `<div class="mini-row"><span><b>${esc(c.label)}</b> <small class="sub">key ${esc(c.keyHint || '')} · synced ${ago(c.lastSync)}</small>${c.lastError ? `<br><small class="neg">${esc(c.lastError)}</small>` : ''}</span><button class="btn sm" data-act="t212-sync" data-id="${esc(c.id)}">Sync</button><button class="btn sm ghost danger" data-act="t212-off" data-id="${esc(c.id)}">Remove</button></div>`).join('')}
      <div class="row-btns" style="margin-top:10px"><button class="btn sm primary" data-act="t212-setup">${ts.configured ? '＋ Connect another account' : 'Connect'}</button></div>`;
    if (h && !hs.otherProfile) h.innerHTML = hs.configured
      ? `<p class="sub" style="margin-top:0">Monthly figures sync every hour${hs.lastSync ? ` · last ${ago(hs.lastSync)}` : ''}${hs.region ? ` · Octopus region ${esc(hs.region)}` : ''}.${hs.consumption && hs.import_cost ? '' : ' <span class="neg">Add the house consumption and grid cost sensors for the full saving.</span>'}${hs.lastError ? ` <span class="neg">${esc(hs.lastError)}</span>` : ''}</p>${energyStatus(hs)}<div class="row-btns"><button class="btn sm primary" data-act="ha-sync">Sync now</button><button class="btn sm" data-act="energy-settings">Energy bill</button><button class="btn sm" data-act="ha-setup">Change</button><button class="btn sm ghost danger" data-act="ha-off">Disconnect</button></div>`
      : `<p class="sub" style="margin-top:0">Fills in solar savings every month automatically — history included — from Home Assistant’s energy statistics.</p><button class="btn sm primary" data-act="ha-setup">Connect</button>`;
  } catch {}
}
function energyStatus(hs) {
  const E = D.energy || {}, n = Object.keys(E.days || {}).length, x = hs.energy || {};
  if (hs.energyError) return `<p class="sub neg">Energy bill: ${esc(hs.energyError)}</p>`;
  if (!x.elec && !x.elec_prev) return '<p class="sub">Energy bill estimate: no Octopus Energy cost sensors found in Home Assistant.</p>';
  return `<p class="sub">Energy bill estimate: ${n} days of Octopus costs${x.gas || x.gas_prev ? ' (electricity, gas' + (x.export ? ', export)' : ')') : ''}${E.synced ? ` · ${ago(E.synced)}` : ''}.</p>`;
}
function t212Setup() {
  const accs = (D.savings?.accounts || []);
  const opts = (kind) => accs.filter(a => a.type === kind || (kind === 'invest' && a.type === 'other')).map(a => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('') + '<option value="">Create a new one</option>';
  openSheet(`<h3>Connect a Trading 212 account</h3>
    <p class="sub" style="margin-top:-8px">In the Trading 212 app, switch to the account, then <b>Settings → API (Beta) → Generate API key</b>. Give it read permissions only (Account data, Portfolio, History) — no trading. You can also restrict it to your server’s IP address.</p>
    <div class="frow">${F('Which account', `<select name="kind"><option value="stocks_isa">Stocks & Shares ISA</option><option value="invest">Invest</option></select>`)}${F('Update this planner account', `<select name="account">${opts('stocks_isa')}</select>`)}</div>
    <div class="frow">${F('API key', `<input name="key" autocomplete="off">`)}${F('API secret', `<input name="secret" type="password" autocomplete="off">`)}</div>
    <p class="sub">Keys are stored on your server only, not in your budget data or backups.</p>
    <div class="sheet-actions"><button class="btn" data-s="cancel">Cancel</button><button class="btn primary" data-s="save">Connect & sync</button></div>`, (el) => {
    el.querySelector('[name=kind]').onchange = () => { el.querySelector('[name=account]').innerHTML = opts(val('kind')); };
    el.onclick = async (e) => {
      const s = e.target.closest('[data-s]')?.dataset.s; if (!s) return;
      if (s === 'cancel') return closeSheet();
      const b = e.target.closest('button'); b.disabled = true; b.textContent = 'Syncing… (first sync can take a minute)';
      const r = await api('/api/t212', { method: 'PUT', body: JSON.stringify({ key: val('key'), secret: val('secret'), kind: val('kind'), account: val('account') || null }) }); const j = await r.json();
      if (!r.ok) { b.disabled = false; b.textContent = 'Connect & sync'; return toast(j.error || 'Failed'); }
      closeSheet(); toast(`Synced ${j.name}: ${money(j.value, { pence: true })}`); await refreshFromServer();
    };
  });
}
function haSetup() {
  openSheet(`<h3>Connect Home Assistant</h3>
    <p class="sub" style="margin-top:-8px">Your server reads each month’s totals from Home Assistant’s long-term statistics every hour, back to the install date. Create a token under <b>Profile → Security → Long-lived access tokens</b>. Leave the sensors blank to use your Energy dashboard’s settings.</p>
    <div class="frow">${F('Home Assistant address', `<input name="url" placeholder="https://ha.example.com">`)}${F('Access token', `<input name="token" type="password" autocomplete="off" placeholder="unchanged if left empty">`)}</div>
    <div class="frow">${F('Solar generated (total kWh)', `<input name="generated" placeholder="sensor.lux_solar_output_total">`)}${F('Exported to grid (total kWh)', `<input name="exported" placeholder="sensor.lux_power_to_grid_total">`)}</div>
    <p class="sub" style="margin:4px 0 8px">For the full saving (it counts the battery too):</p>
    <div class="frow">${F('House consumption (total kWh)', `<input name="consumption" placeholder="sensor.lux_home_consumption_total">`)}${F('Grid import cost (total £)', `<input name="import_cost" placeholder="sensor.lux_power_from_grid_total_cost">`)}</div>
    <div class="frow">${F('Export earnings (total £)', `<input name="export_value" placeholder="sensor.lux_power_to_grid_total_compensation">`)}<div></div></div>
    <div class="sheet-actions"><button class="btn" data-s="cancel">Cancel</button><button class="btn primary" data-s="save">Connect</button></div>`, async (el) => {
    try { const s = await (await api('/api/solar-ha')).json(); for (const k of ['url', 'generated', 'exported', 'consumption', 'import_cost', 'export_value']) el.querySelector(`[name=${k}]`).value = s[k] || ''; } catch {}
    el.onclick = async (e) => {
      const s = e.target.closest('[data-s]')?.dataset.s; if (!s) return;
      if (s === 'cancel') return closeSheet();
      const r = await api('/api/solar-ha', { method: 'PUT', body: JSON.stringify({ url: val('url'), token: val('token'), generated: val('generated'), exported: val('exported'), consumption: val('consumption'), import_cost: val('import_cost'), export_value: val('export_value') }) }); const j = await r.json();
      if (!r.ok) return toast(j.error || 'Failed');
      closeSheet(); toast(`Connected — ${j.months} months synced${j.region ? `, region ${j.region}` : ''}`); await refreshFromServer();
    };
  });
}

// ---- contracts
function contractsPart() {
  const L = Core.contractList(D);
  const row = (c) => {
    const p = { name: c.name, logo: c.logo, color: '#7c5cbf' };
    const badge = c.status === 'ended' ? '<span class="badge" style="background:var(--out);color:#fff">Out of contract</span>' : c.status === 'shop-around' ? '<span class="badge est">Shop around now</span>' : '';
    return `<div class="item" data-act="contract-edit" data-id="${esc(c.id)}">${logo(p)}<div class="meta"><div class="name">${esc(c.name)} ${badge}</div>
      <div class="desc">${esc(c.kind_label)} · ${c.end ? `ends ${fmtDate(c.end, false)} ${c.end.slice(0, 4)}` : 'no end date'}${c.days_left != null && c.days_left >= 0 ? ` · ${c.days_left < 62 ? c.days_left + ' days' : Math.round(c.months_left) + ' months'} left` : ''}${c.remind_on && c.status === 'active' ? ` · reminder ${fmtDate(c.remind_on, false)} ${c.remind_on.slice(0, 4)}` : ''}</div>
      ${c.pct_done != null ? `<div class="bar" style="margin-top:6px;height:6px"><i style="width:${c.pct_done}%"></i></div>` : ''}</div></div>`;
  };
  return `<h2>Contracts</h2>${L.length ? `<div class="list">${L.map(row).join('')}</div>` : '<p class="sub">Track phone, broadband and mortgage deals — you’ll get a reminder before each one ends.</p>'}
    <div class="row-btns" style="margin-top:8px"><button class="btn sm" data-act="contract-edit">＋ Add contract</button></div>`;
}
function contractEdit(id) {
  const c = id ? (D.contracts || []).find(x => x.id === id) : { kind: 'phone' };
  const payees = Object.entries(D.payees).sort((x, y) => x[1].name.localeCompare(y[1].name)).map(([k, p]) => `<option value="${esc(k)}" ${c.payee === k ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  const debts = D.debts.map(d => `<option value="${esc(d.id)}" ${c.debt === d.id ? 'selected' : ''}>${esc(d.name)}</option>`).join('');
  openSheet(`<h3>${id ? 'Edit contract' : 'New contract'}</h3>
    <div class="frow">${F('Name', `<input name="name" value="${esc(c.name || '')}" placeholder="e.g. iD Mobile — Pixel 11 Pro">`)}${F('Kind', `<select name="kind">${Object.entries(Core.CONTRACT_KINDS).map(([k, l]) => `<option value="${k}" ${k === (c.kind || 'other') ? 'selected' : ''}>${l}</option>`).join('')}</select>`)}</div>
    <div class="frow">${F('Started', `<input name="start" type="date" value="${esc(c.start || '')}">`)}${F('Length (months)', `<input name="months" type="number" step="1" value="${esc(c.months ?? '')}" placeholder="e.g. 24">`)}</div>
    <div class="frow">${F('Or: ends on', `<input name="end" type="date" value="${esc(c.end || '')}">`, 'The last day you’re tied in. Leave blank to work it out from the start and length.')}${F('Remind me (days before)', `<input name="remind_days" type="number" step="1" value="${esc(c.remind_days ?? '')}" placeholder="30 (90 for a mortgage)">`)}</div>
    <div class="frow">${F('Bill', `<select name="payee"><option value="">—</option>${payees}</select>`, 'For the logo')}${F('Or debt', `<select name="debt"><option value="">—</option>${debts}</select>`)}</div>
    <div class="frow">${F('Note', `<input name="note" value="${esc(c.note || '')}">`)}<div></div></div>
    <div class="sheet-actions">${id ? '<button class="btn danger" data-s="del">Delete</button>' : ''}<button class="btn" data-s="cancel">Cancel</button><button class="btn primary" data-s="save">Save</button></div>`, (el) => {
    el.onclick = (e) => {
      const s = e.target.closest('[data-s]')?.dataset.s; if (!s) return;
      if (s === 'cancel') return closeSheet();
      if (s === 'del') { if (confirm('Delete this contract?')) { D.contracts = D.contracts.filter(x => x.id !== id); closeSheet(); commit(); } return; }
      const n = { ...c, name: val('name').trim(), kind: val('kind'), start: val('start') || null, months: val('months') === '' ? null : +val('months'), end: val('end') || null, remind_days: val('remind_days') === '' ? null : +val('remind_days'), payee: val('payee') || null, debt: val('debt') || null, note: val('note').trim() };
      if (!Core.contractEnd(n)) return toast('Give an end date, or a start date and length');
      if (!n.name && !n.payee && !n.debt) return toast('Give it a name');
      if (!id) { n.id = uid(); (D.contracts ||= []).push(n); } else Object.assign(c, n);
      closeSheet(); commit();
    };
  });
}

// ---- payday plan
function planCard() {
  const P = Core.paydayPlan(D); if (P.needs) return '';
  const done = D.settings.plan?.last_done && D.settings.plan.last_done >= P.payday;
  const icon = { invest: '💳', cash_isa: '🛟', stocks_isa: '📈' };
  return `<div class="card plan" style="margin-top:14px">
    <div class="head" style="margin-bottom:6px;align-items:baseline"><b class="note-hand" style="font-size:22px">Payday plan · ${fmtDate(P.payday)}</b><div class="row-btns"><button class="btn sm ghost" data-act="plan-refresh" title="Fetch the latest Trading 212 balances">↻</button><button class="btn sm ghost" data-act="plan-settings">Settings</button></div></div>
    <div class="sub">After payday and every bill up to ${fmtDate(Core.addDays(P.period_ends, 1), false)}, ${esc(P.current.name)} is lowest at <b>${money(P.current.lowest_before_next_payday, { pence: true })}</b>${P.current.lowest_on ? ` (${fmtDate(P.current.lowest_on, false)})` : ''}. Keeping ${money(P.current.keep)} there leaves <b>${money(P.current.spare, { pence: true })}</b> to move.</div>
    ${P.moves.length ? `<div class="list" style="margin-top:10px">${P.moves.map(m => `<div class="item"><span style="font-size:22px;width:42px;text-align:center">${icon[m.to] || '→'}</span><div class="meta"><div class="name">${esc(m.name)}</div><div class="desc">${m.to === 'invest' ? `tops it back up to ${money(P.invest.keep)} (now ${money(P.invest.value, { pence: true })}${P.invest.synced ? `, synced ${ago(P.invest.synced)}` : ''})` : m.to === 'cash_isa' ? `emergency fund ${money(P.emergency.cash_isa)} of ${money(P.emergency.target)} (${P.emergency.months} months of bills)` : `long-term — ISA allowance left ${money(P.isa.left)}`}</div></div><div class="amt num">${money(m.amount, { pence: true })}</div></div>`).join('')}</div>
      <div class="row-btns" style="margin-top:10px">${done ? '<span class="badge ok">Done for this payday</span>' : `<button class="btn primary sm" data-act="plan-done">Done — I’ve moved it</button>`}</div>`
      : `<p class="sub" style="margin:10px 0 0">${P.current.spare ? '' : `Nothing spare this time — the lowest point is ${money(P.current.keep - P.current.lowest_before_next_payday, { pence: true })} under your ${money(P.current.keep)} buffer.`}</p>`}
    ${P.invest && P.invest.short_by > 0 ? `<p class="neg" style="margin:8px 0 0">${esc(P.invest.name)} would still be ${money(P.invest.short_by, { pence: true })} short of ${money(P.invest.keep)}.</p>` : ''}
  </div>`;
}
function planSettings() {
  const S = { ...Core.PLAN_DEFAULTS, ...(D.settings.plan || {}) }, accs = D.savings?.accounts || [];
  const opt = (sel, f) => accs.filter(f).map(a => `<option value="${esc(a.id)}" ${a.id === sel ? 'selected' : ''}>${esc(a.name)}</option>`).join('');
  openSheet(`<h3>Payday plan</h3>
    <div class="frow">${F('Keep in the current account (£)', `<input name="keep_current" type="number" step="50" value="${esc(S.keep_current)}">`, 'Never planned below this before the next payday')}${F('Keep in the spending account (£)', `<input name="keep_invest" type="number" step="50" value="${esc(S.keep_invest)}">`)}</div>
    <div class="frow">${F('Always send the spending account at least (£)', `<input name="invest_min" type="number" step="10" value="${esc(S.invest_min ?? 50)}">`, 'Even when it’s already at its buffer')}<div></div></div>
    <div class="frow">${F('Spending account', `<select name="invest_account"><option value="">Automatic</option>${opt(S.invest_account, a => !Core.isPension(a))}</select>`)}${F('Emergency fund (months of bills)', `<input name="emergency_months" type="number" step="1" value="${esc(S.emergency_months)}">`, 'The Cash ISA is topped up to this first, then the rest goes to the Stocks ISA')}</div>
    <div class="frow">${F('Cash ISA', `<select name="cash_isa"><option value="">Automatic</option>${opt(S.cash_isa, a => a.type === 'cash_isa')}</select>`)}${F('Stocks ISA', `<select name="stocks_isa"><option value="">Automatic</option>${opt(S.stocks_isa, a => a.type === 'stocks_isa')}</select>`)}</div>
    ${(() => { const sp = Core.investSpending(D); return `<div class="frow">${F('Card spending a month (£)', `<input name="invest_spend" type="number" step="25" value="${esc(S.invest_spend || '')}" placeholder="e.g. 300">`, sp.method === 'manual' ? 'Used until there are four weeks of Trading 212 balances to work it out from' : `Now worked out automatically: <b>${money(sp.monthly)}</b> a month — ${esc(sp.note.toLowerCase())}. This is only a fallback.`)}<div class="field"><label>&nbsp;</label><label class="toggle"><input type="checkbox" name="add_transfers" ${S.add_transfers !== false ? 'checked' : ''}> Show the transfers as payments on each payday</label></div></div>`; })()}
    <div class="sheet-actions"><button class="btn" data-s="cancel">Cancel</button><button class="btn primary" data-s="save">Save</button></div>`, (el) => {
    el.onclick = (e) => {
      const s = e.target.closest('[data-s]')?.dataset.s; if (!s) return;
      if (s === 'cancel') return closeSheet();
      const P = (D.settings.plan ||= {});
      for (const k of ['keep_current', 'keep_invest', 'emergency_months', 'invest_min']) P[k] = +val(k) || 0;
      for (const k of ['invest_account', 'cash_isa', 'stocks_isa']) P[k] = val(k) || null;
      P.invest_spend = +val('invest_spend') || 0; P.add_transfers = el.querySelector('[name=add_transfers]').checked;
      closeSheet(); commit();
    };
  });
}

// ---- current account
function currentCard() {
  const A = Core.currentAccount(D);
  if (!A) return `<div class="card acct-cur" style="margin-top:14px;display:flex;gap:14px;align-items:center;flex-wrap:wrap"><div style="flex:1;min-width:220px"><b>Current account</b><div class="sub">Enter your balance once — ticking bills off keeps it up to date, and you’ll see what’s left before payday.</div></div><button class="btn primary" data-act="cur-setup">Set up</button></div>`;
  const p = { name: A.name, logo: A.logo, color: '#1f4e79' }, lowWarn = A.lowest.balance < -A.overdraft ? 'neg' : A.lowest.balance < 100 ? 'warn' : '';
  return `<div class="card acct-cur" data-act="cur-open" style="margin-top:14px;cursor:pointer">
    <div class="top" style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">${logo(p, 'lg')}<div style="flex:1;min-width:150px"><b>${esc(A.name)}</b><div class="sub">checked ${fmtDate(A.checked.date, false)} · ${A.since.moves.length} change${A.since.moves.length === 1 ? '' : 's'} since</div></div>
      <div class="cur-fig"><div class="label">Now</div><div class="value num ${A.balance < 0 ? 'neg' : ''}">${money(A.balance, { pence: true })}</div></div>
      ${A.payday ? `<div class="cur-fig"><div class="label">Before payday</div><div class="value num ${A.before_payday.balance < 0 ? 'neg' : ''}">${money(A.before_payday.balance, { pence: true })}</div><div class="hint">${A.before_payday.count} bill${A.before_payday.count === 1 ? '' : 's'} · ${money(A.before_payday.bills)}</div></div>
      <div class="cur-fig"><div class="label">After payday ${fmtDate(A.payday, false)}</div><div class="value num">${money(A.after_payday, { pence: true })}</div></div>` : ''}
    </div>
    ${lowWarn ? `<div class="${lowWarn === 'neg' ? 'neg' : 'sub'}" style="margin-top:8px">Lowest point: <b>${money(A.lowest.balance, { pence: true })}</b> on ${fmtDate(A.lowest.date, false)}</div>` : ''}
  </div>`;
}
function currentSheet() {
  const A = Core.currentAccount(D); if (!A) return currentSetup();
  const row = (m) => `<div class="mini-row"><span>${fmtDate(m.date, false)} · ${esc(m.name)}${m.overdue ? ' <span class="badge est">due</span>' : ''}${m.manual ? ` <button type="button" class="btn sm ghost danger" data-mdel="${esc(m.id)}" title="Remove">✕</button>` : ''}</span><b class="num ${m.amount >= 0 ? 'pos' : ''}">${m.amount >= 0 ? '+' : '−'}${money(Math.abs(m.amount), { pence: true })}</b><span></span></div>`;
  openSheet(`<h3>${esc(A.name)}</h3>
    <div class="grid sheet-stats" style="margin-bottom:12px">
      <div class="card stat"><div class="label">Now</div><div class="value num">${money(A.balance, { pence: true })}</div></div>
      <div class="card stat"><div class="label">Before payday</div><div class="value num">${money(A.before_payday.balance, { pence: true })}</div></div>
      <div class="card stat"><div class="label">Lowest</div><div class="value num ${A.lowest.balance < 0 ? 'neg' : ''}">${money(A.lowest.balance, { pence: true })}</div><div class="hint">${fmtDate(A.lowest.date, false)}</div></div>
    </div>
    <div class="field"><label>Since you checked it (${fmtDate(A.checked.date, false)}: ${money(A.checked.balance, { pence: true })})</label><div id="cur-moves">${A.since.moves.map(row).join('') || '<p class="sub">Nothing yet.</p>'}</div></div>
    <div class="field"><label>Still to come${A.payday ? ' up to payday' : ''}</label>${A.upcoming.map(row).join('') || '<p class="sub">Nothing due.</p>'}</div>
    ${A.history.length ? `<div class="field"><label>Past checks — spending that wasn’t in the plan</label>${[...A.history].reverse().slice(0, 6).map(h => `<div class="mini-row"><span>${fmtDate(h.date, false)}${h.note ? ` · ${esc(h.note)}` : ''}</span><b class="num ${h.diff >= 0 ? 'pos' : 'neg'}">${h.diff >= 0 ? '+' : '−'}${money(Math.abs(h.diff), { pence: true })}</b><span></span></div>`).join('')}</div>` : ''}
    <div class="sheet-actions"><button class="btn ghost" data-s="settings">Settings</button><button class="btn" data-s="move">＋ Spending / money in</button><button class="btn primary" data-s="bal">Set actual balance</button></div>`, (el) => {
    el.onclick = (e) => {
      const md = e.target.closest('[data-mdel]'); if (md) { D.current.moves = (D.current.moves || []).filter(m => m.id !== md.dataset.mdel); commit(); return currentSheet(); }
      const s = e.target.closest('[data-s]')?.dataset.s; if (!s) return;
      if (s === 'bal') return currentBalance();
      if (s === 'move') return currentMove();
      if (s === 'settings') return currentSetup(true);
    };
  });
}
function currentSetup(edit) {
  const C0 = D.current || { name: 'Nationwide FlexDirect', logo: 'nationwide.co.uk' };
  openSheet(`<h3>${edit ? 'Current account settings' : 'Set up your current account'}</h3>
    <div class="frow">${F('Name', `<input name="name" value="${esc(C0.name || '')}">`)}${F('Logo', `<input name="logo" value="${esc(C0.logo || '')}" placeholder="e.g. nationwide.co.uk">`)}</div>
    <div class="frow">${edit ? '' : F('Balance now (£)', `<input name="bal" type="number" step="0.01" inputmode="decimal">`)}${F('Overdraft limit (£)', `<input name="od" type="number" step="1" value="${esc(C0.overdraft ?? '')}" placeholder="0">`, 'Used to warn you if a bill would take you past it')}</div>
    <p class="sub">Bills are paid from this account unless you set a payee to “Another card or account” (edit the payee).</p>
    <div class="sheet-actions">${edit ? '<button class="btn danger" data-s="del">Remove</button>' : ''}<button class="btn" data-s="cancel">Cancel</button><button class="btn primary" data-s="save">${edit ? 'Save' : 'Next'}</button></div>`, (el) => {
    el.onclick = (e) => {
      const s = e.target.closest('[data-s]')?.dataset.s; if (!s) return;
      if (s === 'cancel') return closeSheet();
      if (s === 'del') { if (confirm('Stop tracking the current account?')) { delete D.current; closeSheet(); commit(); } return; }
      if (!edit && val('bal') === '') return toast('Enter the balance');
      const bal = +val('bal');
      D.current ||= {}; D.current.name = val('name').trim() || 'Current account'; D.current.logo = cleanLogo(val('logo')); D.current.overdraft = val('od') === '' ? null : +val('od');
      if (edit) { closeSheet(); commit(); return; }
      currentBalance(bal);
    };
  });
}
// Ask which recent unticked bills have already gone out, so they aren't taken off twice
function currentBalance(prefill) {
  const t = today(), recent = keys().flatMap(k => D.periods[k].items.map(i => ({ ...i, k }))).filter(i => !i.paid && i.kind === 'out' && i.date <= t && i.date >= addDays(t, -40) && Core.fromCurrent(D, i)).sort((x, y) => y.date.localeCompare(x.date));
  openSheet(`<h3>Actual balance</h3>
    <div class="frow">${F('Balance (£)', `<input name="bal" type="number" step="0.01" inputmode="decimal" value="${prefill ?? ''}">`)}${F('Note', `<input name="note" placeholder="optional">`)}</div>
    ${recent.length ? `<div class="field"><label>Have these already gone out?</label><p class="sub" style="margin:0 0 6px">Tick any that are already in that balance — they’ll be marked paid.</p>${recent.map(i => `<label class="srow"><input type="checkbox" data-gone="${esc(i.id)}" checked><span><b>${esc(i.label || payee(i.payee).name)}</b> <small class="sub">due ${fmtDate(i.date, false)}</small></span><b class="num">${money(i.amount, { pence: true })}</b></label>`).join('')}</div>` : ''}
    <div class="sheet-actions"><button class="btn" data-s="cancel">Cancel</button><button class="btn primary" data-s="save">Save</button></div>`, (el) => {
    el.onclick = (e) => {
      const s = e.target.closest('[data-s]')?.dataset.s; if (!s) return;
      if (s === 'cancel') return closeSheet();
      if (val('bal') === '') return toast('Enter the balance');
      const gone = $$('[data-gone]', el).filter(x => x.checked).map(x => x.dataset.gone);
      const r = Core.setCurrentBalance(D, +val('bal'), { alreadyPaid: gone, note: val('note').trim() });
      closeSheet(); commit();
      toast(r.difference == null ? 'Balance saved' : Math.abs(r.difference) < 0.01 ? 'Spot on — matches the plan' : `${r.difference < 0 ? money(-r.difference, { pence: true }) + ' more spent' : money(r.difference, { pence: true }) + ' more'} than the plan expected`);
    };
  });
}
function currentMove() {
  openSheet(`<h3>Spending or money in</h3>
    <p class="sub" style="margin-top:-8px">For things that aren’t in the plan. Use a minus amount for spending, e.g. −40.</p>
    <div class="frow">${F('Amount (£)', `<input name="amt" type="number" step="0.01" inputmode="decimal" placeholder="-40">`)}${F('Date', `<input name="date" type="date" value="${today()}">`)}</div>
    <div class="frow">${F('What for', `<input name="note" placeholder="e.g. Tesco">`)}<div></div></div>
    <div class="sheet-actions"><button class="btn" data-s="cancel">Cancel</button><button class="btn primary" data-s="save">Add</button></div>`, (el) => {
    el.onclick = (e) => {
      const s = e.target.closest('[data-s]')?.dataset.s; if (!s) return;
      if (s === 'cancel') return currentSheet();
      if (!+val('amt')) return toast('Enter the amount');
      (D.current.moves ||= []).push({ id: uid(), date: val('date') || today(), amount: Math.round(+val('amt') * 100) / 100, note: val('note').trim() });
      commit(); currentSheet();
    };
  });
}

// ---- savings & pensions
const HOLD_COLORS = ['#2f6f5e', '#c9893a', '#5b7cfa', '#b4534a', '#8b5cf6', '#14b8a6', '#ec4899', '#64748b'];
const TYPE_COLOR = { sipp: '#5b7cfa', workplace: '#8b5cf6', stocks_isa: '#2f6f5e', cash_isa: '#14b8a6', lisa: '#c9893a', invest: '#0f766e', savings: '#0ea5e9', other: '#64748b', vehicle: '#b4534a', property: '#7c5e3c', asset: '#475569' };
const accounts = () => ((D.savings ||= { accounts: [] }).accounts ||= []);
const debtsToday = () => sum(D.debts.map(d => debtStats(d).now));
const pct = (n) => n == null ? '—' : `${Math.round(n * 10) / 10}%`;
function holdingsBar(hs, total) {
  if (!hs?.length) return '';
  const cs = hs.map((h, i) => ({ ...h, c: HOLD_COLORS[i % HOLD_COLORS.length] }));
  return `<div class="hbar">${cs.map(h => `<i style="width:${+h.pct || 0}%;background:${h.c}" title="${esc(h.ticker)} ${h.pct}%"></i>`).join('')}</div>
    <div class="hlegend">${cs.map(h => `<span><i style="background:${h.c}"></i><b>${esc(h.ticker || h.name)}</b> ${h.pct}%<small class="sub"> · ${money(Math.round(total * h.pct / 100))}</small></span>`).join('')}</div>`;
}
function vSavings() {
  const t = today(), L = accounts(), dNow = debtsToday();
  const S = Core.savingsSummary(D, { t, debtsNow: dNow }), P = Core.pensionStats(D), isa = S.isa;
  const ty = Core.taxYearOf(t), tyEnd = `${ty + 1}-04-05`, daysLeft = Math.round((parse(tyEnd) - parse(t)) / 864e5);
  const cards = L.map(a => {
    const v = Core.accountValue(D, a, t), info = S.accounts.find(x => x.id === a.id);
    const p = { name: a.name, logo: a.logo, color: TYPE_COLOR[a.type] };
    const pts = [...(a.balances || []).filter(b => b.date <= t).map(b => ({ bal: +b.value })), ...(v.estimated ? [{ bal: v.value }] : [])];
    const g = Core.growthOf(a), asset = Core.isAsset(a);
    const chg = (gr) => asset ? `${gr >= 0 ? '+' : '−'}${money(Math.abs(gr))} assumed ${g < 0 ? `depreciation at ${-g}%` : `change at ${g}%`} a year` : `${gr >= 0 ? '+' : '−'}${money(Math.abs(gr))} assumed growth at ${g}%`;
    return `<div class="card acct">
      <div class="top">${logo(p, 'lg')}<div style="flex:1;min-width:0"><b>${esc(a.name)}</b><div class="sub">${esc(Core.SAVINGS_TYPES[a.type] || a.type)}${a.provider ? ' · ' + esc(a.provider) : ''}${asset && a.note ? ' · ' + esc(a.note) : ''}</div></div>
        <div style="text-align:right"><div class="value num" style="font:600 24px var(--serif)">${money(v.value, { pence: true })}</div>
        <div class="sub">${v.estimated ? '<span class="badge est">estimate</span>' : v.last ? 'as of ' + dLabel(v.last.date) : ''}</div></div></div>
      ${v.last ? `<div class="sub" style="margin-top:8px">${v.estimated ? `Last balance ${money(+v.last.value, { pence: true })} on ${dLabel(v.last.date)}${v.last.estimate ? ' (rough)' : ''}${v.added ? ` · +${money(v.added, { pence: true })} paid in${a.fromPayslips ? ' from payslips' : ''}` : ''}${Math.abs(v.growth) >= 0.5 ? ` · ${chg(v.growth)}` : ''}${v.last.mileage ? ` · ${v.last.mileage.toLocaleString('en-GB')} miles then` : ''}`
        : v.change != null ? `<span class="${v.change >= 0 ? 'pos' : 'neg'}">${v.change >= 0 ? '+' : '−'}${money(Math.abs(v.change), { pence: true })}${v.change_pct != null ? ` (${v.change_pct >= 0 ? '+' : ''}${v.change_pct}%)` : ''}</span> since the ${asset ? 'valuation' : 'balance'} before${v.last.mileage ? ` · ${v.last.mileage.toLocaleString('en-GB')} miles` : ''}` : asset ? `First valuation${v.last.mileage ? ` · ${v.last.mileage.toLocaleString('en-GB')} miles` : ''}` : 'First balance recorded'}</div>` : `<div class="sub" style="margin-top:8px">No balance yet — add one.</div>`}
      ${holdingsBar(info.holdings, v.value)}
      ${info.costs ? (() => { const c = info.costs, src = { valuations: 'from its valuations', default: 'assumed', set: 'your rate' }[c.depreciation_from]; return `<div class="asset-costs">
        ${c.bills.length ? `<div class="mini-row"><span><b>Running costs</b></span><b class="num">${money(Math.round(c.running_per_month))}<small class="sub">/month</small></b></div>
        ${c.bills.map(b => `<div class="mini-row"><span>${esc(b.name)}</span><span class="num">${money(Math.round(b.per_year))}<small class="sub">/yr</small></span></div>`).join('')}
        <div class="mini-row"><span>Total</span><span class="num">${money(Math.round(c.running_per_year))}<small class="sub">/yr</small></span></div>` : `<div class="sub">Tag its bills (insurance, tax, MOT…) with Edit to see running costs.</div>`}
        ${c.depreciation_per_year ? `<div class="mini-row" style="margin-top:6px"><span>Value lost <small class="sub">${-c.depreciation_rate_pct}% a year, ${src}</small></span><span class="num">${money(Math.round(c.depreciation_per_year))}<small class="sub">/yr</small></span></div>
        ${c.bills.length ? `<div class="sub">With value lost, it costs ${money(Math.round(c.per_month))} a month to own · ${money(Math.round(c.paid_last_12_months))} of its bills paid in the last 12 months</div>` : ''}` : c.bills.length ? `<div class="sub">${money(Math.round(c.paid_last_12_months))} of its bills paid in the last 12 months</div>` : ''}
      </div>`; })() : ''}
      ${a.sync ? `<div class="sub" style="margin-top:8px">Synced with Trading 212 ${ago(a.sync.at)}${a.sync.invested ? ` · paid in ${money(Math.round(a.sync.invested))}, ${a.sync.gain >= 0 ? '+' : '−'}${money(Math.abs(Math.round(a.sync.gain)))} gain` : ''}${(() => { const dv = sum((a.dividends || []).filter(x => Core.taxYearOf(x.date) === Core.taxYearOf(t)).map(x => x.amount)); return dv ? ` · ${money(dv, { pence: true })} dividends this tax year` : ''; })()}</div>` : ''}
      ${spark(pts)}
      <div class="row-btns" style="margin-top:12px"><button class="btn sm primary" data-act="sv-bal" data-id="${esc(a.id)}">${asset ? 'Update value' : 'Update balance'}</button>${asset ? '' : `<button class="btn sm" data-act="sv-add" data-id="${esc(a.id)}">${Core.isPension(a) && a.fromPayslips ? 'Add extra payment' : 'Add payment'}</button>`}<button class="btn sm ghost" data-act="sv-edit" data-id="${esc(a.id)}">Edit</button>${a.sync ? `<button class="btn sm ghost" data-act="t212-sync">↻ Sync</button>` : ''}</div>
    </div>`;
  }).join('');
  const pensionPart = P ? (() => {
    const cur = P.years.find(y => y.start === ty) || P.years[P.years.length - 1], T = P.totals, L2 = P.latest;
    const rows = P.years.map(y => `<tr><td><b>${y.tax_year}</b></td><td>${y.payslips}</td><td>${money(y.employee)}</td><td>${y.employer_known ? money(y.employer) : '<span class="sub">—</span>'}</td><td><b>${money(y.total)}</b></td><td>${pct(y.employee_pct_of_basic)}</td><td>${pct(y.employer_pct_of_basic)}</td><td>${money(y.tax_saved)}</td><td>${P.sacrifice || y.ni_saved ? money(y.ni_saved) : '—'}</td></tr>`).join('');
    const maxY = Math.max(...P.years.map(y => y.total)) || 1;
    return `<h2>Workplace pension, from payslips</h2>
    <div class="grid g4">
      <div class="card stat hero"><div class="label">Paid in ${cur.tax_year}</div><div class="value num">${money(Math.round(cur.total))}</div><div class="hint">you ${money(Math.round(cur.employee))} · employer ${cur.employer_known ? money(Math.round(cur.employer)) : '—'}</div></div>
      <div class="card stat"><div class="label">Each month now</div><div class="value num">${money(Math.round((L2.employee || 0) + (L2.employer || 0)))}</div><div class="hint">you ${money(L2.employee, { pence: true })}${L2.employee_pct != null ? ` (${pct(L2.employee_pct)})` : ''} · employer ${L2.employer != null ? money(L2.employer, { pence: true }) + (L2.employer_pct != null ? ` (${pct(L2.employer_pct)})` : '') : '—'}</div></div>
      <div class="card stat"><div class="label">Since ${monthYear(P.from)}</div><div class="value num">${money(Math.round(T.total))}</div><div class="hint">you ${money(Math.round(T.employee))} · employer ${money(Math.round(T.employer))}</div></div>
      <div class="card stat"><div class="label">Saved by ${P.sacrifice ? 'salary sacrifice' : 'tax relief'}</div><div class="value num pos">${money(Math.round(T.tax_saved + T.ni_saved))}</div><div class="hint">≈ tax ${money(Math.round(T.tax_saved))}${P.sacrifice ? ` · NI ${money(Math.round(T.ni_saved))}` : ''}</div></div>
    </div>
    <div class="card" style="margin-top:14px"><div class="head" style="margin-bottom:8px"><b class="note-hand" style="font-size:22px">Per tax year</b><div class="legend"><span><i style="background:var(--accent)"></i>You</span><span><i style="background:var(--gold)"></i>Employer</span></div></div>
      <div class="pbars">${P.years.map(y => `<div class="pb"><div class="stack" style="height:${y.total / maxY * 100}%"><i style="flex:${y.employer};background:var(--gold)"></i><i style="flex:${y.employee};background:var(--accent)"></i></div><small>${y.tax_year}</small></div>`).join('')}</div></div>
    <div class="card" style="overflow-x:auto;padding:10px 16px;margin-top:14px"><table class="ptable"><tr><th>Year</th><th>Slips</th><th>You</th><th>Employer</th><th>Total</th><th>You % basic</th><th>Employer % basic</th><th>≈ Tax saved</th><th>≈ NI saved</th></tr>${rows}</table></div>
    ${P.missing_employer ? `<p class="sub">${P.missing_employer} payslip${P.missing_employer > 1 ? 's have' : ' has'} no employer figure — open ${P.missing_employer > 1 ? 'them' : 'it'} on the Pay page to add it.</p>` : ''}
    <p class="sub">Tax and NI saved are estimates: 20%/40% income tax and your NI rate at the time${P.sacrifice ? ' (salary sacrifice saves NI as well)' : ''}.</p>`;
  })() : '';
  return `
  <div class="head"><div><h1>Savings</h1><div class="sub">ISAs, pensions, savings and things you own. Values between updates are estimates: last balance + money paid in + assumed growth (or a car's depreciation).</div></div><div class="row-btns"><button class="btn primary" data-act="sv-edit">＋ Add account</button></div></div>
  <div class="grid g4">
    <div class="card stat hero"><div class="label">Saved & invested</div><div class="value num">${money(Math.round(S.total))}</div><div class="hint">${L.filter(a => !Core.isAsset(a)).length} account${L.filter(a => !Core.isAsset(a)).length === 1 ? '' : 's'}${S.estimated ? ' · includes estimates' : ''}</div></div>
    <div class="card stat"><div class="label">Pensions</div><div class="value num">${money(Math.round(S.pensions))}</div><div class="hint">${S.pension_paid_in_this_year ? money(Math.round(S.pension_paid_in_this_year)) + ' paid in this tax year' : 'locked away until 57'}</div></div>
    <div class="card stat"><div class="label">ISAs</div><div class="value num">${money(Math.round(S.isas))}</div><div class="hint">${S.other ? money(Math.round(S.other)) + ' other savings' : 'tax-free'}</div></div>
    <div class="card stat"><div class="label">Net worth</div><div class="value num ${S.net_worth >= 0 ? 'pos' : 'neg'}">${money(Math.round(S.net_worth))}</div><div class="hint">savings${S.assets ? ` + ${money(Math.round(S.assets))} assets` : ''} − ${money(Math.round(dNow))} debts</div></div>
  </div>
  ${L.some(Core.isIsa) || isa.used ? `<div class="card" style="margin-top:14px">
    <div class="head" style="margin-bottom:8px;align-items:baseline"><b>ISA allowance ${isa.tax_year}</b><span class="sub">${money(isa.used)} of ${money(isa.allowance)} used · <b>${money(isa.left)}</b> left · ${daysLeft} days to 5 April</span></div>
    <div class="bar"><i style="width:${Math.min(100, isa.used / isa.allowance * 100)}%;${isa.over ? 'background:var(--out)' : ''}"></i></div>
    ${isa.accounts.filter(x => x.paid_in).length ? `<div class="sub" style="margin-top:8px">${isa.accounts.filter(x => x.paid_in).map(x => `${esc(x.name)} ${money(x.paid_in)}`).join(' · ')}</div>` : `<div class="sub" style="margin-top:8px">Record payments into your ISAs with “Add payment” to track the allowance.</div>`}
    ${isa.over ? `<div class="neg" style="margin-top:6px"><b>Over the allowance by ${money(isa.used - isa.allowance)}</b></div>` : ''}
  </div>` : ''}
  <div class="grid g2" style="margin-top:16px" id="acct-grid">${cards || `<div class="card taped" style="grid-column:1/-1;text-align:center"><div class="empty">No accounts yet.<br>Add your ISAs, pensions and savings to see everything in one place.</div><button class="btn primary" data-act="sv-edit">＋ Add account</button></div>`}</div>
  ${L.some(Core.isPension) ? retirementPart() : ''}
  ${pensionPart}`;
}
function editAccount(id) {
  const ex = id ? accounts().find(a => a.id === id) : null;
  const a = ex ? JSON.parse(JSON.stringify(ex)) : { id: uid(), name: '', type: 'stocks_isa', provider: '', logo: '', balances: [], contributions: [], holdings: [] };
  let hold = (a.holdings || []).map(h => ({ ...h }));
  const holdRows = () => (hold.length ? hold.map((h, i) => `<div class="frow" style="grid-template-columns:1fr 2fr .8fr auto;gap:6px;margin-bottom:6px" data-hi="${i}"><input data-hf="ticker" value="${esc(h.ticker || '')}" placeholder="VWRP"><input data-hf="name" value="${esc(h.name || '')}" placeholder="Fund name (optional)"><input data-hf="pct" type="number" step="0.1" value="${esc(h.pct ?? '')}" placeholder="%"><button type="button" class="btn sm ghost danger" data-hdel="${i}">✕</button></div>`).join('') : '<p class="sub" style="margin:0 0 8px">No funds listed.</p>')
    + (hold.length ? `<div class="sub" id="hsum">Adds up to ${Math.round(sum(hold.map(h => +h.pct || 0)) * 10) / 10}%</div>` : '');
  openSheet(`<h3>${ex ? 'Edit account' : 'New account'}</h3>
    <div class="frow">${F('Name', `<input name="name" value="${esc(a.name)}" placeholder="e.g. Trading 212 SIPP">`)}${F('Type', `<select name="type">${Object.entries(Core.SAVINGS_TYPES).map(([k, l]) => `<option value="${k}" ${k === a.type ? 'selected' : ''}>${l}</option>`).join('')}</select>`)}</div>
    <div class="frow">${F('Provider', `<input name="provider" value="${esc(a.provider || '')}" placeholder="e.g. Trading 212">`)}${F('Logo', `<input name="logo" value="${esc(a.logo || '')}" placeholder="e.g. trading212.com">`)}</div>
    ${ex ? '' : `<div class="frow">${F('Balance now (£)', `<input name="bal" type="number" step="0.01" inputmode="decimal">`)}${F('On', `<input name="balDate" type="date" value="${today()}">`)}</div>`}
    <div class="frow">${F('Assumed growth % a year', `<input name="growth" type="number" step="0.1" value="${esc(a.growth ?? '')}" placeholder="${a.type === 'workplace' ? '5' : a.type === 'vehicle' ? '-10' : '0'}">`, 'Used to estimate between updates. Interest rate for cash; negative for something that loses value. Leave blank on a car to use its own valuations (first and latest), or 10% a year without them.')}<div></div></div>
    <div id="wp-opts">
      <label class="toggle"><input type="checkbox" name="fromPayslips" ${a.fromPayslips ? 'checked' : ''}> Add pension contributions from my payslips (you + employer)</label>
      <label class="toggle"><input type="checkbox" name="incl" ${a.employerIncludesSacrifice ? 'checked' : ''}> The payslip’s employer figure already includes my sacrificed amount</label>
    </div>
    <div id="sipp-opts"><label class="toggle"><input type="checkbox" name="relief" ${a.relief !== false ? 'checked' : ''}> Add 25% tax relief to payments I make (relief at source)</label></div>
    <div class="frow" id="asset-opts">${F('Details', `<input name="note" value="${esc(a.note || '')}" placeholder="e.g. 2014 Golf GTI DSG, 5 door">`)}<div></div></div>
    <div class="field" id="bill-opts"><label>Bills that belong to it</label><div class="billpick">${(() => {
      const outs = [...new Set(D.recurring.filter(r => (r.kind || 'out') === 'out').map(r => r.payee))];
      const pre = a.bills || (ex ? [] : outs.filter(c => (D.payees[c]?.category === 'Car') || /car|vehicle|mot\b/i.test(D.payees[c]?.name || '')));
      return outs.map(c => `<label><input type="checkbox" name="bill" value="${esc(c)}" ${pre.includes(c) ? 'checked' : ''}> ${esc(D.payees[c]?.name || c)}</label>`).join('') || '<span class="sub">No recurring bills yet.</span>';
    })()}</div><div class="sub">Their yearly cost plus depreciation is what it costs to own.</div></div>
    <div class="field" id="fund-opts"><label>Funds</label><div id="hold-rows">${holdRows()}</div><button type="button" class="btn sm" data-hadd>＋ Add fund</button></div>
    <div class="sheet-actions">${ex ? '<button class="btn danger" data-s="del">Delete</button>' : ''}<button class="btn" data-s="cancel">Cancel</button><button class="btn primary" data-s="save">Save</button></div>`, (el) => {
    const readHold = () => $$('#hold-rows [data-hi]', el).forEach(row => { const h = hold[+row.dataset.hi], g = (f) => row.querySelector(`[data-hf="${f}"]`).value; h.ticker = g('ticker').trim().toUpperCase(); h.name = g('name').trim(); h.pct = +g('pct') || 0; });
    const showOpts = () => { const ty = val('type'); $('#wp-opts', el).hidden = ty !== 'workplace'; $('#sipp-opts', el).hidden = ty !== 'sipp' && ty !== 'lisa';
      const as = Core.ASSET_TYPES.includes(ty); $('#asset-opts', el).hidden = !as; $('#bill-opts', el).hidden = !as; $('#fund-opts', el).hidden = as;
      $('[name=growth]', el).placeholder = ty === 'workplace' ? '5' : ty === 'vehicle' ? '-10' : '0'; };
    el.onchange = (e) => { if (e.target.name === 'type') showOpts(); };
    el.oninput = (e) => { if (e.target.dataset.hf === 'pct') { readHold(); const s = $('#hsum', el); if (s) s.textContent = `Adds up to ${Math.round(sum(hold.map(h => +h.pct || 0)) * 10) / 10}%`; } };
    showOpts();
    el.onclick = (e) => {
      if (e.target.closest('[data-hadd]')) { readHold(); hold.push({ ticker: '', name: '', pct: hold.length ? 0 : 100 }); $('#hold-rows', el).innerHTML = holdRows(); return; }
      const hd = e.target.closest('[data-hdel]'); if (hd) { readHold(); hold.splice(+hd.dataset.hdel, 1); $('#hold-rows', el).innerHTML = holdRows(); return; }
      const s = e.target.closest('[data-s]')?.dataset.s; if (!s) return;
      if (s === 'cancel') return closeSheet();
      if (s === 'del') { if (confirm(`Delete ${a.name} and its history?`)) { D.savings.accounts = accounts().filter(x => x.id !== id); closeSheet(); commit(); } return; }
      readHold();
      Object.assign(a, { name: val('name').trim() || Core.SAVINGS_TYPES[val('type')], type: val('type'), provider: val('provider').trim(), logo: cleanLogo(val('logo')),
        growth: val('growth') === '' ? null : +val('growth'), holdings: hold.filter(h => h.ticker || h.name) });
      const chk = (n) => el.querySelector(`[name=${n}]`).checked;
      if (a.type === 'workplace') { a.fromPayslips = chk('fromPayslips'); a.employerIncludesSacrifice = chk('incl'); } else { delete a.fromPayslips; delete a.employerIncludesSacrifice; }
      if (a.type === 'sipp' || a.type === 'lisa') a.relief = chk('relief'); else delete a.relief;
      if (a.growth == null) delete a.growth;
      if (Core.ASSET_TYPES.includes(a.type)) { a.note = val('note').trim(); if (!a.note) delete a.note; a.holdings = [];
        a.bills = $$('[name=bill]:checked', el).map(x => x.value); if (!a.bills.length) delete a.bills; } else delete a.bills;
      if (!ex && val('bal') !== '') a.balances = [{ date: val('balDate') || today(), value: Math.round(+val('bal') * 100) / 100 }];
      if (ex) Object.assign(ex, a); else accounts().push(a);
      closeSheet(); commit();
    };
  });
}
function editBalance(id) {
  const a = accounts().find(x => x.id === id); if (!a) return;
  const v = Core.accountValue(D, a, today());
  const hist = () => [...(a.balances || [])].reverse().slice(0, 12).map(b => `<div class="mini-row"><span>${dLabel(b.date)}${b.estimate ? ' <span class="badge est">rough</span>' : ''}${b.mileage ? ` <small class="sub">${b.mileage.toLocaleString('en-GB')} mi</small>` : ''}${b.note ? ` <small class="sub">${esc(b.note)}</small>` : ''}</span><b class="num">${money(+b.value, { pence: true })}</b><button type="button" class="btn sm ghost danger" data-bdel="${esc(b.date)}">✕</button></div>`).join('') || '<p class="sub">None yet.</p>';
  openSheet(`<h3>${esc(a.name)} balance</h3>
    ${v.estimated ? `<p class="sub" style="margin-top:-8px">Estimated now: <b>${money(v.value, { pence: true })}</b>. ${Core.isAsset(a) ? "Enter a fresh valuation (e.g. Parkers or Auto Trader)." : "Enter the real figure from the app or statement."}</p>` : ''}
    <div class="frow">${F('Value (£)', `<input name="value" type="number" step="0.01" inputmode="decimal" placeholder="${v.value}">`)}${F('On', `<input name="date" type="date" value="${today()}">`)}</div>
    <div class="frow">${F('Note', `<input name="note" placeholder="${a.type === 'vehicle' ? 'e.g. Parkers private price' : 'optional'}">`)}${a.type === 'vehicle' ? F('Mileage', `<input name="mileage" type="number" step="1" inputmode="numeric" placeholder="${(a.balances || []).at(-1)?.mileage || ''}">`) : '<div></div>'}</div>
    <label class="toggle"><input type="checkbox" name="estimate"> This is a rough figure</label>
    <div class="field"><label>History</label><div id="bal-hist">${hist()}</div></div>
    <div class="sheet-actions"><button class="btn" data-s="cancel">Close</button><button class="btn primary" data-s="save">Save balance</button></div>`, (el) => {
    el.onclick = (e) => {
      const bd = e.target.closest('[data-bdel]'); if (bd) { if (confirm('Remove this balance?')) { a.balances = a.balances.filter(b => b.date !== bd.dataset.bdel); commit(); $('#bal-hist', el).innerHTML = hist(); } return; }
      const s = e.target.closest('[data-s]')?.dataset.s; if (!s) return;
      if (s === 'cancel') return closeSheet();
      if (val('value') === '') return toast('Enter the value');
      const date = val('date') || today();
      a.balances = (a.balances || []).filter(b => b.date !== date);
      a.balances.push({ date, value: Math.round(+val('value') * 100) / 100, ...(el.querySelector('[name=estimate]').checked ? { estimate: true } : {}), ...(val('note').trim() ? { note: val('note').trim() } : {}), ...(el.querySelector('[name=mileage]') && +val('mileage') > 0 ? { mileage: Math.round(+val('mileage')) } : {}) });
      a.balances.sort((x, y) => x.date.localeCompare(y.date));
      closeSheet(); commit(); toast(`${a.name}: ${money(+val('value'), { pence: true })}`);
    };
  });
}
function editContribution(id) {
  const a = accounts().find(x => x.id === id); if (!a) return;
  const isa = Core.isIsa(a), relief = Core.reliefAtSource(a);
  const hist = () => [...(a.contributions || [])].reverse().slice(0, 15).map(c => `<div class="mini-row"><span>${dLabel(c.date)} <small class="sub">${esc(c.kind || 'personal')}${c.note ? ' · ' + esc(c.note) : ''}</small></span><b class="num">${money(+c.amount, { pence: true })}</b><button type="button" class="btn sm ghost danger" data-cdel="${esc(c.id || '')}" data-cd="${esc(c.date)}" data-ca="${c.amount}">✕</button></div>`).join('') || '<p class="sub">None yet.</p>';
  openSheet(`<h3>Pay into ${esc(a.name)}</h3>
    <p class="sub" style="margin-top:-8px">${isa ? `Counts toward your ${money(Core.ISA_ALLOWANCE)} ISA allowance.` : relief ? '25% tax relief is added on top automatically.' : a.fromPayslips ? 'Payslip contributions are added automatically — use this for anything extra.' : 'Added to the estimate until you next update the balance.'} Use a minus amount for a withdrawal.</p>
    <div class="frow">${F('Amount (£)', `<input name="amount" type="number" step="0.01" inputmode="decimal">`)}${F('Date', `<input name="date" type="date" value="${today()}">`)}</div>
    <div class="frow">${F('Kind', `<select name="kind"><option value="personal">My money</option><option value="employer">Employer</option><option value="relief">Tax relief / bonus</option></select>`)}${F('Note', `<input name="note" placeholder="optional">`)}</div>
    <div class="field"><label>Recent payments</label><div id="c-hist">${hist()}</div></div>
    <div class="sheet-actions"><button class="btn" data-s="cancel">Close</button><button class="btn primary" data-s="save">Add</button></div>`, (el) => {
    el.onclick = (e) => {
      const cd = e.target.closest('[data-cd]'); if (cd) { const i = a.contributions.findIndex(c => (cd.dataset.cdel && c.id === cd.dataset.cdel) || (c.date === cd.dataset.cd && String(c.amount) === cd.dataset.ca)); if (i >= 0 && confirm('Remove this payment?')) { a.contributions.splice(i, 1); commit(); $('#c-hist', el).innerHTML = hist(); } return; }
      const s = e.target.closest('[data-s]')?.dataset.s; if (!s) return;
      if (s === 'cancel') return closeSheet();
      if (!+val('amount')) return toast('Enter the amount');
      (a.contributions ||= []).push({ id: uid(), date: val('date') || today(), amount: Math.round(+val('amount') * 100) / 100, kind: val('kind'), ...(val('note').trim() ? { note: val('note').trim() } : {}) });
      a.contributions.sort((x, y) => x.date.localeCompare(y.date));
      closeSheet(); commit(); toast('Payment added');
    };
  });
}

// ---- pay: history, payslips, calculator
let payTab = null, slipYear = null;
const monthYear = (d) => `${MONTHS[+d.slice(5, 7) - 1]} ${d.slice(0, 4)}`;
const uploadButtons = () => `<label class="btn primary">⇪ Upload payslips<input type="file" id="slip-file" accept="application/pdf,.pdf" multiple hidden></label><label class="btn">Import CSV<input type="file" id="slip-csv" accept=".csv,text/csv,text/plain" hidden></label><button class="btn" data-act="add-slip">Enter manually</button>`;
function vPay() {
  const tab = payTab || 'history';
  const tabs = [['history', 'History'], ['slips', 'Payslips'], ['calc', 'Calculator']];
  return `<div class="head"><div><h1>Pay</h1><div class="sub">${tab === 'history' ? 'How your pay has changed, from your payslips' : tab === 'slips' ? 'Every payslip, by tax year (6 April – 5 April)' : 'Take-home calculator'}</div></div>
    <div class="seg">${tabs.map(([k, l]) => `<button data-act="pay-tab" data-t="${k}" class="${k === tab ? 'on' : ''}">${l}</button>`).join('')}</div></div>
    ${tab === 'history' ? vHistory() : tab === 'slips' ? vPayslips() : vCalc()}`;
}
function vCalc() {
  const p = D.pay, R = p.rates;
  const num = (n, l, v, help = '', step = 'any') => `<div class="field"><label>${l}</label><input type="number" inputmode="decimal" step="${step}" name="${n}" value="${esc(v)}">${help ? `<div class="help">${help}</div>` : ''}</div>`;
  return `
  <p class="sub" style="margin:-6px 0 16px">An estimate of UK take-home pay (England, Wales & NI tax bands). The rates are editable below.</p>
  <div class="grid g2">
    <div class="card" id="payform">
      <div class="frow">${num('salary', 'Annual salary', p.salary)}${num('benefits', 'Taxable benefits (P11D)', p.benefits, 'Taxed but not paid as cash')}</div>
      <div class="frow">${num('pensionPct', 'Pension %', p.pensionPct)}
        <div class="field"><label>Pension type</label><select name="pensionType">${[['sacrifice', 'Salary sacrifice'], ['netpay', 'Net pay'], ['ras', 'Relief at source']].map(([v, l]) => `<option value="${v}" ${p.pensionType === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div></div>
      <div class="frow">${num('allowance', 'Tax-free allowance', p.allowance, 'Tax code × 10 (e.g. 1285L → 12,850)')}${num('otherDeductions', 'Other deductions / yr', p.otherDeductions, 'Student loan, union, etc.')}</div>
      <details><summary class="sub" style="cursor:pointer">Tax & NI rates (2027/28 defaults)</summary><div style="margin-top:12px">
        <div class="frow">${num('r.basicLimit', 'Basic band (taxable £)', R.basicLimit)}${num('r.higherLimit', 'Additional rate from', R.higherLimit)}</div>
        <div class="frow">${num('r.basic', 'Basic %', R.basic)}${num('r.higher', 'Higher %', R.higher)}</div>
        <div class="frow">${num('r.additional', 'Additional %', R.additional)}${num('r.taperFrom', 'Allowance taper from', R.taperFrom)}</div>
        <div class="frow">${num('r.niPT', 'NI primary threshold', R.niPT)}${num('r.niUEL', 'NI upper limit', R.niUEL)}</div>
        <div class="frow">${num('r.niMain', 'NI main %', R.niMain)}${num('r.niUpper', 'NI upper %', R.niUpper)}</div>
      </div></details>
    </div>
    <div class="card" id="payout"></div>
  </div>`;
}

function vHistory() {
  const H = Core.earningsHistory(D);
  if (!H) return `<div class="card taped" style="margin-top:14px;text-align:center"><div class="empty">No payslips yet.<br>Upload your old payslips — select them all at once — or import a spreadsheet to see how your pay has changed over the years.</div>
    <div class="row-btns" style="justify-content:center">${uploadButtons()}</div>
    <p class="sub" style="margin-top:14px">CSV columns: <b>date, gross, tax, ni, pension, net</b> — optional <b>basic, overtime, bonus, student_loan, tax_code</b>.</p></div>`;
  const T = H.totals, rises = [...H.rises].reverse();
  const yrRows = H.years.map(y => `<tr><td><b>${y.tax_year}</b>${y.complete ? '' : ' <span class="badge" title="Fewer than 12 payslips">part</span>'}</td><td>${y.payslips}</td><td>${money(y.gross)}</td><td>${money(y.tax)}</td><td>${money(y.ni)}</td><td>${money(y.pension)}</td><td class="pos"><b>${money(y.net)}</b></td><td>${money(y.avg_net_month)}</td>
    <td>${y.gross_change_pct == null ? '<span class="sub">—</span>' : `<span class="${y.gross_change_pct >= 0 ? 'pos' : 'neg'}">${y.gross_change_pct >= 0 ? '+' : ''}${y.gross_change_pct}%</span>`}</td></tr>`).join('');
  return `
  <div class="grid g4">
    <div class="card stat hero"><div class="label">Basic salary now</div><div class="value num">${H.basic_now ? money(Math.round(H.basic_now.yearly)) : money(Math.round(H.years[H.years.length - 1].avg_gross_month * 12))}</div><div class="hint">${H.basic_now ? `a year · since ${monthYear(H.basic_now.since)}` : 'a year (from average gross)'}</div></div>
    <div class="card stat"><div class="label">Pay growth</div><div class="value num ${H.basic_growth_pct >= 0 ? 'pos' : 'neg'}">${H.basic_growth_pct == null ? '—' : (H.basic_growth_pct >= 0 ? '+' : '') + H.basic_growth_pct + '%'}</div><div class="hint">${H.basic_start ? `since ${monthYear(H.basic_start.date)}${H.basic_growth_per_year_pct != null ? ` · ${H.basic_growth_per_year_pct}% a year` : ''}` : 'needs basic salary on payslips'}</div></div>
    <div class="card stat"><div class="label">Earned (gross)</div><div class="value num">${money(Math.round(T.gross))}</div><div class="hint">${H.payslips} payslip${H.payslips === 1 ? "" : "s"} · ${monthYear(H.from)} – ${monthYear(H.to)}</div></div>
    <div class="card stat"><div class="label">Taken home</div><div class="value num pos">${money(Math.round(T.net))}</div><div class="hint">tax & NI ${money(Math.round(T.tax + T.ni))} · pension ${money(Math.round(T.pension))}</div></div>
  </div>
  <div class="card" style="margin-top:16px">
    <div class="head" style="margin-bottom:6px;align-items:center"><b class="note-hand" style="font-size:22px">Month by month</b><div class="legend"><span><i style="background:var(--ink)"></i>Gross</span><span><i style="background:var(--in)"></i>Take-home</span>${H.basic_now ? '<span><i style="background:var(--accent)"></i>Basic salary</span>' : ''}</div></div>
    ${historyChart(H)}
  </div>
  <h2>Tax years</h2><div class="card" style="overflow-x:auto;padding:10px 16px"><table class="ptable"><tr><th>Year</th><th>Slips</th><th>Gross</th><th>Tax</th><th>NI</th><th>Pension</th><th>Net</th><th>Net / month</th><th>Gross change</th></tr>${yrRows}</table></div>
  ${payExtrasPart()}
  <h2>Pay rises</h2><div class="card">${rises.length ? `<ul class="timeline">${rises.map(r => `<li class="${r.change < 0 ? 'down' : ''}"><div class="when">${monthYear(r.date)}</div>
      <div class="what">${r.change >= 0 ? '+' : '−'}${money(Math.abs(r.change), { pence: true })} a month <span class="${r.change >= 0 ? 'pos' : 'neg'}">(${r.pct >= 0 ? '+' : ''}${r.pct}%)</span></div>
      <div class="sub">${money(Math.round(r.yearly_from))} → ${money(Math.round(r.yearly_to))} a year</div></li>`).join('')}</ul>`
      : `<div class="empty" style="padding:14px">${H.basic_now ? 'No changes to your basic salary yet' : 'Pay rises are spotted from the basic salary line on your payslips'}</div>`}</div>
  <h2>Add more</h2><div class="row-btns">${uploadButtons()}</div>`;
}
function payExtrasPart() {
  const P = Core.payBreakdown(D); if (!P) return '';
  const cur = P.years[P.years.length - 1], prev = [...P.years].reverse().find(y => y.complete && y.start < cur.start), L = P.last_12_months, T = P.totals;
  const mx = Math.max(...P.years.map(y => y.total)) || 1;
  const bar = (y) => `<div class="pb" title="${y.tax_year}: basic ${money(Math.round(y.basic))}, overtime ${money(Math.round(y.overtime))}, Share/Success ${money(Math.round(y.bonus))}, holiday sold ${money(Math.round(y.holiday_sold))}, other ${money(Math.round(y.extra))}"><div class="stack" style="height:${y.total / mx * 100}%">
    <i style="flex:${y.extra};background:#9aa5b1"></i><i style="flex:${y.holiday_sold};background:#c77d5a"></i><i style="flex:${y.bonus};background:var(--gold)"></i><i style="flex:${y.overtime};background:var(--in)"></i><i style="flex:${y.basic};background:var(--accent)"></i></div><small>${y.tax_year.replace(/^20/, '')}</small></div>`;
  const rows = P.years.map(y => `<tr><td><b>${y.tax_year}</b>${y.complete ? '' : ' <span class="badge">part</span>'}</td><td>${money(Math.round(y.basic))}</td><td><b>${money(Math.round(y.overtime))}</b></td><td>${y.overtime_on_top_of_basic_pct ? '+' + y.overtime_on_top_of_basic_pct + '%' : '—'}</td><td>${y.overtime_months}/${y.payslips}</td><td class="pos">${money(Math.round(y.overtime_net))}</td><td>${y.bonus ? money(Math.round(y.bonus)) : '—'}</td><td>${y.holiday_sold ? money(Math.round(y.holiday_sold)) : '—'}</td><td>${y.extra ? money(Math.round(y.extra)) : '—'}</td><td><b>${money(Math.round(y.total))}</b></td></tr>`).join('');
  const ex = [...P.extras].reverse().slice(0, 24);
  return `<h2>Overtime &amp; extra pay</h2>
  <div class="grid g4">
    <div class="card stat hero"><div class="label">Overtime ${cur.tax_year}</div><div class="value num">${money(Math.round(cur.overtime))}</div><div class="hint">≈ ${money(Math.round(cur.overtime_net))} take-home · ${cur.overtime_months} of ${cur.payslips} months</div></div>
    <div class="card stat"><div class="label">Last 12 months</div><div class="value num">${money(Math.round(L.overtime))}</div><div class="hint">+${L.overtime_on_top_of_basic_pct}% on top of basic · ${money(Math.round(L.avg_overtime_month))}/mo</div></div>
    <div class="card stat"><div class="label">${prev ? 'Overtime ' + prev.tax_year : 'Overtime in total'}</div><div class="value num">${money(Math.round(prev ? prev.overtime : T.overtime))}</div><div class="hint">${prev ? `${prev.overtime_pct_of_pay}% of that year’s pay` : `≈ ${money(Math.round(T.overtime_net))} take-home`}</div></div>
    <div class="card stat"><div class="label">Share/Success</div><div class="value num">${(() => { const b = P.bonuses[P.bonuses.length - 1]; return b ? money(Math.round(b.amount)) : '—'; })()}</div><div class="hint">${(() => { const b = P.bonuses[P.bonuses.length - 1]; return b ? `${monthYear(b.date)} · ${money(Math.round(T.bonus))} in total` : 'none recorded yet'; })()}${L.holiday_sold ? ` · holiday sold ${money(Math.round(L.holiday_sold))}/yr` : ''}</div></div>
  </div>
  <div class="card" style="margin-top:14px"><div class="head" style="margin-bottom:8px"><b class="note-hand" style="font-size:22px">What made up your pay</b><div class="legend"><span><i style="background:var(--accent)"></i>Basic</span><span><i style="background:var(--in)"></i>Overtime</span><span><i style="background:var(--gold)"></i>Share/Success</span><span><i style="background:#c77d5a"></i>Holiday sold</span><span><i style="background:#9aa5b1"></i>Other</span></div></div>
    <div class="pbars">${P.years.map(bar).join('')}</div>
    <p class="sub">Pay before salary sacrifice, per tax year. Since ${monthYear(P.months[0].date)} overtime has added <b>${money(Math.round(T.overtime))}</b> (≈ ${money(Math.round(T.overtime_net))} after tax and NI), ${T.overtime_on_top_of_basic_pct}% on top of your basic.</p></div>
  <div class="card" style="overflow-x:auto;padding:10px 16px;margin-top:14px"><table class="ptable"><tr><th>Year</th><th>Basic</th><th>Overtime</th><th>On top of basic</th><th>Months</th><th>≈ Take-home</th><th>Share/Success</th><th>Holiday sold</th><th>Other</th><th>Total pay</th></tr>${rows}</table></div>
  ${ex.length ? `<div class="card" style="margin-top:14px"><b>Share/Success and other one-off payments</b><p class="sub" style="margin:4px 0 8px">Pay that isn’t basic, overtime or sold holiday — usually Share/Success around June, or back pay. Payslips that name it are counted automatically; tap “It’s Share/Success” for any it couldn’t read.</p>
    ${ex.map(e => `<div class="mini-row"><span>${fmtDate(e.date, false)} ${e.date.slice(0, 4)}${e.note ? ` <small class="sub">${esc(e.note)}</small>` : ''}</span><b class="num">${e.bonus ? `<span class="badge ok">Share/Success</span> ${money(e.bonus, { pence: true })}` : ''}${e.bonus && e.extra >= 150 ? ' + ' : ''}${e.extra >= 150 ? money(e.extra, { pence: true }) : ''}</b>${e.extra >= 150 ? `<button class="btn sm ghost" data-act="mark-bonus" data-id="${esc(e.id)}">It’s Share/Success</button>` : e.bonus ? `<button class="btn sm ghost" data-act="unmark-bonus" data-id="${esc(e.id)}">Not Share/Success</button>` : '<span></span>'}</div>`).join('')}</div>` : ''}`;
}

function historyChart(H) {
  const pts = H.months, narrow = window.innerWidth < 600;
  const W = narrow ? 420 : 940, Hh = narrow ? 240 : 290, L = narrow ? 40 : 54, R = 12, T = 16, B = 26;
  const t = (d) => parse(d).getTime(), t0 = t(pts[0].date), t1 = Math.max(t(pts[pts.length - 1].date), t0 + 864e5);
  const max = Math.max(...pts.map(p => Math.max(p.gross, p.basic || 0)));
  const step = Math.pow(10, Math.floor(Math.log10(max))) / 2, ymax = Math.ceil(max * 1.05 / step) * step;
  const X = (d) => L + (W - L - R) * (t(d) - t0) / (t1 - t0), Y = (v) => T + (Hh - T - B) * (1 - v / ymax);
  const path = (arr, k) => arr.map((p, i) => `${i ? 'L' : 'M'}${X(p.date).toFixed(1)} ${Y(p[k]).toFixed(1)}`).join('');
  const stepPath = (arr) => arr.map((p, i) => i ? `H${X(p.date).toFixed(1)}V${Y(p.basic).toFixed(1)}` : `M${X(p.date).toFixed(1)} ${Y(p.basic).toFixed(1)}`).join('') + (arr.length ? `H${X(pts[pts.length - 1].date).toFixed(1)}` : '');
  let s = `<svg class="chart" viewBox="0 0 ${W} ${Hh}" role="img" aria-label="Gross and take-home pay over time">`;
  for (let v = 0; v <= ymax + 1; v += ymax / 4) s += `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text class="ax" x="${L - 7}" y="${Y(v) + 4}" text-anchor="end">£${v >= 1000 ? (v / 1000).toFixed(v % 1000 ? 1 : 0) + 'k' : v}</text>`;
  const y0 = +pts[0].date.slice(0, 4), y1 = +pts[pts.length - 1].date.slice(0, 4);
  for (let y = y0; y <= y1 + 1; y++) { const d = `${y}-01-01`; if (t(d) < t0 || t(d) > t1) continue; s += `<line class="grid" x1="${X(d)}" x2="${X(d)}" y1="${T}" y2="${Hh - B}" style="stroke-dasharray:3 4"/><text class="ax" x="${X(d) + 4}" y="${Hh - 8}">${y}</text>`; }
  if (pts.length > 1) {
    s += `<path class="area" d="${path(pts, 'net')}V${Y(0)}H${X(pts[0].date)}Z"/>`;
    s += `<path class="ln gross" d="${path(pts, 'gross')}"/><path class="ln net" d="${path(pts, 'net')}"/>`;
    const b = pts.filter(p => p.basic > 0); if (b.length > 1) s += `<path class="ln basic" d="${stepPath(b)}"/>`;
  }
  for (const r of H.rises) s += `<circle class="rise" cx="${X(r.date)}" cy="${Y(r.to)}" r="4"/>${narrow ? '' : `<text x="${X(r.date)}" y="${Y(r.to) - 9}" text-anchor="middle" style="fill:${r.change >= 0 ? 'var(--in)' : 'var(--out)'}">${r.pct >= 0 ? '+' : ''}${r.pct}%</text>`}`;
  for (const p of pts) s += `<circle class="pt" cx="${X(p.date)}" cy="${Y(p.gross)}" r="${narrow ? 4 : 5}"><title>${fmtDate(p.date, false)} ${p.date.slice(0, 4)} — gross ${money(p.gross, { pence: true })}, take-home ${money(p.net, { pence: true })}${p.basic ? `, basic ${money(p.basic, { pence: true })}` : ''}${p.overtime ? `, overtime ${money(p.overtime, { pence: true })}` : ''}</title></circle>`;
  return s + '</svg>';
}
function vPayslips() {
  const slips = D.payslips || [];
  const yrs = [...new Set([...slips.map(s => Core.taxYearOf(s.payDate)), Core.taxYearOf(today())])].sort();
  if (!yrs.includes(slipYear)) slipYear = slips.length ? Core.taxYearOf([...slips].sort((a, b) => b.payDate.localeCompare(a.payDate))[0].payDate) : Core.taxYearOf(today());
  const Y = Core.payslipYear(D, slipYear), T = Y.totals, V = Y.vs_estimate;
  const cmp = (v, good) => v == null ? '' : `<div class="hint ${Math.abs(v) < 1 ? '' : (v > 0) === good ? 'pos' : 'neg'}">${Math.abs(v) < 1 ? 'matches the estimate' : `${money(Math.abs(v), { pence: true })} ${v > 0 ? 'more' : 'less'} than estimated`}</div>`;
  const rows = Y.slips.map(sl => `<tr class="slip-row" data-act="edit-slip" data-id="${sl.id}">
      <td>${fmtDate(sl.payDate, false)} ${sl.payDate.slice(0, 4)}${sl.file ? ' <span class="badge">PDF</span>' : ''}${Math.abs(sl.difference || 0) > 0.009 ? ' <span class="badge warn" title="Figures don’t add up">!</span>' : ''}</td>
      <td>${money(sl.gross, { pence: true })}</td><td>${sl.basic ? money(sl.basic, { pence: true }) : '<span class="sub">—</span>'}</td><td>${money(sl.tax, { pence: true })}</td><td>${money(sl.ni, { pence: true })}</td><td>${money(sl.pension, { pence: true })}</td><td class="pos"><b>${money(sl.net, { pence: true })}</b></td></tr>`).join('');
  return `
  <div class="head" style="align-items:center"><div class="seg">${yrs.map(y => `<button data-act="slip-year" data-y="${y}" class="${y === slipYear ? 'on' : ''}">${Core.taxYearLabel(y)}</button>`).join('')}</div><div class="row-btns">${uploadButtons()}</div></div>
  <div class="grid g3">
    <div class="card stat"><div class="label">Gross ${Core.taxYearLabel(slipYear)}</div><div class="value num">${money(T.gross)}</div><div class="hint">${Y.slips.length} payslip${Y.slips.length === 1 ? '' : 's'}</div></div>
    <div class="card stat"><div class="label">Tax + NI paid</div><div class="value num">${money(T.tax + T.ni)}</div>${V ? cmp(V.tax_paid_vs_estimate + V.ni_paid_vs_estimate, false) : ''}</div>
    <div class="card stat hero"><div class="label">Take-home received</div><div class="value num pos">${money(T.net)}</div>${V ? cmp(V.net_vs_estimate, true) : ''}</div>
  </div>
  <div class="card" style="margin-top:16px;overflow-x:auto">${Y.slips.length ? `<table class="ptable"><tr><th>Paid</th><th>Gross</th><th>Basic</th><th>Tax</th><th>NI</th><th>Pension</th><th>Net</th></tr>${rows}
    <tr class="total"><td>Total</td><td>${money(T.gross, { pence: true })}</td><td></td><td>${money(T.tax, { pence: true })}</td><td>${money(T.ni, { pence: true })}</td><td>${money(T.pension, { pence: true })}</td><td class="pos">${money(T.net, { pence: true })}</td></tr></table>`
    : '<div class="empty">No payslips for this tax year yet.</div>'}</div>`;
}
function payLive() {
  const out = $('#payout'); if (!out) return;
  const c = calcPay(D.pay), m = (v) => money(v / 12, { pence: true });
  const planned = yearKeys(year).flatMap(k => D.periods[k].items.filter(i => i.payee === 'SALARY'));
  const avg = planned.length ? sum(planned.map(i => i.amount)) / planned.length : 0;
  const diff = avg - c.take / 12;
  out.innerHTML = `
    <div class="stat hero card" style="margin:-18px -18px 16px;border:0;border-radius:var(--radius) var(--radius) 0 0"><div class="label">Estimated take-home</div><div class="value num pos">${m(c.take)}<span class="sub" style="font-size:15px"> / month</span></div><div class="hint">${money(c.take, { pence: true })} a year · tax code ≈ ${Math.floor(c.allow / 10)}L</div></div>
    <table class="ptable"><tr><th></th><th>Year</th><th>Month</th></tr>
      <tr><td>Salary</td><td>${money(c.s, { pence: true })}</td><td>${m(c.s)}</td></tr>
      <tr><td>Pension${D.pay.pensionType === 'ras' ? ' (net)' : ''}</td><td>−${money(c.penFromPay, { pence: true })}</td><td>−${m(c.penFromPay)}</td></tr>
      <tr><td>Income tax</td><td>−${money(c.tax, { pence: true })}</td><td>−${m(c.tax)}</td></tr>
      <tr><td>National Insurance</td><td>−${money(c.ni, { pence: true })}</td><td>−${m(c.ni)}</td></tr>
      ${c.other ? `<tr><td>Other</td><td>−${money(c.other, { pence: true })}</td><td>−${m(c.other)}</td></tr>` : ''}
      <tr class="total"><td>Take-home</td><td class="pos">${money(c.take, { pence: true })}</td><td class="pos">${m(c.take)}</td></tr>
    </table>
    <p class="sub">Pension going in: <b>${money(c.pen, { pence: true })}</b>/yr. Taxable income after allowance: ${money(c.taxable)}. Deductions are ${c.s ? Math.round((c.s - c.take) / c.s * 100) : 0}% of salary.</p>
    ${avg ? `<p class="sub">Your ${year} plan averages <b>${money(Math.round(avg))}</b>/month from salary — ${money(Math.abs(Math.round(diff)))} ${diff >= 0 ? 'more' : 'less'} than this estimate${Math.abs(diff) > 100 ? ' (overtime, allowances, or a salary figure that needs updating?)' : ''}.</p>` : ''}
    <button class="btn sm" data-act="use-pay">Use ${m(c.take)} as the recurring salary</button>`;
}

// ---- settings
function vSettings() {
  const th = D.settings.theme || 'auto';
  return `
  <div class="head"><h1>Settings</h1></div>
  <div class="grid g2">
    <div class="card">
      <div class="field"><label>Theme</label><div class="seg">${['auto', 'light', 'dark'].map(t => `<button data-act="theme" data-t="${t}" class="${th === t ? 'on' : ''}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}</div></div>
      <div class="field"><label>Usual payday (day of month)</label><input type="number" min="1" max="31" id="set-payday" value="${esc(D.settings.payday)}"><div class="help">Used for new months. On a weekend or bank holiday (England &amp; Wales) it moves to the working day before.</div></div>
      <div class="field"><label>December payday <span style="text-transform:none;font-weight:500">(optional)</span></label><input type="number" min="1" max="31" id="set-decpay" value="${esc(D.settings.decemberPayday || '')}" placeholder="same as usual"><div class="help">If you’re paid early before Christmas, e.g. 18.</div></div>
    </div>
    <div class="card taped" style="grid-column:1/-1">
      <div class="head" style="margin-bottom:8px;align-items:center"><div><b style="font:600 20px var(--serif)">Reminders</b><div class="sub">Notifications on your phone for bills due, bills not yet ticked off, and payday.</div></div><div id="push-device" class="row-btns"></div></div>
      <div class="grid g2" style="gap:6px 24px">
        <div>
          ${[['dueToday', 'Bills due today', 'with “Mark paid” and “Remind me tomorrow” buttons'], ['overdue', 'Not ticked off the day after', '“Did Octopus Energy £80 go out?”'], ['payday', 'Payday', 'and a nudge to upload your payslip'], ['weekly', 'Sunday summary', 'bills coming up in the next 7 days'], ['baseRate', 'Bank of England rate changes', 'with what it means for your tracker mortgage'], ['contracts', 'Contracts ending', 'a reminder to shop around before a phone, broadband or mortgage deal ends'], ['yearly', 'Yearly bills this month', 'on payday: “MOT due this month”'], ['plan', 'Payday plan', 'how much to move to your spending account and ISAs']].map(([k, l, h]) => `<label class="toggle" style="margin-bottom:10px"><input type="checkbox" data-notify="${k}" ${NS()[k] ? 'checked' : ''}><span><b>${l}</b><br><span class="sub">${h}</span></span></label>`).join('')}
        </div>
        <div>
          <div class="field"><label>Send reminders at</label><input type="time" data-notify="time" value="${esc(NS().time)}" style="max-width:160px"><div class="help">Once a day, UK time</div></div>
          <label class="toggle"><input type="checkbox" data-notify="enabled" ${NS().enabled ? 'checked' : ''}> Reminders switched on</label>
          <div class="row-btns"><button class="btn sm" data-act="push-test">Send a test</button><button class="btn sm" data-act="push-run">Send today’s reminders now</button></div>
          <p class="sub" id="push-devices" style="margin-top:10px"></p>
        </div>
      </div>
    </div>
    <div class="card" style="grid-column:1/-1"><b style="font:600 20px var(--serif)">Profiles</b><div id="profiles-card" style="margin-top:8px"><p class="sub">Loading…</p></div></div>
    <div class="card"><b style="font:600 20px var(--serif)">Fingerprint</b><div id="fp-card" style="margin-top:8px"><p class="sub">Loading…</p></div></div>
    <div class="card"><b style="font:600 20px var(--serif)">Trading 212</b><div id="t212-card" style="margin-top:8px"><p class="sub">Loading…</p></div></div>
    <div class="card"><b style="font:600 20px var(--serif)">Home Assistant (solar &amp; energy bill)</b><div id="ha-card" style="margin-top:8px"><p class="sub">Loading…</p></div></div>
    <div class="card">
      <b>Backup & export</b><p class="sub">The server also keeps the last 50 versions automatically (in the data volume, under <code>backups/</code>).</p>
      <div class="row-btns"><button class="btn" data-act="export">Download JSON</button><button class="btn" data-act="export-txt">Export as text (old format)</button><label class="btn">Import JSON<input type="file" id="import" accept=".json,application/json" hidden></label></div>
      <div class="row-btns" style="margin-top:18px"><button class="btn danger" data-act="logout">Log out</button></div>
    </div>
  </div>`;
}

// ---------------------------------------------------------------- reminders (web push)
const NOTIFY_DEFAULTS = { enabled: true, time: '09:00', dueToday: true, overdue: true, payday: true, weekly: true, baseRate: true, contracts: true, yearly: true, plan: true };
const NS = () => ({ ...NOTIFY_DEFAULTS, ...(D.settings.notify || {}) });
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone;
const b64u8 = (s) => { const p = '='.repeat((4 - s.length % 4) % 4), b = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(b, c => c.charCodeAt(0)); };
async function pushSub() { const reg = await navigator.serviceWorker.getRegistration('/'); return reg ? reg.pushManager.getSubscription() : null; }
async function refreshPushUI() {
  const el = $('#push-device'), dv = $('#push-devices'); if (!el) return;
  try { const st = await (await api('/api/push/status')).json(); if (dv) dv.textContent = st.devices.length ? `${st.devices.length} device${st.devices.length > 1 ? 's' : ''} signed up${st.lastRun ? ` · last sent ${fmtDate(st.lastRun)}` : ''}.` : 'No devices signed up yet.'; } catch {}
  if (!pushSupported()) { el.innerHTML = `<span class="sub">${isIOS() && !standalone() ? 'On iPhone: Share → Add to Home Screen, then open the app from there to turn on reminders.' : 'This browser doesn’t support notifications.'}</span>`; return; }
  if (Notification.permission === 'denied') { el.innerHTML = '<span class="sub neg">Notifications are blocked for this site — allow them in your browser’s site settings.</span>'; return; }
  const sub = await pushSub().catch(() => null);
  el.innerHTML = sub ? '<span class="badge ok">On for this device</span><button class="btn sm ghost" data-act="push-off">Turn off here</button>' : '<button class="btn primary" data-act="push-on">🔔 Turn on for this device</button>';
}
async function pushOn() {
  try {
    if (await Notification.requestPermission() !== 'granted') { toast('Notifications weren’t allowed'); return refreshPushUI(); }
    const reg = await navigator.serviceWorker.register('/sw.js'); await navigator.serviceWorker.ready;
    const { publicKey } = await (await api('/api/push/key')).json();
    const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u8(publicKey) });
    const r = await api('/api/push/subscribe', { method: 'POST', body: JSON.stringify({ subscription: sub.toJSON() }) });
    if (!r.ok) throw new Error((await r.json()).error);
    await api('/api/push/test', { method: 'POST' });
    toast('Reminders on — a test notification is on its way');
  } catch (e) { toast('Couldn’t turn on reminders: ' + e.message); }
  refreshPushUI();
}
async function pushOff() {
  const sub = await pushSub().catch(() => null);
  if (sub) { await api('/api/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => {}); await sub.unsubscribe().catch(() => {}); }
  toast('Reminders off for this device'); refreshPushUI();
}

// ---------------------------------------------------------------- sheets (edit dialogs)
const wrap = $('#sheet-wrap'), sheet = $('#sheet');
function openSheet(html, mount) { sheet.innerHTML = html; wrap.hidden = false; mount?.(sheet); setTimeout(() => sheet.querySelector('input:not([type=checkbox]),select')?.focus({ preventScroll: true }), 50); }
function closeSheet() { wrap.hidden = true; sheet.innerHTML = ''; sheet.className = ''; if (batch) batch.cancelled = true; batch = null; }
wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) closeSheet(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !wrap.hidden) closeSheet(); });
const F = (label, input, help = '') => `<div class="field"><label>${label}</label>${input}${help ? `<div class="help">${help}</div>` : ''}</div>`;
const val = (n) => sheet.querySelector(`[name="${n}"]`)?.value ?? '';
const payeeOptions = (sel, kind) => {
  const list = Object.entries(D.payees).sort((a, b) => a[1].name.localeCompare(b[1].name));
  return list.map(([c, p]) => `<option value="${esc(c)}" ${c === sel ? 'selected' : ''}>${esc(p.name)}</option>`).join('') + `<option value="__new" ${sel === '__new' ? 'selected' : ''}>＋ New payee…</option>`;
};
const catOptions = (sel) => Object.keys(CATS).map(c => `<option ${c === sel ? 'selected' : ''}>${c}</option>`).join('');
const payeeFields = (p) => `
  <div class="frow">${F('Name', `<input name="pname" value="${esc(p.name)}">`)}${F('Category', `<select name="pcat">${catOptions(p.category)}</select>`)}</div>
  ${F('Logo', `<div style="display:flex;gap:10px;align-items:center"><span id="logo-prev">${logo(p)}</span><input name="plogo" value="${esc(p.logo || '')}" placeholder="e.g. octopus.energy"></div>`, 'Company website (e.g. octopus.energy, bt.com) or a direct https:// image link')}
  ${D.current ? F('Paid from', `<select name="pfrom"><option value="current" ${(p.from || 'current') === 'current' ? 'selected' : ''}>${esc(D.current.name || 'Current account')}</option><option value="other" ${p.from === 'other' ? 'selected' : ''}>Another card or account</option></select>`, 'Only payments from the current account change its balance') : ''}`;
function mountPayeeLive(el, getBase) {
  const upd = () => { $('#logo-prev', el).innerHTML = logo({ ...getBase(), name: val('pname') || '?', category: val('pcat'), logo: cleanLogo(val('plogo')) }); };
  let t; ['pname', 'pcat', 'plogo'].forEach(n => el.querySelector(`[name="${n}"]`)?.addEventListener('input', () => { clearTimeout(t); t = setTimeout(upd, 400); }));
}
function cleanLogo(raw) {
  raw = String(raw || '').trim();
  if (/^https:\/\//i.test(raw) && /\.(png|jpe?g|svg|webp|ico|gif)(\?|$)/i.test(raw)) return raw;
  return raw.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/.*$/, '').toLowerCase();
}
function savePayeeFields(code) {
  const p = D.payees[code] || (D.payees[code] = {});
  p.name = val('pname').trim() || code; p.category = val('pcat'); p.logo = cleanLogo(val('plogo'));
  const f = document.querySelector('#sheet [name=pfrom]'); if (f) { if (f.value === 'other') p.from = 'other'; else delete p.from; }
}
function resolvePayee(selName, kind) {
  let code = val(selName);
  if (code === '__new') { code = codeFromName(val('pname') || 'Payee'); D.payees[code] = { name: '', category: kind === 'in' ? 'Income' : 'Other', logo: '' }; }
  savePayeeFields(code);
  return code;
}
function payeeSelectMount(el, selName) {
  const s = el.querySelector(`[name="${selName}"]`);
  s.addEventListener('change', () => {
    const p = s.value === '__new' ? { name: '', category: 'Other', logo: '' } : payee(s.value);
    el.querySelector('[name=pname]').value = p.name; el.querySelector('[name=pcat]').value = p.category || 'Other'; el.querySelector('[name=plogo]').value = p.logo || '';
    $('#logo-prev', el).innerHTML = logo({ ...p, name: p.name || '?' });
  });
}

function editItem(k, id) {
  const p = D.periods[k], it = id ? p.items.find(i => i.id === id) : { id: uid(), date: periodStart(k), payee: Object.keys(D.payees)[0], amount: 0, kind: 'out', paid: false, note: '' };
  const py = payee(it.payee);
  openSheet(`<h3>${id ? 'Edit payment' : 'Add payment'}</h3>
    ${F('Payee', `<select name="payee">${payeeOptions(it.payee)}</select>`)}
    ${payeeFields(py)}
    ${id && it.kind === 'out' && it.payee === Core.energySettings(D).payee && D.energy?.days ? energyPanel(it) : ''}
    <div class="frow">${F('Amount (£)', `<input name="amount" type="number" step="0.01" inputmode="decimal" value="${esc(it.amount)}">`)}${F('Date', `<input name="date" type="date" value="${esc(it.date)}">`)}</div>
    <div class="frow">${F('Type', `<select name="kind"><option value="out" ${it.kind === 'out' ? 'selected' : ''}>Money out</option><option value="in" ${it.kind === 'in' ? 'selected' : ''}>Money in</option><option value="move" ${it.kind === 'move' ? 'selected' : ''}>Transfer to savings</option></select>`)}${F('Note', `<input name="note" value="${esc(it.note || '')}" placeholder="optional">`)}</div>
    <label class="toggle"><input type="checkbox" name="paid" ${it.paid ? 'checked' : ''}> ${it.kind === 'in' ? 'Received' : 'Paid'}</label>
    <div class="sheet-actions">${id ? '<button class="btn danger" data-s="del">Delete</button>' : ''}<button class="btn" data-s="cancel">Cancel</button><button class="btn primary" data-s="save">Save</button></div>`,
  (el) => {
    payeeSelectMount(el, 'payee'); mountPayeeLive(el, () => ({}));
    el.onclick = (e) => {
      const a = e.target.closest('[data-s]')?.dataset.s; if (!a) return;
      if (a === 'cancel') return closeSheet();
      if (a === 'del') { if (confirm('Delete this payment?')) { p.items = p.items.filter(i => i.id !== id); closeSheet(); commit(); } return; }
      if (a === 'energy-settings') { e.preventDefault(); closeSheet(); return energySettingsSheet(); }
      if (a === 'use-est') { e.preventDefault(); delete it.manual; Core.applyEnergyEstimates(D); closeSheet(); commit(); return toast(`Back on the estimate: ${money(it.amount, { pence: true })}`); }
      if (it.est && Math.abs((+val('amount') || 0) - it.amount) > 0.004) it.manual = true;
      if (it.plan && !it.paid && Math.abs((+val('amount') || 0) - it.amount) > 0.004) toast('Payday plan amounts are recalculated until ticked — tick it once you’ve moved the money');
      if (it.verified && Math.abs((+val('amount') || 0) - it.amount) > 0.004) it.verified = false;
      it.payee = resolvePayee('payee', val('kind')); it.amount = +val('amount') || 0; it.date = val('date') || it.date; it.kind = val('kind'); it.note = val('note').trim();
      it.paid = sheet.querySelector('[name=paid]').checked;
      if (!id) p.items.push(it);
      closeSheet(); commit();
    };
  });
}
function editRecurring(id) {
  const r = id ? D.recurring.find(x => x.id === id) : { id: uid(), payee: '__new', amount: 0, freq: 'monthly', day: 23, months: [], kind: 'out' };
  const before = id ? JSON.parse(JSON.stringify(r)) : null;
  const py = r.payee === '__new' ? { name: '', category: 'Other', logo: '' } : payee(r.payee);
  let months = [...(r.months || [])];
  const dayOpts = [['payday', 'Payday'], ['last', 'Last day of month'], ...Array.from({ length: 31 }, (_, i) => [String(i + 1), ordinal(i + 1)])].map(([v, l]) => `<option value="${v}" ${String(r.day) === v ? 'selected' : ''}>${l}</option>`).join('');
  openSheet(`<h3>${id ? 'Edit recurring bill' : 'New recurring bill'}</h3>
    ${F('Payee', `<select name="payee">${payeeOptions(r.payee)}</select>`)}
    ${payeeFields(py)}
    <div class="frow">${F('Amount (£)', `<input name="amount" type="number" step="0.01" inputmode="decimal" value="${esc(r.amount)}">`)}${F('Type', `<select name="kind"><option value="out" ${r.kind !== 'in' ? 'selected' : ''}>Money out</option><option value="in" ${r.kind === 'in' ? 'selected' : ''}>Money in</option></select>`)}</div>
    <div class="frow">${F('How often', `<select name="freq">${[['weekly', 'Weekly'], ['monthly', 'Monthly'], ['quarterly', 'Quarterly'], ['annual', 'Yearly']].map(([v, l]) => `<option value="${v}" ${r.freq === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`)}${F('Day', `<select name="day">${dayOpts}</select>`)}</div>
    <div class="field"><label>Price changes <span style="text-transform:none;font-weight:500">— e.g. an April price rise. The amount above is the price before the first change.</span></label><div id="price-rows"></div><button type="button" class="btn sm" data-padd>＋ Add price change</button></div>
    <div class="field" id="weekfield">${F('Every', `<select name="weekday">${Core.WEEKDAYS.map((w, i) => [w, i]).slice(1).concat([['Sunday', 0]]).map(([w, i]) => `<option value="${i}" ${+(r.weekday ?? 4) === i ? 'selected' : ''}>${w}</option>`).join('')}</select>`)}</div>
    <div class="field" id="wdfield">${F('If it falls on a weekend or bank holiday', `<select name="workday">${Object.entries(Core.WORKDAY_RULES).map(([v, l]) => `<option value="${v}" ${Core.workdayRule(r) === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`)}</div>
    <div class="field" id="mfield"><label>In which months</label><div class="months-pick">${MONTHS.map((m, i) => `<button type="button" data-m="${i + 1}" class="${months.includes(i + 1) ? 'on' : ''}">${m}</button>`).join('')}</div></div>
    ${id ? `<label class="toggle"><input type="checkbox" name="propagate"> Also update unpaid payments from ${keyLabel(currentKey(), true)} onwards</label>` : '<label class="toggle"><input type="checkbox" name="propagate" checked> Add to existing future months</label>'}
    <div class="sheet-actions">${id ? '<button class="btn danger" data-s="del">Delete</button>' : ''}<button class="btn" data-s="cancel">Cancel</button><button class="btn primary" data-s="save">Save</button></div>`,
  (el) => {
    payeeSelectMount(el, 'payee'); mountPayeeLive(el, () => ({}));
    let prices = (r.prices || []).map(p => ({ ...p }));
    const readPrices = () => $$('#price-rows [data-pi]', el).forEach(row => { const p = prices[+row.dataset.pi]; p.from = row.querySelector('[data-pf=from]').value; p.amount = +row.querySelector('[data-pf=amount]').value || 0; });
    const drawPrices = () => { $('#price-rows', el).innerHTML = prices.map((p, i) => `<div class="frow" style="grid-template-columns:1.3fr 1fr auto;gap:6px;margin-bottom:6px" data-pi="${i}"><input type="date" data-pf="from" value="${esc(p.from || '')}" title="From"><input type="number" step="0.01" data-pf="amount" value="${esc(p.amount ?? '')}" placeholder="£ new price"><button type="button" class="btn sm ghost danger" data-pdel="${i}">✕</button></div>`).join(''); };
    drawPrices();
    const mf = $('#mfield', el), wf = $('#wdfield', el), kf = $('#weekfield', el), dayF = el.querySelector('[name=day]').closest('.field');
    const sync = () => { const wk = val('freq') === 'weekly'; mf.hidden = val('freq') === 'monthly' || wk; wf.hidden = val('day') === 'payday' || wk; kf.hidden = !wk; if (dayF) dayF.hidden = wk; };
    el.querySelector('[name=freq]').addEventListener('change', sync); el.querySelector('[name=day]').addEventListener('change', sync); sync();
    el.onclick = (e) => {
      if (e.target.closest('[data-padd]')) { readPrices(); prices.push({ from: '', amount: '' }); return drawPrices(); }
      const pd = e.target.closest('[data-pdel]'); if (pd) { readPrices(); prices.splice(+pd.dataset.pdel, 1); return drawPrices(); }
      const mb = e.target.closest('[data-m]');
      if (mb) { const m = +mb.dataset.m; months = months.includes(m) ? months.filter(x => x !== m) : [...months, m].sort((a, b) => a - b); mb.classList.toggle('on'); return; }
      const a = e.target.closest('[data-s]')?.dataset.s; if (!a) return;
      if (a === 'cancel') return closeSheet();
      if (a === 'del') { if (confirm('Delete this recurring bill? Existing months keep their payments.')) { D.recurring = D.recurring.filter(x => x.id !== id); closeSheet(); commit(); } return; }
      const oldPayee = r.payee;
      readPrices();
      r.payee = resolvePayee('payee', val('kind')); r.amount = +val('amount') || 0; r.kind = val('kind'); r.freq = val('freq');
      r.prices = prices.filter(p => p.from && p.amount).sort((x, y) => x.from.localeCompare(y.from)); if (!r.prices.length) delete r.prices;
      r.day = ['payday', 'last'].includes(val('day')) ? val('day') : +val('day'); r.months = r.freq === 'monthly' || r.freq === 'weekly' ? [] : months;
      if (r.freq === 'weekly') r.weekday = +val('weekday'); else delete r.weekday;
      const wd = val('workday'), ruleChanged = wd !== Core.workdayRule(r); if (wd === (r.kind === 'in' ? 'prev' : 'next')) delete r.workday; else r.workday = wd;
      const prop = sheet.querySelector('[name=propagate]')?.checked, from = currentKey();
      if (!id) D.recurring.push(r);
      if (prop) for (const k of keys().filter(k => k >= from)) {
        if (id) for (const it of D.periods[k].items) { if (it.payee === oldPayee && !it.paid) { it.payee = r.payee; it.amount = Core.recurringAmount(r, it.date); } }
        else { const add = recurringFor(k).filter(i => i.payee === r.payee); D.periods[k].items.push(...add); }
      }
      const moved = id && (prop || ruleChanged) ? Core.redateRecurring(D, Core.currentKey(D), prop ? { [r.payee]: before } : {}).filter(m => m.payee === r.payee) : [];
      if (id && prop && (before.freq === 'weekly' || r.freq === 'weekly') && (before.freq !== r.freq || before.weekday !== r.weekday)) {
        for (const k of keys().filter(k => k >= from)) { const p = D.periods[k]; p.items = p.items.filter(i => !(i.payee === r.payee && i.kind === r.kind && !i.paid && !i.note)); p.items.push(...recurringFor(k, r)); }
      } else if (id && prop && (before.freq !== r.freq || JSON.stringify(before.months || []) !== JSON.stringify(r.months || []))) Core.pruneRecurring(D, r);
      closeSheet(); commit(); if (moved.length) toast(`Moved ${moved.length} payment${moved.length === 1 ? '' : 's'} to the new date`);
    };
  });
}
function editPayee(code) {
  const p = payee(code);
  openSheet(`<h3>Edit payee</h3>${payeeFields(p)}<div class="sheet-actions"><button class="btn danger" data-s="del">Delete</button><button class="btn" data-s="cancel">Cancel</button><button class="btn primary" data-s="save">Save</button></div>`, (el) => {
    mountPayeeLive(el, () => ({}));
    el.onclick = (e) => {
      const a = e.target.closest('[data-s]')?.dataset.s; if (!a) return;
      if (a === 'cancel') return closeSheet();
      if (a === 'del') { if (keys().some(k => D.periods[k].items.some(i => i.payee === code))) return toast('Still used by payments — can’t delete'); delete D.payees[code]; closeSheet(); commit(); return; }
      savePayeeFields(code); closeSheet(); commit();
    };
  });
}
function editDebt(id) {
  const d = id ? D.debts.find(x => x.id === id) : { id: uid(), name: '', balance: 0, apr: 0, payment: 0, months: '', payee: '', balanceDate: today(), logo: '', rates: [] };
  let rates = (d.rates || []).map(r => ({ ...r }));
  const opts = `<option value="">— none (use the monthly payment) —</option>` + Object.entries(D.payees).map(([c, p]) => `<option value="${esc(c)}" ${c === d.payee ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  const rateRows = () => rates.length ? rates.map((r, i) => `<div class="frow" style="grid-template-columns:1.2fr 1fr .8fr 1fr auto;gap:6px;align-items:end;margin-bottom:6px" data-ri="${i}">
      <input type="date" data-rf="from" value="${esc(r.from || '')}" title="From">
      <select data-rf="type"><option value="fixed" ${r.margin == null ? 'selected' : ''}>Fixed</option><option value="tracker" ${r.margin != null ? 'selected' : ''}>Tracker</option></select>
      <input type="number" step="0.01" data-rf="rate" value="${esc(r.margin != null ? r.margin : (r.apr ?? ''))}" placeholder="${r.margin != null ? '+ margin' : 'rate %'}" title="${r.margin != null ? 'Margin over base rate' : 'Rate %'}">
      <input type="number" step="0.01" data-rf="payment" value="${esc(r.payment || '')}" placeholder="£/month">
      <button type="button" class="btn sm ghost danger" data-rdel="${i}" title="Remove">✕</button></div>`).join('') : '<p class="sub" style="margin:0 0 8px">No rate changes — the rate above applies throughout.</p>';
  openSheet(`<h3>${id ? 'Edit debt' : 'New debt'}</h3>
    <div class="frow">${F('Name', `<input name="name" value="${esc(d.name)}">`)}${F('Logo', `<input name="logo" value="${esc(d.logo || '')}" placeholder="e.g. nationwide.co.uk">`)}</div>
    <div class="frow">${F('Balance (£)', `<input name="balance" type="number" step="0.01" value="${esc(d.balance)}">`)}${F('Balance on', `<input name="balanceDate" type="date" value="${esc(d.balanceDate || (d.asOf ? periodStart(d.asOf) : today()))}">`, 'From a statement or your banking app')}</div>
    <div class="frow">${F('Rate now (APR %)', `<input name="apr" type="number" step="0.01" value="${esc(d.apr)}">`)}${F('Monthly payment (£)', `<input name="payment" type="number" step="0.01" value="${esc(d.payment)}">`)}</div>
    <div class="frow">${F('Linked payments', `<select name="payee">${opts}</select>`, 'Ticked payments to this payee reduce the balance')}${F('Term ends', `<input name="termEnd" type="date" value="${esc(d.termEnd || '')}">`, 'Optional — shows the expected payment')}</div>
    <div class="field"><label>Rate changes <span style="text-transform:none;font-weight:500">— trackers follow the Bank of England base rate</span></label><div id="rate-rows">${rateRows()}</div>
      <button type="button" class="btn sm" data-radd>＋ Add rate change</button></div>
    <div class="frow">${F('Originally borrowed (£)', `<input name="original" type="number" step="0.01" value="${esc(d.original || '')}">`, 'Optional — shows how much you’ve paid off')}${F('Taken out on', `<input name="startDate" type="date" value="${esc(d.startDate || '')}">`, 'Optional — shows time through the term')}</div>
    <div class="frow">${F('Months left (your note)', `<input name="months" type="number" value="${esc(d.months)}">`)}<div></div></div>
    <div class="sheet-actions">${id ? '<button class="btn danger" data-s="del">Delete</button>' : ''}<button class="btn" data-s="cancel">Cancel</button><button class="btn primary" data-s="save">Save</button></div>`, (el) => {
    const readRates = () => { $$('#rate-rows [data-ri]', el).forEach(row => { const r = rates[+row.dataset.ri], g = (f) => row.querySelector(`[data-rf="${f}"]`).value; r.from = g('from'); const v = g('rate') === '' ? null : +g('rate'); if (g('type') === 'tracker') { r.margin = v ?? 0; delete r.apr; if (r.nextMonth == null) r.nextMonth = true; } else { r.apr = v ?? 0; delete r.margin; delete r.nextMonth; } r.payment = +g('payment') || undefined; }); };
    const redraw = () => { $('#rate-rows', el).innerHTML = rateRows(); };
    el.onchange = (e) => { if (e.target.dataset.rf === 'type') { readRates(); redraw(); } };
    el.onclick = (e) => {
      if (e.target.closest('[data-radd]')) { readRates(); rates.push({ from: '', apr: +val('apr') || 0 }); return redraw(); }
      const rd = e.target.closest('[data-rdel]'); if (rd) { readRates(); rates.splice(+rd.dataset.rdel, 1); return redraw(); }
      const a = e.target.closest('[data-s]')?.dataset.s; if (!a) return;
      if (a === 'cancel') return closeSheet();
      if (a === 'del') { if (confirm('Delete this debt?')) { D.debts = D.debts.filter(x => x.id !== id); closeSheet(); commit(); } return; }
      readRates();
      Object.assign(d, { name: val('name').trim() || 'Debt', logo: cleanLogo(val('logo')), balance: +val('balance') || 0, balanceDate: val('balanceDate') || today(), apr: +val('apr') || 0, payment: +val('payment') || 0, payee: val('payee'), months: val('months') ? +val('months') : '', termEnd: val('termEnd') || undefined, original: +val('original') > 0 ? +val('original') : undefined, startDate: val('startDate') || undefined,
        rates: rates.filter(r => r.from).sort((x, y) => x.from.localeCompare(y.from)) });
      delete d.asOf;
      if (!id) D.debts.push(d);
      closeSheet(); commit();
    };
  });
}
function editPayday() {
  openSheet(`<h3>Payday for ${keyLabel(selKey, true)}</h3>${F('Date', `<input name="pd" type="date" value="${periodStart(selKey)}">`, 'Payments from this date until the next payday belong to this month.')}
    <div class="sheet-actions"><button class="btn" data-s="cancel">Cancel</button><button class="btn primary" data-s="save">Save</button></div>`, (el) => {
    el.onclick = (e) => { const a = e.target.closest('[data-s]')?.dataset.s; if (!a) return; if (a === 'save' && val('pd')) D.periods[selKey].payday = val('pd'); closeSheet(); if (a === 'save') commit(); };
  });
}

// ---------------------------------------------------------------- payslips
let pdfjs = null;
async function pdfItems(bytes) {
  if (!pdfjs) { pdfjs = await import('/vendor/pdf.min.mjs'); pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.min.mjs'; }
  const doc = await pdfjs.getDocument({ data: bytes.slice(0), isEvalSupported: false }).promise;
  const items = [];
  for (let n = 1; n <= Math.min(doc.numPages, 3); n++) {
    const tc = await (await doc.getPage(n)).getTextContent();
    for (const it of tc.items) if (it.str && it.str.trim()) items.push({ page: n, x: it.transform[4], y: it.transform[5], w: it.width, s: it.str.trim() });
  }
  // some payroll PDFs keep every figure in form fields and have no page text at all
  let fields = null;
  try { const fo = await doc.getFieldObjects(); if (fo) fields = Object.fromEntries(Object.entries(fo).map(([k, v]) => [k, v.map(x => x.value)])); } catch {}
  return { items, fields };
}
const readSlip = async (file) => {
  const { items, fields } = await pdfItems(new Uint8Array(await file.arrayBuffer())), sac = D.pay.pensionType === 'sacrifice';
  const form = fields && Core.parsePayslipForm(fields, sac);
  if (form && (form.addsUp || items.length < 5)) return form;
  return Core.parsePayslipItems(items, sac);
};
function editSlip(id, prefill, file) {
  const ex = id ? D.payslips.find(x => x.id === id) : null;
  const s = ex || { id: uid().replace(/[^a-z0-9]/g, '').padEnd(10, '0'), payDate: today(), taxCode: '', gross: 0, tax: 0, ni: 0, pension: 0, pensionSacrifice: D.pay.pensionType === 'sacrifice', studentLoan: 0, other: 0, net: 0, note: '', ...(prefill?.fields || {}) };
  const n = (k, l) => F(l, `<input name="${k}" type="number" step="0.01" inputmode="decimal" value="${esc(s[k])}">`);
  const linked = ex ? keys().some(k => D.periods[k].items.some(i => i.payslip === ex.id)) : true;
  openSheet(`<h3>${ex ? 'Payslip' : 'Check payslip'}</h3>
    ${prefill ? `<p class="sub" style="margin-top:-8px">Read ${prefill.found} of 8 details from <b>${esc(file.name)}</b>. Check them against the PDF before saving.</p>` : ''}
    ${ex?.file ? `<p style="margin-top:-6px"><a href="/api/payslips/${ex.id}.pdf" target="_blank" rel="noopener">Open the PDF ↗</a></p>` : ''}
    <div class="frow">${F('Pay date', `<input name="payDate" type="date" value="${esc(s.payDate || '')}">`)}${F('Tax code', `<input name="taxCode" value="${esc(s.taxCode || '')}" placeholder="1257L">`)}</div>
    <div class="frow">${F('Paid', `<select name="freq">${[['monthly', 'Monthly'], ['weekly', 'Weekly'], ['fortnightly', 'Fortnightly'], ['four_weekly', 'Every 4 weeks']].map(([v, l]) => `<option value="${v}" ${(s.freq || 'monthly') === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`)}<div></div></div>
    <div class="frow">${n('gross', 'Gross pay')}${n('tax', 'Income tax')}</div>
    <div class="frow">${n('ni', 'National Insurance')}${n('pension', 'Pension (you)')}</div>
    <label class="toggle"><input type="checkbox" name="pensionSacrifice" ${s.pensionSacrifice ? 'checked' : ''}> Pension is salary sacrifice (already taken off gross)</label>
    <div class="frow">${n('studentLoan', 'Student loan')}${n('other', 'Other deductions')}</div>
    <div class="frow">${F('Basic salary <span style="text-transform:none;font-weight:500">(optional)</span>', `<input name="basic" type="number" step="0.01" inputmode="decimal" value="${esc(s.basic ?? '')}" placeholder="for pay-rise tracking">`)}${F('Overtime <span style="text-transform:none;font-weight:500">(optional)</span>', `<input name="overtime" type="number" step="0.01" inputmode="decimal" value="${esc(s.overtime ?? '')}">`)}</div>
    <div class="frow">${F('Share/Success bonus <span style="text-transform:none;font-weight:500">(optional)</span>', `<input name="bonus" type="number" step="0.01" inputmode="decimal" value="${esc(s.bonus ?? '')}">`)}${F('Holiday sold <span style="text-transform:none;font-weight:500">(optional)</span>', `<input name="holidaySold" type="number" step="0.01" inputmode="decimal" value="${esc(s.holidaySold ?? '')}" placeholder="SWAP Holiday">`)}</div>
    <div class="frow">${F('Employer pension <span style="text-transform:none;font-weight:500">(optional)</span>', `<input name="employerPension" type="number" step="0.01" inputmode="decimal" value="${esc(s.employerPension ?? '')}" placeholder="paid on top, not deducted">`)}<div></div></div>
    <div class="frow">${n('net', 'Net pay')}${F('Note', `<input name="note" value="${esc(s.note || '')}" placeholder="e.g. overtime, bonus">`)}</div>
    <div class="card" id="recon" style="padding:12px 14px;margin-bottom:12px"></div>
    <label class="toggle"><input type="checkbox" name="link" ${linked ? 'checked' : ''}> Use net pay as that month’s <b>verified</b> salary</label>
    <div class="sheet-actions">${ex ? '<button class="btn danger" data-s="del">Delete</button>' : ''}<button class="btn" data-s="cancel">Cancel</button><button class="btn primary" data-s="save">${ex ? 'Save' : 'Confirm & save'}</button></div>`,
  (el) => {
    const read = () => ({ ...s, payDate: val('payDate'), taxCode: val('taxCode').trim().toUpperCase(), note: val('note').trim(), pensionSacrifice: el.querySelector('[name=pensionSacrifice]').checked, ...Object.fromEntries(['gross', 'tax', 'ni', 'pension', 'studentLoan', 'other', 'net'].map(k => [k, +val(k) || 0])), basic: val('basic') === '' ? null : +val('basic'), overtime: val('overtime') === '' ? null : +val('overtime'), employerPension: val('employerPension') === '' ? null : +val('employerPension'), bonus: val('bonus') === '' ? null : +val('bonus'), holidaySold: val('holidaySold') === '' ? null : +val('holidaySold'), freq: val('freq') === 'monthly' ? undefined : val('freq') });
    const recon = () => {
      const r = read(), exp = r.gross - r.tax - r.ni - (r.pensionSacrifice ? 0 : r.pension) - r.studentLoan - r.other, d = r.net - exp;
      const k = r.payDate ? Core.keyForDate(D, r.payDate) : null;
      $('#recon', el).innerHTML = (Math.abs(d) < 0.01 ? `<b class="pos">✓ Adds up</b> <span class="sub">— gross minus deductions equals net pay</span>` : `<b class="neg">Doesn’t add up by ${money(Math.abs(d), { pence: true })}</b><div class="sub">Gross − deductions = ${money(exp, { pence: true })}, but net pay is ${money(r.net, { pence: true })}. Check the figures or the salary-sacrifice tick.</div>`)
        + (k ? `<div class="sub" style="margin-top:4px">Belongs to the <b>${keyLabel(k, true)}</b> pay period${D.periods[k] ? '' : ' (not in the planner yet)'}.</div>` : '');
    };
    el.addEventListener('input', recon); recon();
    el.onclick = async (e) => {
      const a = e.target.closest('[data-s]')?.dataset.s; if (!a) return;
      if (a === 'cancel') return closeSheet();
      if (a === 'del') {
        if (!confirm('Delete this payslip? The month’s salary goes back to “estimated”.')) return;
        Core.unlinkPayslip(D, ex.id); D.payslips = D.payslips.filter(x => x !== ex);
        if (ex.file) api(`/api/payslips/${ex.id}`, { method: 'DELETE' }).catch(() => {});
        closeSheet(); commit(); return;
      }
      const r = read();
      if (!r.payDate) return toast('Add the pay date');
      if (!r.net) return toast('Add the net pay');
      const btn = e.target.closest('button'); btn.disabled = true; btn.textContent = 'Saving…';
      if (file && !ex) {
        try {
          const up = await fetch(`/api/payslips/${r.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: file });
          if (!up.ok) throw new Error(up.status); r.file = true;
        } catch { toast('Couldn’t upload the PDF — saved the figures only'); }
      }
      const slip = Core.normaliseSlip(r);
      D.payslips = D.payslips || [];
      if (ex) Object.assign(ex, slip); else D.payslips.push(slip);
      const target = ex || slip;
      let msg = 'Payslip saved';
      if (el.querySelector('[name=link]').checked) {
        const res = Core.applyPayslip(D, target);
        msg = res.linked ? `${keyLabel(res.month, true)} salary verified: ${money(target.net, { pence: true })}${res.estimated_was != null && Math.abs(res.estimated_was - target.net) > 0.009 ? ` (was ${money(res.estimated_was)} estimated)` : ''}` : `Saved — ${keyLabel(res.month, true)} isn’t in the planner yet`;
      } else Core.unlinkPayslip(D, target.id);
      closeSheet(); commit(); toast(msg);
    };
  });
}
async function uploadSlip(file) {
  if (!file) return;
  if (file.size > 10e6) return toast('That PDF is over 10MB');
  toast('Reading payslip…');
  let parsed = { fields: {}, found: 0 };
  try { parsed = await readSlip(file); }
  catch (e) { console.warn(e); toast('Couldn’t read text from that PDF — enter the figures by hand'); }
  editSlip(null, parsed, file);
}

// ---- bulk import (many PDFs, or a CSV)
let batch = null;
function classifyRow(r) {
  if (!r.f || !r.f.payDate || !r.f.net) { r.status = 'bad'; r.inc = false; return; }
  const s = Core.normaliseSlip(r.f); r.diff = s.difference;
  const same = (x) => x.payDate === r.f.payDate && Math.abs(x.net - r.f.net) < 0.01;
  const i = batch.rows.indexOf(r);
  if ((D.payslips || []).some(same) || batch.rows.slice(0, i).some(o => o.f && o.status !== 'bad' && same(o.f))) { r.status = 'dup'; r.inc = false; return; }
  r.status = Math.abs(s.difference) < 0.01 && r.f.gross ? 'ok' : 'check'; r.inc = true;
}
function renderBatch() {
  const b = batch, el = $('#batch-body'); if (!b || !el) return;
  const done = b.rows.filter(r => r.status !== 'wait').length, inc = b.rows.filter(r => r.inc);
  const count = (st) => b.rows.filter(r => r.status === st).length;
  const label = { wait: '<span class="sub">reading…</span>', ok: '<span class="badge ok">adds up</span>', check: (r) => `<span class="badge warn" title="Gross minus deductions doesn’t equal net">off by ${money(Math.abs(r.diff), { pence: true })}</span>`, bad: '<span class="badge warn">couldn’t read</span>', dup: '<span class="badge">already saved</span>' };
  el.innerHTML = `${b.reading ? `<div class="progress"><i style="width:${done / b.rows.length * 100}%"></i></div><p class="sub">Reading ${done} of ${b.rows.length}…</p>` : `<p class="sub">${count('ok')} add up · ${count('check')} to check later · ${count('dup')} already saved · ${count('bad')} unreadable${count('bad') ? ' (scanned PDFs have no text — add those by hand)' : ''}</p>`}
    <div style="overflow-x:auto;max-height:52vh;border:1px solid var(--rule);border-radius:6px"><table class="ptable" style="font-size:13.5px"><tr><th></th><th>${b.kind === 'csv' ? 'Row' : 'File'}</th><th>Paid</th><th>Gross</th><th>Basic</th><th>Tax</th><th>NI</th><th>Pension</th><th>Net</th><th></th></tr>
    ${[...b.rows].sort((x, y) => (x.f?.payDate || 'z').localeCompare(y.f?.payDate || 'z')).map(r => { const f = r.f || {}, i = b.rows.indexOf(r); return `<tr>
      <td><input type="checkbox" data-row="${i}" ${r.inc ? 'checked' : ''} ${r.status === 'bad' || r.status === 'wait' ? 'disabled' : ''}></td>
      <td style="max-width:180px;overflow:hidden;text-overflow:ellipsis" title="${esc(r.name)}">${esc(r.name)}</td><td>${f.payDate ? fmtDate(f.payDate, false) + ' ' + f.payDate.slice(0, 4) : '—'}</td>
      <td>${f.gross ? money(f.gross, { pence: true }) : '—'}</td><td>${f.basic ? money(f.basic, { pence: true }) : '—'}</td><td>${f.tax != null ? money(f.tax, { pence: true }) : '—'}</td><td>${f.ni != null ? money(f.ni, { pence: true }) : '—'}</td><td>${f.pension != null ? money(f.pension, { pence: true }) : '—'}</td>
      <td><b>${f.net ? money(f.net, { pence: true }) : '—'}</b></td><td>${typeof label[r.status] === 'function' ? label[r.status](r) : label[r.status]}</td></tr>`; }).join('')}</table></div>`;
  const btn = $('#batch-save'); if (btn && !b.saving) { btn.disabled = b.reading || !inc.length; btn.textContent = `Save ${inc.length} payslip${inc.length === 1 ? '' : 's'}`; }
}
function openBatch(kind, rows) {
  batch = { kind, rows, reading: kind === 'pdf', saving: false };
  openSheet(`<h3>Import payslips</h3><p class="sub" style="margin-top:-8px">Ticked rows are saved. Rows that don’t add up are still saved — you can open them from the Payslips list to fix later.</p><div id="batch-body"></div>
    <div class="sheet-actions"><button class="btn" data-s="cancel">Cancel</button><button class="btn primary" id="batch-save" data-s="save" disabled>Save</button></div>`, (el) => {
    sheet.classList.add('wide');
    el.onchange = (e) => { const i = e.target.dataset.row; if (i != null) { batch.rows[+i].inc = e.target.checked; renderBatch(); } };
    el.onclick = async (e) => {
      const a = e.target.closest('[data-s]')?.dataset.s; if (!a) return;
      if (a === 'cancel') { batch.cancelled = true; batch = null; return closeSheet(); }
      const todo = batch.rows.filter(r => r.inc), btn = $('#batch-save'); batch.saving = true; btn.disabled = true;
      D.payslips = D.payslips || []; let n = 0, linked = 0;
      for (const r of todo) {
        btn.textContent = `Saving ${++n} of ${todo.length}…`;
        const id = uid().replace(/[^a-z0-9]/g, '').padEnd(10, '0');
        let file = false;
        if (r.file) { try { const up = await fetch(`/api/payslips/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: r.file }); file = up.ok; } catch {} }
        const slip = Core.normaliseSlip({ ...r.f, id, file, source: batch.kind });
        D.payslips.push(slip);
        if (Core.applyPayslip(D, slip).linked) linked++;
      }
      batch = null; closeSheet(); payTab = 'history'; commit();
      toast(`Saved ${todo.length} payslips${linked ? ` · ${linked} planner month${linked > 1 ? 's' : ''} verified` : ''}`);
    };
  });
  renderBatch();
}
async function importPdfs(files) {
  files = files.filter(f => /pdf$/i.test(f.type) || /\.pdf$/i.test(f.name));
  if (!files.length) return toast('Choose PDF files');
  if (files.length === 1) return uploadSlip(files[0]);
  openBatch('pdf', files.map(f => ({ file: f, name: f.name, status: 'wait', inc: false })));
  const b = batch;
  for (const r of b.rows) {
    if (b.cancelled) return;
    try { r.f = r.file.size > 10e6 ? null : (await readSlip(r.file)).fields; } catch { r.f = null; }
    classifyRow(r); renderBatch();
  }
  b.reading = false; renderBatch();
}
async function importCsv(file) {
  try {
    const list = Core.payslipsFromCsv(await file.text());
    openBatch('csv', list.map(f => ({ name: `Row ${f.row}`, f: { ...f, pensionSacrifice: Core.guessSacrifice(f, D.pay.pensionType === 'sacrifice') }, status: 'wait' })));
    batch.rows.forEach(classifyRow); renderBatch();
  } catch (e) { toast(e.message); }
}

// ---------------------------------------------------------------- exports
function download(name, text, type) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }
function exportText() {
  const line = '-'.repeat(33), code = (c) => `[${c}]`, R = D.recurring.filter(r => r.kind !== 'in');
  const mon = R.filter(r => r.freq === 'monthly').concat(R.filter(r => r.freq === 'weekly').map(r => ({ ...r, amount: Math.round(r.amount * 52 / 12 * 100) / 100 }))), q = R.filter(r => r.freq === 'quarterly'), an = R.filter(r => r.freq === 'annual');
  const L = [line, `Monthly Bills: ${money(sum(mon.map(r => r.amount)) + sum(q.map(r => r.amount / 3)))}`, line,
    ...mon.map(r => `${code(r.payee)}${money(r.amount)}`), ...q.map(r => `${code(r.payee)}${money(r.amount / 3)} (Quarterly)`),
    line, `Annual Bills: ${money(sum(an.map(perYear)))}`, line, ...an.map(r => `${code(r.payee)}${money(r.amount)} - ${pad(r.months[0] || 1)}`),
    line, `Total Debt: ${money(Math.round(sum(D.debts.map(d => debtStats(d).now))))}`, line,
    ...D.debts.map(d => { const s = debtStats(d); return `${code(d.id)}${money(Math.round(s.now))} - ${s.rateNow.apr}% - ${s.monthsToGo ?? '?'} Months`; }),
    line, 'Balance:', line];
  for (const k of yearKeys(year)) {
    for (const i of [...D.periods[k].items].sort((a, b) => a.date.localeCompare(b.date))) {
      const [, m, d] = i.date.split('-');
      L.push(`${d}/${m}: ${i.kind === 'out' ? code(i.payee) : ''}${money(i.amount)}`);
    }
    L.push('');
  }
  download(`budget-${year}.txt`, L.join('\n'), 'text/plain');
}

// ---------------------------------------------------------------- events
document.addEventListener('click', async (e) => {
  const navA = e.target.closest('#nav a[data-view]');
  if (navA) { e.preventDefault(); return go(navA.dataset.view); }
  const el = e.target.closest('[data-act]'); if (!el || el.closest('#sheet')) return;
  const a = el.dataset.act, k = el.dataset.k;
  e.preventDefault();
  switch (a) {
    case 'year': year = +el.dataset.y; render(); break;
    case 'cat': { const c = el.dataset.c; openCats.has(c) ? openCats.delete(c) : openCats.add(c); render(); break; }
    case 'nav': go(el.dataset.v); break;
    case 'month-year': { const y = +el.dataset.y; if (!y) break; const ks = yearKeys(y), cur = currentKey(); selKey = ks.includes(cur) ? cur : ks[0]; year = y; render(); break; }
    case 'tab-scroll': { const c = $('.chips'); c?.scrollBy({ left: +el.dataset.dir * c.clientWidth * 0.7, behavior: 'smooth' }); break; }
    case 'goto': selKey = k; year = +k.slice(0, 4); view === 'month' ? render() : go('month'); break;
    case 'toggle-paid': { e.stopPropagation(); const it = D.periods[k].items.find(i => i.id === el.dataset.id); it.paid = !it.paid; commit(); break; }
    case 'edit-item': editItem(k, el.dataset.id); break;
    case 'add-item': editItem(selKey); break;
    case 'fill': { const n = fillFromRecurring(selKey); toast(n ? `Added ${n} payment${n > 1 ? 's' : ''}` : 'Nothing missing'); if (n) commit(); break; }
    case 'all-paid': D.periods[selKey].items.forEach(i => i.paid = true); commit(); break;
    case 'del-period': if (confirm(`Delete ${keyLabel(selKey, true)} and all its payments?`)) { delete D.periods[selKey]; selKey = currentKey(); commit(); } break;
    case 'new-period': {
      const nk = nextKey(keys().pop()); D.periods[nk] = { payday: defaultPayday(nk), items: [] };
      fillFromRecurring(nk); selKey = nk; year = +nk.slice(0, 4); commit(); toast(`${keyLabel(nk, true)} created from your recurring bills`); break;
    }
    case 'edit-payday': editPayday(); break;
    case 'edit-rec': editRecurring(el.dataset.id); break;
    case 'add-rec': editRecurring(); break;
    case 'edit-payee': editPayee(el.dataset.code); break;
    case 'edit-debt': editDebt(el.dataset.id); break;
    case 'add-debt': editDebt(); break;
    case 'sv-edit': editAccount(el.dataset.id); break;
    case 'whatif': whatIf(el.dataset.id); break;
    case 'cur-setup': currentSetup(); break;
    case 'fp-add': addPasskey(); break;
    case 'fp-del': if (confirm('Remove this fingerprint sign-in?')) { await api('/api/passkey/' + encodeURIComponent(el.dataset.id), { method: 'DELETE' }); fillPasskeys(); } break;
    case 'contract-edit': contractEdit(el.dataset.id); break;
    case 'plan-settings': planSettings(); break;
    case 'plan-refresh': { toast('Fetching Trading 212 balances…'); const r = await api('/api/t212/sync', { method: 'POST' }); if (!r.ok) toast((await r.json()).error || 'Trading 212 isn’t connected'); await refreshFromServer(); break; }
    case 'plan-done': { const P = Core.paydayPlan(D); if (!P.moves?.length) break; if (!confirm(`Record these moves?\n\n${P.moves.map(m => `${m.name}: ${money(m.amount, { pence: true })}`).join('\n')}`)) break; Core.recordPlan(D, P.moves); commit(); toast('Recorded'); break; }
    case 'cur-open': currentSheet(); break;
    case 'mark-bonus': case 'unmark-bonus': { const s = (D.payslips || []).find(x => x.id === el.dataset.id); if (!s) break; const r = Core.payBreakdown(D).months.find(m => m.id === s.id); if (a === 'mark-bonus') s.bonus = Math.round(((+s.bonus || 0) + r.extra) * 100) / 100; else s.bonus = null; commit(); break; }
    case 'solar-edit': solarEdit(); break;
    case 'solar-month': solarMonth(); break;
    case 'retire-edit': retireEdit(); break;
    case 'stmt': importStatement(); break;
    case 't212-setup': t212Setup(); break;
    case 'ha-setup': haSetup(); break;
    case 'energy-settings': energySettingsSheet(); break;
    case 't212-sync': { toast('Syncing with Trading 212…'); const r = await api('/api/t212/sync' + (el.dataset.id ? '?id=' + encodeURIComponent(el.dataset.id) : ''), { method: 'POST' }); const j = await r.json(); if (!r.ok) toast(j.error || 'Sync failed'); else { toast(`Trading 212: ${money(j.value, { pence: true })}`); await refreshFromServer(); } break; }
    case 'ha-sync': { toast('Syncing with Home Assistant…'); const r = await api('/api/solar-ha/poll', { method: 'POST' }); const j = await r.json(); if (!r.ok) toast(j.error || 'Sync failed'); else { toast(`Synced ${j.last?.months ?? 0} months${j.last?.energy_days ? `, ${j.last.energy_days} days of energy costs` : ''}`); await refreshFromServer(); fillIntegrations(); } break; }
    case 't212-off': if (confirm('Disconnect this Trading 212 account? It stays in the planner with its history.')) { await api('/api/t212' + (el.dataset.id ? '?id=' + encodeURIComponent(el.dataset.id) : ''), { method: 'DELETE' }); fillIntegrations(); } break;
    case 'ha-off': if (confirm('Disconnect Home Assistant? Months already recorded stay.')) { await api('/api/solar-ha', { method: 'DELETE' }); fillIntegrations(); } break;
    case 'sv-bal': editBalance(el.dataset.id); break;
    case 'sv-add': editContribution(el.dataset.id); break;
    case 'slip-year': slipYear = +el.dataset.y; render(); break;
    case 'pay-tab': payTab = el.dataset.t; render(); break;
    case 'add-slip': editSlip(); break;
    case 'edit-slip': editSlip(el.dataset.id); break;
    case 'use-pay': {
      const r = D.recurring.find(r => r.payee === 'SALARY'), amt = Math.round(calcPay(D.pay).take / 12 * 100) / 100;
      if (r) { r.amount = amt; commit(); toast('Recurring salary updated (existing months unchanged)'); } break;
    }
    case 'push-on': pushOn(); break;
    case 'push-off': pushOff(); break;
    case 'push-test': { const r = await (await api('/api/push/test', { method: 'POST' })).json(); toast(r.sent ? `Test sent to ${r.sent} device${r.sent > 1 ? 's' : ''}` : 'No devices signed up — turn reminders on first'); break; }
    case 'push-run': { const r = await (await api('/api/push/run', { method: 'POST' })).json(); toast(r.planned.length ? `Sent: ${r.planned.join(' · ')}` : 'Nothing due today — no reminders to send'); break; }
    case 'theme': D.settings.theme = el.dataset.t; applyTheme(); commit(); break;
    case 'export': download(`budget-${today()}.json`, JSON.stringify(D, null, 1), 'application/json'); break;
    case 'export-txt': exportText(); break;
    case 'switch-profile': profileSheet(); break;
    case 'prof-add': case 'prof-rename': case 'prof-pw': case 'prof-nopw': case 'prof-del': await profileAction(a, el.dataset.id); break;
    case 'logout': await api('/api/logout', { method: 'POST' }).catch(() => {}); location.reload(); break;
  }
});
main.addEventListener('input', (e) => {
  if (e.target.closest('#payform')) {
    const n = e.target.name, v = e.target.tagName === 'SELECT' ? e.target.value : +e.target.value;
    if (n.startsWith('r.')) D.pay.rates[n.slice(2)] = v; else D.pay[n] = v;
    payLive(); dirty = true; clearTimeout(saveTimer); saveTimer = setTimeout(save, 800); setSync('Saving…');
  }
  if (e.target.id === 'set-decpay') { const v = +e.target.value; if (v >= 1 && v <= 31) D.settings.decemberPayday = v; else delete D.settings.decemberPayday; dirty = true; clearTimeout(saveTimer); saveTimer = setTimeout(save, 800); }
  if (e.target.id === 'set-payday') { const v = Math.max(1, Math.min(31, +e.target.value || 23)); D.settings.payday = v; dirty = true; clearTimeout(saveTimer); saveTimer = setTimeout(save, 800); }
});
main.addEventListener('change', async (e) => {
  const nk = e.target.dataset?.notify;
  if (nk) { D.settings.notify = { ...NS(), [nk]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }; commit(); return; }
  if (e.target.id === 'slip-file') { const fs = [...e.target.files]; e.target.value = ''; return importPdfs(fs); }
  if (e.target.id === 'slip-csv') { const f = e.target.files[0]; e.target.value = ''; return f && importCsv(f); }
  if (e.target.id !== 'import' || !e.target.files[0]) return;
  try {
    const j = JSON.parse(await e.target.files[0].text()), data = j.data && j.rev ? j.data : j;
    if (!data.periods || !data.payees) throw new Error('not a budget file');
    if (!confirm('Replace everything with the imported file? (The current version stays in the server backups.)')) return;
    D = data; commit(); toast('Imported');
  } catch (err) { toast('Import failed: ' + err.message); }
});

function applyTheme() { const t = D?.settings?.theme || 'auto'; if (t === 'auto') document.documentElement.removeAttribute('data-theme'); else document.documentElement.dataset.theme = t; }

// ---------------------------------------------------------------- profiles
// Separate budgets for different people. The server decides which one a request is for (the bp_profile cookie, checked
// against who's signed in); switching sets the cookie and reloads.
let PROFILES = null;
const PCOLORS = ['#2f6f5e', '#b0503c', '#3d5a9b', '#8a5a9e', '#b5832a', '#2b7a8c'];
const profColor = (id) => { const i = PROFILES ? PROFILES.profiles.findIndex(p => p.id === id) : -1; if (i >= 0) return PCOLORS[i % PCOLORS.length]; let h = 0; for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) % 360; return `hsl(${h} 45% 42%)`; };
const avatar = (p, size = 26) => `<span class="pavatar" style="--pc:${profColor(p.id)};width:${size}px;height:${size}px;font-size:${Math.round(size * .48)}px">${esc((p.name || '?').trim()[0] || '?').toUpperCase()}</span>`;
function whoBar() {
  if (!PROFILES || PROFILES.profiles.length < 2) return '';
  const cur = PROFILES.profiles.find(p => p.id === PROFILES.current) || PROFILES.profiles[0];
  return `<button class="whobar" data-act="switch-profile" title="Switch profile">${avatar(cur, 24)}<span>${esc(cur.name)}’s budget</span><span class="chev">▾</span></button>`;
}
function switchProfile(id) {
  document.cookie = `bp_profile=${encodeURIComponent(id)}; path=/; max-age=31536000; samesite=lax${location.protocol === 'https:' ? '; secure' : ''}`;
  if (dirty) save();
  setTimeout(() => location.reload(), dirty ? 600 : 0);
}
function profileSheet() {
  const P = PROFILES;
  openSheet(`<h3>Whose budget?</h3>
    <div class="plist">${P.profiles.map(p => `<button class="prow ${p.id === P.current ? 'on' : ''}" data-s="pick" data-id="${esc(p.id)}">${avatar(p, 34)}<span><b>${esc(p.name)}</b><small class="sub">${p.owner ? 'Main profile' : p.login ? 'Has their own sign-in' : 'No sign-in of their own'}</small></span>${p.id === P.current ? '<span class="tick">✓</span>' : ''}</button>`).join('')}</div>
    ${P.me.owner ? '<p class="sub" style="margin:10px 0 0">Add people or give them a sign-in under Settings → Profiles.</p>' : ''}
    <div class="sheet-actions"><button class="btn" data-s="cancel">Close</button></div>`, (el) => {
    el.onclick = (e) => { const b = e.target.closest('[data-s]'); if (!b) return; if (b.dataset.s === 'cancel') return closeSheet(); if (b.dataset.s === 'pick') { if (b.dataset.id === P.current) return closeSheet(); closeSheet(); switchProfile(b.dataset.id); } };
  });
}
function fillProfiles() {
  const el = $('#profiles-card'); if (!el || !PROFILES) return;
  const P = PROFILES, me = P.me;
  if (!me.owner) {
    el.innerHTML = `<p class="sub" style="margin-top:0">You’re signed in as <b>${esc(me.name)}</b>. Only your own budget is visible to you.</p>
      <div class="row-btns"><button class="btn sm" data-act="prof-pw" data-id="${esc(me.id)}">Change my password</button></div>`;
    return;
  }
  el.innerHTML = `<p class="sub" style="margin-top:0">Each profile is a separate budget — its own bills, debts, accounts and payday. You can see them all; someone with their own sign-in sees only theirs.</p>
    ${P.profiles.map(p => `<div class="mini-row prof">${avatar(p, 30)}<span><b>${esc(p.name)}</b> <small class="sub">${p.owner ? 'main · signs in with the app password' : p.login ? 'has their own sign-in' : 'no sign-in yet'}</small></span>
      <span class="row-btns" style="margin:0;justify-content:flex-end">
        <button class="btn sm ghost" data-act="prof-rename" data-id="${esc(p.id)}">Rename</button>
        ${p.owner ? '' : `<button class="btn sm ghost" data-act="prof-pw" data-id="${esc(p.id)}">${p.login ? 'Change password' : 'Set a password'}</button>${p.login ? `<button class="btn sm ghost" data-act="prof-nopw" data-id="${esc(p.id)}">Remove sign-in</button>` : ''}<button class="btn sm ghost danger" data-act="prof-del" data-id="${esc(p.id)}">Delete</button>`}
      </span></div>`).join('')}
    <div class="row-btns" style="margin-top:10px"><button class="btn sm primary" data-act="prof-add">＋ Add a profile</button></div>`;
}
async function refreshProfiles() { try { PROFILES = await (await api('/api/profiles')).json(); } catch {} fillProfiles(); render(); }
async function profileAction(act, id) {
  const p = PROFILES.profiles.find(x => x.id === id) || PROFILES.me;
  if (act === 'prof-add') {
    const name = prompt('Who is this budget for?'); if (!name || !name.trim()) return;
    const r = await api('/api/profiles', { method: 'POST', body: JSON.stringify({ name: name.trim() }) }); const j = await r.json();
    if (!r.ok) return toast(j.error); toast(`Added ${j.name}`); return refreshProfiles();
  }
  if (act === 'prof-rename') {
    const name = prompt('New name', p.name); if (!name || !name.trim() || name.trim() === p.name) return;
    const r = await api('/api/profiles/' + id, { method: 'PUT', body: JSON.stringify({ name: name.trim() }) }); const j = await r.json();
    if (!r.ok) return toast(j.error); toast('Renamed'); return refreshProfiles();
  }
  if (act === 'prof-pw') {
    return openSheet(`<h3>${p.id === PROFILES.me.id ? 'Change my password' : `Password for ${esc(p.name)}`}</h3>
      <p class="sub" style="margin-top:-8px">${p.id === PROFILES.me.id ? '' : `${esc(p.name)} signs in with this and sees only their own budget. They can add their fingerprint once they’re in. `}At least 8 characters, and different from any other profile’s — the password is how the app knows who’s signing in.</p>
      <div class="field"><label>New password</label><input type="password" name="pw1" autocomplete="new-password"></div>
      <div class="field"><label>Again</label><input type="password" name="pw2" autocomplete="new-password"></div>
      <p class="lerr" id="pwerr"></p>
      <div class="sheet-actions"><button class="btn" data-s="cancel">Cancel</button><button class="btn primary" data-s="save">Save</button></div>`, (el) => {
      el.onclick = async (e) => {
        const a = e.target.closest('[data-s]')?.dataset.s; if (!a) return; if (a === 'cancel') return closeSheet();
        const a1 = val('pw1'), a2 = val('pw2'), err = $('#pwerr', el);
        if (a1 !== a2) return err.textContent = 'Those don’t match';
        const r = await api('/api/profiles/' + p.id, { method: 'PUT', body: JSON.stringify({ password: a1 }) }); const j = await r.json();
        if (!r.ok) return err.textContent = j.error;
        closeSheet(); toast('Password saved'); refreshProfiles();
      };
    });
  }
  if (act === 'prof-nopw') {
    if (!confirm(`Remove ${p.name}’s sign-in? Their budget stays; they won’t be able to sign in until you set a new password.`)) return;
    await api('/api/profiles/' + id, { method: 'PUT', body: JSON.stringify({ password: null }) }); toast('Sign-in removed'); return refreshProfiles();
  }
  if (act === 'prof-del') {
    if (prompt(`This deletes ${p.name}’s whole budget (the server keeps a copy of the file). Type their name to confirm.`) !== p.name) return;
    const r = await api('/api/profiles/' + id, { method: 'DELETE' }); if (!r.ok) return toast((await r.json()).error);
    toast(`${p.name} deleted`);
    if (PROFILES.current === id) return switchProfile(PROFILES.owner);
    return refreshProfiles();
  }
}

// ---------------------------------------------------------------- login & boot
const canPasskey = () => !!(window.PublicKeyCredential && window.SimpleWebAuthnBrowser);
async function passkeyUnlock(lock) {
  const o = await fetch('/api/passkey/login/options', { method: 'POST' }); const oj = await o.json();
  if (!o.ok) throw new Error(oj.error || 'Fingerprint isn’t set up');
  const response = await SimpleWebAuthnBrowser.startAuthentication({ optionsJSON: oj.options });
  const v = await fetch('/api/passkey/login/verify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket: oj.ticket, response, lock }) });
  if (!v.ok) throw new Error((await v.json().catch(() => ({}))).error || 'Fingerprint check failed');
}
async function showLogin(state) {
  state ||= await fetch('/api/session').then(r => r.json()).catch(() => ({}));
  $('#nav').hidden = true; document.body.classList.add('locked'); closeSheet?.();
  const fp = canPasskey() && state.passkeys > 0, locked = !!state.locked;
  main.innerHTML = `<div class="login"><form class="card" id="login" autocomplete="on">
    <div class="plate"><img src="/icon.svg" alt=""><h1>Budget Planner</h1><div class="hand">${locked ? 'locked' : 'household accounts'}</div></div>
    ${fp ? `<button type="button" class="btn primary" id="fp" style="width:100%;margin-bottom:12px">👆 ${locked ? 'Unlock' : 'Sign in'} with fingerprint</button>` : ''}
    <div id="pwbox" ${fp && locked ? 'hidden' : ''}>
    <input type="password" name="pw" placeholder="Password" autocomplete="current-password" aria-label="Password" ${fp ? '' : 'required autofocus'}>
    <button class="btn ${fp ? '' : 'primary'}">Unlock</button></div>
    ${fp && locked ? '<button type="button" class="btn ghost sm" id="usepw" style="margin-top:6px">Use password instead</button>' : ''}
    <p class="lerr" id="lerr" role="alert"></p></form></div>`;
  const f = $('#login'), done = () => { $('#nav').hidden = false; document.body.classList.remove('locked'); return boot(); };
  const tryFp = async () => { $('#lerr').textContent = ''; try { await passkeyUnlock(); return done(); } catch (e) { if (e.name !== 'NotAllowedError') $('#lerr').textContent = e.message; } };
  if (fp) { $('#fp').onclick = tryFp; if (locked) setTimeout(tryFp, 250); }
  $('#usepw')?.addEventListener('click', () => { $('#pwbox').hidden = false; $('#usepw').hidden = true; f.pw.focus(); });
  f.onsubmit = async (e) => {
    e.preventDefault(); if (!f.pw.value) return;
    const btn = f.querySelector('#pwbox button'); btn.disabled = true; btn.textContent = 'Checking…'; $('#lerr').textContent = '';
    const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: f.pw.value }) }).catch(() => null);
    if (r?.ok) return done();
    btn.disabled = false; btn.textContent = 'Unlock';
    $('#lerr').textContent = r ? 'Wrong password' : 'Can’t reach the server';
    f.classList.remove('shake'); void f.offsetWidth; f.classList.add('shake'); f.pw.select();
  };
}
// coming back to the app after a while: if this device is locked, cover the screen straight away
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || document.body.classList.contains('locked')) return;
  const s = await fetch('/api/session').then(r => r.json()).catch(() => null);
  if (s && (s.locked || (s.needLogin && !s.ok))) showLogin(s);
});
// ---- settings: fingerprint
async function fillPasskeys() {
  const el = $('#fp-card'); if (!el) return;
  if (!canPasskey()) { el.innerHTML = '<p class="sub" style="margin-top:0">This browser doesn’t support fingerprint sign-in.</p>'; return; }
  const j = await (await api('/api/passkeys')).json();
  el.innerHTML = `<p class="sub" style="margin-top:0">Sign in with your fingerprint (or face / device PIN) instead of the password. Add each phone or computer you use.</p>
    ${j.passkeys.map(p => `<div class="mini-row"><span><b>${esc(p.name)}</b> <small class="sub">added ${fmtDate(p.created.slice(0, 10), false)}${p.lastUsed ? ` · used ${ago(p.lastUsed)}` : ''}</small></span><span></span><button class="btn sm ghost danger" data-act="fp-del" data-id="${esc(p.id)}">Remove</button></div>`).join('')}
    <div class="row-btns" style="margin-top:8px"><button class="btn sm primary" data-act="fp-add">＋ Add this device</button></div>
    ${j.passkeys.length ? `<label class="toggle" style="margin-top:12px"><input type="checkbox" id="fp-lock" ${j.lock ? 'checked' : ''}> Lock this device: ask for a fingerprint when the app is opened after ${j.lockMinutes} minutes away</label>` : ''}`;
  $('#fp-lock')?.addEventListener('change', async (e) => { await api('/api/lock', { method: 'POST', body: JSON.stringify({ on: e.target.checked }) }); toast(e.target.checked ? 'This device is now locked with your fingerprint' : 'Lock turned off for this device'); });
}
async function addPasskey() {
  const name = prompt('Name this device', /android/i.test(navigator.userAgent) ? 'Android phone' : /iphone|ipad/i.test(navigator.userAgent) ? 'iPhone' : 'This computer');
  if (name === null) return;
  try {
    const o = await (await api('/api/passkey/register/options', { method: 'POST' })).json();
    const response = await SimpleWebAuthnBrowser.startRegistration({ optionsJSON: o.options });
    const v = await api('/api/passkey/register/verify', { method: 'POST', body: JSON.stringify({ ticket: o.ticket, response, name }) });
    if (!v.ok) throw new Error((await v.json()).error);
    toast('Fingerprint added'); fillPasskeys();
  } catch (e) { if (e.name !== 'NotAllowedError') toast(e.name === 'InvalidStateError' ? 'This device is already added' : e.message); }
}
async function boot() {
  const s = await (await fetch('/api/session')).json();
  if (s.needLogin && !s.ok) return showLogin(s);
  try { PROFILES = await (await api('/api/profiles')).json(); } catch (e) { if (e.message === 'auth') return; PROFILES = null; }
  await load();
  try { const r = await api('/api/holidays'); if (r.ok) Core.setHolidays((await r.json()).dates); } catch {}
  try { const r = await api('/api/base-rate'); if (r.ok) { const j = await r.json(); BASE = { series: Core.mergeBaseRates(Core.BASE_RATE_FALLBACK, j.series), current: j.current, live: j.live }; } } catch {}
  applyTheme();
  if (pushSupported() && Notification.permission === 'granted') navigator.serviceWorker.register('/sw.js').catch(() => {});
  const ck = currentKey(); selKey = ck; year = +ck.slice(0, 4);
  if (yearKeys(year).length < 2 && yearKeys(year + 1).length) year++;
  const h = location.hash.slice(1); if (['overview', 'month', 'bills', 'debts', 'savings', 'pay', 'settings'].includes(h)) view = h;
  render();
}
window.addEventListener('beforeunload', (e) => { if (dirty) { save(); e.preventDefault(); } });
boot().catch(e => { if (e.message !== 'auth') main.innerHTML = `<div class="empty">Couldn’t load: ${esc(e.message)}</div>`; });
