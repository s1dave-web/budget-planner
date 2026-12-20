'use strict';
// Trading 212 Stocks ISA sync: value, fund split, deposits/withdrawals (for the ISA allowance) and dividends.
// The API key and secret live in /data/t212.json, never in the budget data the browser sees.
const fs = require('fs'), fsp = fs.promises, path = require('path');
const C = require('./core');

const BASES = { live: 'https://live.trading212.com/api/v0', demo: 'https://demo.trading212.com/api/v0' };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function createT212({ dataDir, mutate, runAs = (id, fn) => fn(), owner = () => 'main' }) {
  // each connection belongs to a profile (budget); ones from before profiles existed belong to the owner
  const profOf = (c) => c.profile || owner();
  const inProfile = (c, fn) => runAs(profOf(c), fn);
  const file = path.join(dataDir, 't212.json');
  // One connection per Trading 212 account (each account has its own API key): { connections: [ {id, key, secret, env, account, kind, ...} ] }
  let store = { connections: [] };
  try { const raw = JSON.parse(fs.readFileSync(file, 'utf8')); store = raw.connections ? raw : raw.key ? { connections: [{ id: 'isa', kind: 'stocks_isa', ...raw }] } : store; } catch {}
  const save = () => fsp.writeFile(file, JSON.stringify(store, null, 1), { mode: 0o600 });
  const running = {};

  async function api(p, c) {
    const url = p.startsWith('http') ? p : (process.env.T212_BASE || BASES[c.env] || BASES.live) + p.replace(/^\/api\/v0/, '');
    for (let tries = 0; tries < 4; tries++) {
      const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 30000);
      let r;
      try { r = await fetch(url, { signal: ctl.signal, headers: { Authorization: 'Basic ' + Buffer.from(`${c.key}:${c.secret}`).toString('base64'), Accept: 'application/json' } }); }
      finally { clearTimeout(timer); }
      if (r.status === 429) { const reset = +r.headers.get('x-ratelimit-reset'); await sleep(Math.min(65000, Math.max(2000, reset ? reset * 1000 - Date.now() + 500 : 10000))); continue; }
      if (r.status === 401 || r.status === 403) throw new Error('Trading 212 rejected the API key (check the key, secret and its permissions)');
      if (!r.ok) throw new Error(`Trading 212 ${r.status} on ${p.split('?')[0]}`);
      return r.json();
    }
    throw new Error('Trading 212 rate limit — try again in a minute');
  }
  // Walk a paginated history list, newest first, stopping once we reach things we already have.
  async function pages(cfg, first, known, max = 60) {
    const out = []; let next = first;
    for (let i = 0; next && i < max; i++) {
      const pg = await api(next, cfg); const items = pg.items || [];
      out.push(...items);
      if (known && items.length && items.every(known)) break;
      next = pg.nextPagePath ? (pg.nextPagePath.startsWith('/api/v0') ? pg.nextPagePath : '/api/v0' + pg.nextPagePath) : null;
      if (next) await sleep(3200); // 20 requests a minute
    }
    return out;
  }

  async function syncOne(cfg, { full = false } = {}) {
    if (!cfg.key || !cfg.secret) throw new Error('Trading 212 isn’t set up');
    if (running[cfg.id]) return running[cfg.id];
    return (running[cfg.id] = (async () => {
      try {
        const summary = await api('/equity/account/summary', cfg); await sleep(1100);
        const positions = await api('/equity/positions', cfg);
        const knownTx = new Set(cfg.full && !full ? cfg.txRefs || [] : []), knownDiv = new Set(cfg.full && !full ? cfg.divRefs || [] : []);
        const tx = await pages(cfg, '/api/v0/equity/history/transactions?limit=50', (t) => knownTx.has(String(t.reference)));
        const divs = await pages(cfg, '/api/v0/equity/history/dividends?limit=50', (d) => knownDiv.has(String(d.reference)));
        const res = await mutate((D) => {
          D.savings ||= { accounts: [] }; D.savings.accounts ||= [];
          const kind = cfg.kind || 'stocks_isa', others = new Set(store.connections.filter(x => x !== cfg).map(x => x.account).filter(Boolean));
          let acc = D.savings.accounts.find(a => a.id === cfg.account)
            || D.savings.accounts.find(a => !others.has(a.id) && a.sync?.provider === 't212' && a.type === kind)
            || D.savings.accounts.find(a => !others.has(a.id) && a.type === kind && /trading ?212/i.test(`${a.provider} ${a.name} ${a.logo}`));
          if (!acc) { acc = { id: C.uid(), name: kind === 'invest' ? 'Trading 212 Invest' : 'Trading 212 Stocks ISA', type: kind, provider: 'Trading 212', logo: 'trading212.com', balances: [], contributions: [], holdings: [] }; D.savings.accounts.push(acc); }
          if (acc.type === 'other') acc.type = kind;
          const t = C.today(), total = C.round2(+summary.totalValue || 0);
          acc.balances = (acc.balances || []).filter(b => b.date !== t);
          const pl = summary.investments && summary.investments.unrealizedProfitLoss != null ? C.round2(+summary.investments.unrealizedProfitLoss) : null;
          acc.balances.push({ date: t, value: total, source: 't212', ...(pl != null ? { pl } : {}) });
          acc.balances.sort((a, b) => a.date.localeCompare(b.date));
          // fund split by current value, merged by ticker; uninvested cash shown when it matters
          const by = {};
          for (const p of positions || []) {
            const tk = C.t212Ticker(p.instrument?.ticker || p.ticker), v = +(p.walletImpact?.currentValue ?? (p.quantity * p.currentPrice)) || 0;
            (by[tk] ||= { ticker: tk, name: p.instrument?.name || '', value: 0 }).value += v;
          }
          const cash = +(summary.cash?.availableToTrade || 0) + +(summary.cash?.inPies || 0);
          if (total && cash / total > 0.01) by.CASH = { ticker: 'CASH', name: 'Uninvested cash', value: cash };
          const tot = Object.values(by).reduce((s, h) => s + h.value, 0);
          if (tot) acc.holdings = Object.values(by).sort((a, b) => b.value - a.value).map(h => ({ ticker: h.ticker, name: h.name, pct: Math.round(h.value / tot * 1000) / 10 }));
          // money in and out: deposits/withdrawals count toward the ISA allowance, transfers in from another ISA don't
          acc.contributions ||= [];
          const have = new Set(acc.contributions.map(c => c.ref).filter(Boolean));
          const KIND = { DEPOSIT: 'personal', WITHDRAW: 'personal', TRANSFER: 'transfer', INTEREST_ON_FREE_CASH: 'interest', LENDING_INTEREST: 'interest', FEE: 'fee' };
          let added = 0;
          for (const x of tx) {
            const ref = 't212:' + x.reference;
            if (!KIND[x.type]) { (cfg.otherTypes ||= {})[x.type] = (cfg.otherTypes[x.type] || 0) + (have.has(ref) ? 0 : 1); continue; }
            if (have.has(ref)) continue;
            const amt = Math.abs(+x.amount || 0) * (x.type === 'WITHDRAW' || x.type === 'FEE' ? -1 : 1);
            acc.contributions.push({ id: C.uid(), ref, date: String(x.dateTime).slice(0, 10), amount: C.round2(amt), kind: KIND[x.type], note: x.type === 'TRANSFER' ? 'ISA transfer' : '' });
            have.add(ref); added++;
          }
          acc.contributions.sort((a, b) => a.date.localeCompare(b.date));
          acc.dividends ||= [];
          const haveD = new Set(acc.dividends.map(d => d.ref));
          for (const d of divs) {
            const ref = String(d.reference); if (haveD.has(ref)) continue;
            acc.dividends.push({ ref, date: String(d.paidOn).slice(0, 10), ticker: C.t212Ticker(d.instrument?.ticker || d.ticker), amount: C.round2(+d.amount || 0) }); haveD.add(ref);
          }
          acc.dividends.sort((a, b) => a.date.localeCompare(b.date));
          acc.sync = { provider: 't212', at: new Date().toISOString(), invested: C.round2(+summary.investments?.totalCost || 0), gain: C.round2(+summary.investments?.unrealizedProfitLoss || 0), cash: C.round2(cash) };
          return { account: acc.id, name: acc.name, value: total, holdings: acc.holdings, new_payments: added, dividends: acc.dividends.length };
        });
        cfg.account = res.account; cfg.full = true; cfg.lastSync = new Date().toISOString(); cfg.lastError = null;
        cfg.txRefs = [...new Set([...(cfg.txRefs || []), ...tx.map(x => String(x.reference))])].slice(-3000);
        cfg.divRefs = [...new Set([...(cfg.divRefs || []), ...divs.map(x => String(x.reference))])].slice(-3000);
        await save();
        return res;
      } catch (e) { cfg.lastError = e.message; cfg.lastTry = new Date().toISOString(); await save(); throw e; }
      finally { delete running[cfg.id]; }
    })());
  }
  // Sync every connection (or one by id). Returns a result per account; throws only if all fail.
  async function sync({ id, full, profile } = {}) {
    const list = store.connections.filter(c => (!id || c.id === id) && (!profile || profOf(c) === profile));
    if (!list.length) throw new Error('Trading 212 isn’t set up');
    const out = [], errs = [];
    for (const c of list) { try { out.push(await inProfile(c, () => syncOne(c, { full }))); } catch (e) { errs.push(`${c.label || c.kind}: ${e.message}`); } }
    if (!out.length) throw new Error(errs.join('; '));
    const res = { accounts: out, value: C.round2(out.reduce((s, r) => s + r.value, 0)) };
    if (errs.length) res.errors = errs;
    return res;
  }
  const statusOf = (c) => ({ id: c.id, kind: c.kind || 'stocks_isa', label: c.label || (c.kind === 'invest' ? 'Invest' : 'Stocks ISA'), account: c.account || null, lastSync: c.lastSync || null, lastError: c.lastError || null, keyHint: c.key ? c.key.slice(0, 4) + '…' : null });

  return {
    status: (profile) => { const list = store.connections.filter(c => !profile || profOf(c) === profile); return { configured: list.length > 0, connections: list.map(statusOf) }; },
    async configure({ id, key, secret, env = 'live', account, kind = 'stocks_isa', profile = owner() }) {
      if (!key || !secret) throw new Error('Enter the API key and the secret');
      const c = { key: String(key).trim(), secret: String(secret).trim(), env: env === 'demo' ? 'demo' : 'live' };
      await api('/equity/account/summary', c); // check it works before saving
      let conn = id ? store.connections.find(x => x.id === id && profOf(x) === profile) : null;
      if (!conn) { conn = { id: C.uid(), profile }; store.connections.push(conn); }
      Object.assign(conn, c, { kind: kind === 'invest' ? 'invest' : 'stocks_isa', account: account || conn.account || null, full: false, txRefs: [], divRefs: [] });
      conn.label = conn.kind === 'invest' ? 'Invest' : 'Stocks ISA';
      await save();
      const r = await inProfile(conn, () => syncOne(conn, { full: true }));
      return { ...r, accounts: [r] };
    },
    async remove(id, profile) { store.connections = store.connections.filter(c => (profile && profOf(c) !== profile) || (id && c.id !== id)); await save(); },
    connections: (profile) => store.connections.filter(c => !profile || profOf(c) === profile).map(statusOf),
    sync,
    start() {
      const tick = () => { for (const c of store.connections) if (c.key && (!c.lastSync || Date.now() - Date.parse(c.lastSync) > 6 * 3600e3)) inProfile(c, () => syncOne(c)).catch(e => console.log('Trading 212 sync failed:', e.message)); };
      setTimeout(tick, 15000).unref(); setInterval(tick, 30 * 60e3).unref();
    },
  };
}
module.exports = { createT212 };
