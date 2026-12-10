// Budget Planner — tiny zero-dependency Node server.
// Serves the web app, stores data in a JSON file, caches company logos, and protects it all with a password.
'use strict';
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 1212);
const DATA_DIR = process.env.DATA_DIR || '/data';
const PASSWORD = process.env.APP_PASSWORD || '';
const SESSION_DAYS = Number(process.env.SESSION_DAYS || 30);
const MAX_BACKUPS = Number(process.env.MAX_BACKUPS || 50);
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
const MCP_TOKEN = process.env.MCP_TOKEN || '';
const REDIRECT_HOSTS = (process.env.OAUTH_REDIRECT_HOSTS || 'claude.ai,claude.com').split(',').map(s => s.trim()).filter(Boolean);
const { createMcp } = require('./lib/mcp');
const { createOAuth } = require('./lib/oauth');

const PUB = path.join(__dirname, 'public');
const SEED = path.join(__dirname, 'seed', 'budget.json');
const DATA_FILE = path.join(DATA_DIR, 'budget.json');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const LOGO_DIR = path.join(DATA_DIR, 'logos');
const SLIP_DIR = path.join(DATA_DIR, 'payslips');
const PDFJS = path.join(__dirname, 'node_modules', 'pdfjs-dist', 'build');

for (const d of [DATA_DIR, BACKUP_DIR, LOGO_DIR, SLIP_DIR]) fs.mkdirSync(d, { recursive: true });
if (!fs.existsSync(DATA_FILE)) {
  const seed = JSON.parse(fs.readFileSync(SEED, 'utf8'));
  if (!Object.keys(seed.periods).length) { // starter budget: create the current month from the recurring bills
    const C = require('./lib/core'), d = new Date(), k = `${d.getFullYear()}-${C.pad(d.getMonth() + 1)}`;
    seed.periods[k] = { payday: C.defaultPayday(seed, k), items: [] };
    C.fillFromRecurring(seed, k);
  }
  fs.writeFileSync(DATA_FILE, JSON.stringify({ rev: 1, data: seed }));
  console.log('Created', DATA_FILE, 'from seed');
}

// ---------- sessions ----------
const SECRET = process.env.SESSION_SECRET || (() => {
  const f = path.join(DATA_DIR, '.secret');
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  return fs.readFileSync(f, 'utf8').trim();
})();
const hmac = (s) => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');
// Session token: "<expiry>[~L].<sig>". The ~L flag means this device asked to be locked with a fingerprint: it then also
// needs a short-lived unlock cookie (bp_unlock), renewed while the app is in use and gone after LOCK_MINUTES away.
const LOCK_MINUTES = Number(process.env.LOCK_MINUTES || 5);
const makeToken = (lock = false) => { const exp = String(Date.now() + SESSION_DAYS * 864e5) + (lock ? '~L' : ''); return exp + '.' + hmac(exp); };
const makeUnlock = () => { const exp = 'U' + String(Date.now() + LOCK_MINUTES * 60e3); return exp + '.' + hmac(exp); };
function tokenInfo(t) {
  if (!t) return null;
  const [body, sig] = t.split('.');
  if (!body || !sig) return null;
  const a = Buffer.from(sig), b = Buffer.from(hmac(body));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const exp = Number(body.replace(/^U/, '').replace(/~L$/, ''));
  return exp > Date.now() ? { exp, lock: body.endsWith('~L'), unlock: body.startsWith('U') } : null;
}
const validToken = (t) => { const i = tokenInfo(t); return !!i && !i.unlock; };
const cookies = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(p => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
// 'ok' | 'locked' | false
function authState(req) {
  if (!PASSWORD) return 'ok';
  const c = cookies(req), si = tokenInfo(c.bp_session);
  if (!si || si.unlock) return false;
  if (!si.lock) return 'ok';
  const ui = tokenInfo(c.bp_unlock);
  return ui && ui.unlock ? 'ok' : 'locked';
}
const authed = (req) => authState(req) === 'ok';
const sessionCookie = (req, lock) => `bp_session=${makeToken(lock)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${isHttps(req) ? '; Secure' : ''}`;
const unlockCookie = (req) => `bp_unlock=${makeUnlock()}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${LOCK_MINUTES * 60}${isHttps(req) ? '; Secure' : ''}`;
const isHttps = (req) => (req.headers['x-forwarded-proto'] || '').includes('https');
const sameHash = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest());

// ---------- helpers ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.mjs': 'text/javascript; charset=utf-8', '.pdf': 'application/pdf', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
};
function send(res, code, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  const payload = isBuf || typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(code, { ...SEC_HEADERS, 'Content-Type': isBuf ? 'application/octet-stream' : (typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json'), ...headers });
  res.end(payload);
}
function readBody(req, limit = 5e6) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
function readBuf(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
function readRaw(req, limit = 1e5) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
const readForm = async (req) => Object.fromEntries(new URLSearchParams(await readRaw(req)));
const readStore = async () => JSON.parse(await fsp.readFile(DATA_FILE, 'utf8'));
let writing = Promise.resolve();
async function writeStore(store, prevRaw) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  await fsp.writeFile(path.join(BACKUP_DIR, `budget-${stamp}.json`), prevRaw);
  const files = (await fsp.readdir(BACKUP_DIR)).filter(f => f.endsWith('.json')).sort();
  for (const f of files.slice(0, Math.max(0, files.length - MAX_BACKUPS))) await fsp.unlink(path.join(BACKUP_DIR, f)).catch(() => {});
  const tmp = DATA_FILE + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify(store));
  await fsp.rename(tmp, DATA_FILE);
}

// apply a change to the budget as one saved revision (used by the MCP tools)
function mutate(fn) {
  const job = writing.then(async () => {
    const raw = await fsp.readFile(DATA_FILE, 'utf8');
    const cur = JSON.parse(raw);
    const data = JSON.parse(JSON.stringify(cur.data));
    const result = await fn(data);
    try { CORE.applyPlanTransfers(data); } catch (e) { console.log('Payday transfers:', e.message); }
    const next = { rev: cur.rev + 1, data, savedAt: new Date().toISOString() };
    await writeStore(next, raw);
    return result;
  });
  writing = job.catch(() => {});
  return job;
}
// ---------- Bank of England base rate (for tracker mortgages) ----------
const CORE = require('./lib/core');
const BASE_FILE = path.join(DATA_DIR, 'base-rate.json');
let baseCache = { series: [], fetchedAt: null, ok: false };
try { baseCache = JSON.parse(fs.readFileSync(BASE_FILE, 'utf8')); } catch {}
const BOE_URL = 'https://www.bankofengland.co.uk/boeapps/database/_iadb-fromshowcolumns.asp?csv.x=yes&Datefrom=01/Jan/2020&Dateto=now&SeriesCodes=IUDBEDR&CSVF=TN&UsingCodes=Y&VPD=Y&VFD=N';
// Push a notification when the Bank of England changes Bank Rate, with what it does to tracker debts.
async function baseRateAlert(prev, now) {
  const D = (await readStore()).data;
  if (D.settings?.notify?.baseRate === false || D.settings?.notify?.enabled === false) return;
  const after = baseSeries(D), before = after.filter(s => s.from !== now.from);
  const lines = [];
  for (const d of D.debts || []) {
    const a = CORE.debtProjection(D, d, after), b = CORE.debtProjection(D, d, before);
    const ra = a.rateNow.apr, rb = b.rateNow.apr, na = a.next, nb = b.next;
    if (Math.abs(ra - rb) > 0.001 || (na && nb && Math.abs(na.apr - nb.apr) > 0.001)) {
      const pa = a.expected, pb = b.expected;
      lines.push(`${d.name}: ${(na && nb && Math.abs(na.apr - nb.apr) > 0.001 ? na.apr : ra).toFixed(2)}%${pa && pb ? ` · about £${Math.round(pa)}/month (was £${Math.round(pb)})` : ''}`);
    }
  }
  const dir = now.rate < prev.rate ? 'cut' : 'raised';
  await notifier.sendAll({ title: `Base rate ${dir} to ${now.rate}%`, body: (lines.length ? lines.join('\n') : `Was ${prev.rate}%.`) + (lines.length ? '' : ''), url: '/#debts', tag: 'base-rate' });
}
async function refreshBaseRate() {
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(BOE_URL, { signal: ctl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) BudgetPlanner/1.0', Accept: 'text/csv,text/plain,*/*' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const MON = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
    const rows = [];
    for (const line of (await r.text()).split(/\r?\n/)) {
      const m = line.match(/^\s*"?(\d{1,2})[ \/-]([A-Za-z]{3}|\d{1,2})[ \/-](\d{4})"?\s*,\s*"?(-?[\d.]+)/);
      if (!m) continue;
      const mo = MON[m[2]] || +m[2]; if (!mo) continue;
      rows.push({ date: `${m[3]}-${String(mo).padStart(2, '0')}-${m[1].padStart(2, '0')}`, rate: +m[4] });
    }
    rows.sort((a, b) => a.date.localeCompare(b.date));
    const series = [];
    for (const x of rows) if (!series.length || series[series.length - 1].rate !== x.rate) series.push({ from: x.date, rate: x.rate });
    if (rows.length < 50) throw new Error('unexpected response (' + rows.length + ' rows)');
    const prevLatest = baseCache.latest, alerted = baseCache.alerted;
    baseCache = { series, fetchedAt: new Date().toISOString(), ok: true, source: 'Bank of England (IUDBEDR)', latest: series[series.length - 1], alerted: alerted || null };
    const L = baseCache.latest;
    if (!prevLatest) baseCache.alerted = L.from; // first fetch: nothing to compare with
    else if (L.from !== prevLatest.from && L.from !== baseCache.alerted && L.rate !== prevLatest.rate) {
      baseCache.alerted = L.from;
      baseRateAlert(prevLatest, L).catch(e => console.log('Base rate alert failed:', e.message));
    }
    await fsp.writeFile(BASE_FILE, JSON.stringify(baseCache));
    console.log(`Base rate updated: ${baseCache.latest.rate}% since ${baseCache.latest.from}`);
  } catch (e) {
    baseCache = { ...baseCache, ok: false, error: String(e.message || e), triedAt: new Date().toISOString() };
    console.log('Base rate fetch failed (using saved/fallback rates):', baseCache.error);
  } finally { clearTimeout(timer); }
}
refreshBaseRate(); setInterval(refreshBaseRate, 6 * 3600e3).unref();
// England & Wales bank holidays from GOV.UK (one-off changes); the regular ones are calculated in core
const HOL_FILE = path.join(DATA_DIR, 'bank-holidays.json');
let holidays = { dates: [], fetchedAt: null };
try { holidays = JSON.parse(fs.readFileSync(HOL_FILE, 'utf8')); CORE.setHolidays(holidays.dates); } catch {}
async function refreshHolidays() {
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch('https://www.gov.uk/bank-holidays.json', { signal: ctl.signal, headers: { Accept: 'application/json', 'User-Agent': 'BudgetPlanner/1.0' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const ev = (await r.json())['england-and-wales']?.events || [];
    if (ev.length < 20) throw new Error('unexpected response');
    holidays = { dates: ev.map(e => e.date).filter(Boolean).sort(), fetchedAt: new Date().toISOString() };
    CORE.setHolidays(holidays.dates);
    await fsp.writeFile(HOL_FILE, JSON.stringify(holidays));
    console.log(`Bank holidays updated (${holidays.dates[0]} to ${holidays.dates[holidays.dates.length - 1]})`);
  } catch (e) { console.log('Bank holiday fetch failed (using calculated dates):', e.message); }
  finally { clearTimeout(timer); }
}
refreshHolidays(); setInterval(refreshHolidays, 24 * 3600e3).unref();
const baseSeries = (D) => CORE.mergeBaseRates(CORE.BASE_RATE_FALLBACK, baseCache.series, D && D.baseRates);
const baseInfo = (D) => { const series = baseSeries(D); return { series, current: series[series.length - 1], fetchedAt: baseCache.fetchedAt, live: !!baseCache.ok, error: baseCache.ok ? undefined : baseCache.error, manual: (D && D.baseRates) || [] }; };


// ---- one-off: read the employer pension line from payslip PDFs stored before that field existed
async function slipItems(bytes) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, verbosity: 0, useSystemFonts: false }).promise;
  const items = [];
  for (let p = 1; p <= Math.min(doc.numPages, 3); p++) {
    for (const it of (await (await doc.getPage(p)).getTextContent()).items) if (it.str && it.str.trim()) items.push({ page: p, x: it.transform[4], y: it.transform[5], w: it.width, s: it.str.trim() });
  }
  await doc.destroy();
  return items;
}
async function backfillEmployerPension() {
  // Re-read stored payslip PDFs once for lines added to the reader later: employer pension, and bonuses
  // (e.g. Sharing in Success). Only fills fields that are empty.
  try {
    const D = (await readStore()).data;
    const todo = (D.payslips || []).filter(s => s.file && (s.employerPension === undefined || s.linesRead !== 2));
    if (!todo.length) return;
    const found = {};
    for (const s of todo) {
      let f = {};
      try { f = CORE.parsePayslipItems(await slipItems(await fsp.readFile(path.join(SLIP_DIR, s.id + '.pdf'))), !!s.pensionSacrifice).fields; } catch {}
      found[s.id] = { employerPension: f.employerPension ?? null, bonus: f.bonus ?? null, holidaySold: f.holidaySold ?? null };
    }
    let ep = 0, bn = 0, hs = 0;
    await mutate((D) => {
      for (const s of D.payslips || []) {
        const x = found[s.id]; if (!x) continue;
        if (s.employerPension === undefined) { s.employerPension = x.employerPension; if (x.employerPension != null) ep++; }
        if (s.linesRead !== 2) { if (!s.bonus && x.bonus) { s.bonus = x.bonus; bn++; } if (!s.holidaySold && x.holidaySold) { s.holidaySold = x.holidaySold; hs++; } delete s.bonusRead; s.linesRead = 2; }
      }
    });
    console.log(`Re-read ${todo.length} stored payslips: ${ep} employer pension figures, ${bn} bonuses, ${hs} holiday-sold lines`);
  } catch (e) { console.error('Payslip re-read failed:', e.message); }
}
setTimeout(backfillEmployerPension, 3000).unref();

const { createT212 } = require('./lib/t212');
const { createSolarHA } = require('./lib/solarha');
const t212 = createT212({ dataDir: DATA_DIR, mutate });
const solarHA = createSolarHA({ dataDir: DATA_DIR, mutate });
t212.start(); solarHA.start(async () => (await readStore()).data);
const mcp = createMcp({ read: readStore, mutate, baseInfo, t212, solarHA });
// One-off: move existing unpaid bills off weekends and bank holidays (after the bank holiday list has loaded)
setTimeout(() => mutate((D) => { D.settings ||= {}; if (D.settings.workdays) return; const m = CORE.redateRecurring(D); D.settings.workdays = 1; if (m.length) console.log(`Moved ${m.length} payments to working days`); }).catch(e => console.log('Working-day re-date failed:', e.message)), 15000).unref();
const { createNotifier } = require('./lib/notify');
const notifier = createNotifier({ dataDir: DATA_DIR, readStore, mutate, secret: SECRET, contact: process.env.PUSH_CONTACT });
const oauth = createOAuth({ dataDir: DATA_DIR, secret: SECRET + ':oauth', checkPassword: (p) => !!PASSWORD && typeof p === 'string' && sameHash(p, PASSWORD), redirectHosts: REDIRECT_HOSTS });
const baseUrl = (req) => PUBLIC_URL || `${(req.headers['x-forwarded-proto'] || 'http').split(',')[0]}://${req.headers['x-forwarded-host'] || req.headers.host}`;
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id' };

// ---------- logos ----------
const inflight = new Map();
async function fetchImage(url) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 6000);
  try {
    const r = await fetch(url, { signal: ctl.signal, redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 BudgetPlanner' } });
    const type = (r.headers.get('content-type') || '').split(';')[0];
    if (!r.ok || !type.startsWith('image/')) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 100 || buf.length > 1e6) return null;
    return { buf, type };
  } catch { return null; } finally { clearTimeout(t); }
}
async function getLogo(src) {
  const key = crypto.createHash('sha1').update(src).digest('hex');
  const file = path.join(LOGO_DIR, key), meta = file + '.type', miss = file + '.miss';
  if (fs.existsSync(file) && fs.existsSync(meta)) return { buf: await fsp.readFile(file), type: await fsp.readFile(meta, 'utf8') };
  if (fs.existsSync(miss) && Date.now() - fs.statSync(miss).mtimeMs < 7 * 864e5) return null;
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    let urls;
    if (/^https?:\/\//i.test(src)) urls = [src];
    else {
      const d = src.toLowerCase().replace(/^www\./, '');
      urls = [`https://www.google.com/s2/favicons?domain=${d}&sz=128`, `https://icons.duckduckgo.com/ip3/${d}.ico`, `https://${d}/apple-touch-icon.png`];
    }
    for (const u of urls) {
      const img = await fetchImage(u);
      if (img) { await fsp.writeFile(file, img.buf); await fsp.writeFile(meta, img.type); return img; }
    }
    await fsp.writeFile(miss, '');
    return null;
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

// ---------- routes ----------
const failed = new Map(); // ip -> count, for slow-down on bad passwords
const { createPasskeys } = require('./lib/passkey');
const passkeys = createPasskeys({ dataDir: DATA_DIR });
async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;

  if (p === '/healthz') return send(res, 200, 'ok');

  // ---------- MCP connector + OAuth ----------
  const isOauthPath = p.startsWith('/.well-known/oauth') || p.startsWith('/oauth/') || p === '/mcp';
  if (isOauthPath && req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
  if (isOauthPath && !PASSWORD) return send(res, 503, { error: 'Set APP_PASSWORD to enable the MCP connector' }, CORS);
  if (p.startsWith('/.well-known/oauth-protected-resource')) return send(res, 200, oauth.resourceMetadata(baseUrl(req)), CORS);
  if (p.startsWith('/.well-known/oauth-authorization-server')) return send(res, 200, oauth.metadata(baseUrl(req)), CORS);
  if (p === '/oauth/register' && req.method === 'POST') { const r = oauth.register(await readBody(req, 1e4).catch(() => null)); if (r.status !== 201) res.logNote = r.body.error_description; return send(res, r.status, r.body, CORS); }
  if (p === '/oauth/token' && req.method === 'POST') {
    const ct = req.headers['content-type'] || '';
    const form = ct.includes('json') ? await readBody(req, 1e4).catch(() => ({})) : await readForm(req);
    const r = oauth.token(form, (req.headers.authorization || '').replace(/^Basic\s+/i, '') || null);
    req.rpcInfo = `grant=${form.grant_type || '?'}`; if (r.status !== 200) res.logNote = `${r.body.error}: ${r.body.error_description}`;
    return send(res, r.status, r.body, { ...CORS, 'Cache-Control': 'no-store' });
  }
  if (p === '/oauth/authorize') {
    const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
    const q = req.method === 'POST' ? await readForm(req) : Object.fromEntries(url.searchParams);
    const r = oauth.authorize(q, req.method === 'POST' ? (q.password || '') : undefined);
    if (r.failed) { const n = (failed.get(ip) || 0) + 1; failed.set(ip, n); await new Promise(z => setTimeout(z, Math.min(10000, 500 * n))); }
    if (r.status === 400) res.logNote = 'authorize rejected: bad client/redirect/PKCE params';
    if (r.redirect) { failed.delete(ip); res.writeHead(302, { ...SEC_HEADERS, Location: r.redirect }); return res.end(); }
    return send(res, r.status, r.page, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'self'; style-src 'unsafe-inline'; img-src 'self'; frame-ancestors 'none'" });
  }
  if (p === '/mcp') {
    const tok = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const ok = tok && ((MCP_TOKEN && sameHash(tok, MCP_TOKEN)) || oauth.verifyAccess(tok));
    if (!ok) res.logNote = tok ? 'bearer token not valid (expired, or the connector was registered before a restart/secret change)' : 'no bearer token';
    if (!ok) return send(res, 401, { error: 'unauthorized' }, { ...CORS, 'WWW-Authenticate': `Bearer resource_metadata="${baseUrl(req)}/.well-known/oauth-protected-resource"` });
    if (req.method === 'HEAD') { res.writeHead(200, CORS); return res.end(); }
    if (req.method !== 'POST') return send(res, 405, { error: 'Use POST' }, { ...CORS, Allow: 'POST' });
    const body = await readBody(req, 1e6).catch(() => undefined);
    if (body === undefined) return send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, CORS);
    req.rpcInfo = (Array.isArray(body) ? body : [body]).map(m => m?.method === 'tools/call' ? `tools/call:${m.params?.name}` : m?.method).join(',');
    const out = await mcp(body);
    for (const o of [].concat(out || [])) if (o.error) res.logNote = `rpc error ${o.error.code}: ${o.error.message}`; else if (o.result?.isError) res.logNote = o.result.content?.[0]?.text?.slice(0, 160);
    if (!out) { res.writeHead(202, CORS); return res.end(); }
    return send(res, 200, out, CORS);
  }

  if (p === '/api/session') { const st = authState(req); return send(res, 200, { needLogin: !!PASSWORD, ok: st === 'ok', locked: st === 'locked', passkeys: passkeys.count() }); }
  // fingerprint sign-in / unlock (no session needed)
  if (p === '/api/passkey/login/options' && req.method === 'POST') { try { return send(res, 200, await passkeys.loginOptions(req)); } catch (e) { return send(res, 400, { error: e.message }); } }
  if (p === '/api/passkey/login/verify' && req.method === 'POST') {
    const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
    const b = await readBody(req, 2e4).catch(() => ({}));
    try {
      await passkeys.loginVerify(req, b); failed.delete(ip);
      const si = tokenInfo(cookies(req).bp_session), lock = si && !si.unlock ? si.lock : !!b.lock;
      return send(res, 200, { ok: true }, { 'Set-Cookie': [sessionCookie(req, lock), unlockCookie(req)] });
    } catch (e) { const n = (failed.get(ip) || 0) + 1; failed.set(ip, n); await new Promise(r => setTimeout(r, Math.min(10000, 500 * n))); return send(res, 401, { error: e.message }); }
  }

  if (p === '/api/login' && req.method === 'POST') {
    const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
    const body = await readBody(req, 1e4).catch(() => ({}));
    if (PASSWORD && typeof body.password === 'string' && sameHash(body.password, PASSWORD)) {
      failed.delete(ip);
      // a password sign-in on a device that had the fingerprint lock keeps it (and counts as unlocked)
      const si = tokenInfo(cookies(req).bp_session), lock = !!(si && !si.unlock && si.lock) || !!body.lock;
      return send(res, 200, { ok: true }, { 'Set-Cookie': lock ? [sessionCookie(req, true), unlockCookie(req)] : sessionCookie(req, false) });
    }
    const n = (failed.get(ip) || 0) + 1; failed.set(ip, n);
    await new Promise(r => setTimeout(r, Math.min(10000, 500 * n)));
    return send(res, 401, { ok: false });
  }
  if (p === '/api/logout' && req.method === 'POST')
    return send(res, 200, { ok: true }, { 'Set-Cookie': ['bp_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0', 'bp_unlock=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'] });

  if (p === '/api/notify/action' && req.method === 'POST') {
    const b = await readBody(req, 4e3).catch(() => ({}));
    const r = await notifier.action(b.token, b.action);
    return send(res, r.status, r.body);
  }

  if (p.startsWith('/api/')) {
    const st = authState(req);
    if (st === 'locked') return send(res, 401, { error: 'locked', locked: true });
    if (!st) return send(res, 401, { error: 'login required' });
    // keep an unlocked, locked-device session unlocked while it's being used
    if (PASSWORD && tokenInfo(cookies(req).bp_session)?.lock) res.setHeader('Set-Cookie', unlockCookie(req));
    if (p === '/api/passkeys' && req.method === 'GET') { const si = tokenInfo(cookies(req).bp_session); return send(res, 200, { passkeys: passkeys.list(), lock: !!(si && si.lock), lockMinutes: LOCK_MINUTES }); }
    if (p === '/api/passkey/register/options' && req.method === 'POST') { try { return send(res, 200, await passkeys.registerOptions(req)); } catch (e) { return send(res, 400, { error: e.message }); } }
    if (p === '/api/passkey/register/verify' && req.method === 'POST') { const b = await readBody(req, 3e4).catch(() => ({})); try { return send(res, 200, await passkeys.registerVerify(req, b)); } catch (e) { return send(res, 400, { error: e.message }); } }
    if (p.startsWith('/api/passkey/') && req.method === 'DELETE') { await passkeys.remove(decodeURIComponent(p.slice('/api/passkey/'.length))); return send(res, 200, { ok: true }); }
    if (p === '/api/lock' && req.method === 'POST') { const b = await readBody(req, 1e3).catch(() => ({})); const on = !!b.on; return send(res, 200, { ok: true, lock: on }, { 'Set-Cookie': on ? [sessionCookie(req, true), unlockCookie(req)] : [sessionCookie(req, false), 'bp_unlock=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'] }); }
    if (p === '/api/push/key') return send(res, 200, { publicKey: notifier.publicKey });
    if (p === '/api/push/status') return send(res, 200, notifier.status());
    if (p === '/api/push/subscribe' && req.method === 'POST') {
      const b = await readBody(req, 8e3).catch(() => null);
      try { await notifier.subscribe(b && b.subscription, req.headers['user-agent']); return send(res, 200, { ok: true }); } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (p === '/api/push/unsubscribe' && req.method === 'POST') { const b = await readBody(req, 8e3).catch(() => ({})); await notifier.unsubscribe(b.endpoint); return send(res, 200, { ok: true }); }
    if (p === '/api/push/test' && req.method === 'POST') return send(res, 200, { sent: await notifier.test() });
    if (p === '/api/t212' && req.method === 'GET') return send(res, 200, t212.status());
    if (p === '/api/t212' && req.method === 'PUT') { const b = await readBody(req, 1e4).catch(() => ({})); try { return send(res, 200, await t212.configure(b)); } catch (e) { return send(res, 400, { error: e.message }); } }
    if (p === '/api/t212' && req.method === 'DELETE') { await t212.remove(url.searchParams.get('id')); return send(res, 200, { ok: true }); }
    if (p === '/api/t212/sync' && req.method === 'POST') { try { return send(res, 200, await t212.sync({ id: url.searchParams.get('id') || undefined })); } catch (e) { return send(res, 400, { error: e.message }); } }
    if (p === '/api/solar-ha' && req.method === 'GET') return send(res, 200, solarHA.status());
    if (p === '/api/solar-ha' && req.method === 'PUT') { const b = await readBody(req, 1e4).catch(() => ({})); try { return send(res, 200, await solarHA.configure(b)); } catch (e) { return send(res, 400, { error: e.message }); } }
    if (p === '/api/solar-ha' && req.method === 'DELETE') { await solarHA.remove(); return send(res, 200, { ok: true }); }
    if (p === '/api/solar-ha/poll' && req.method === 'POST') { try { return send(res, 200, { last: await solarHA.poll() }); } catch (e) { return send(res, 400, { error: e.message }); } }
    if (p === '/api/push/run' && req.method === 'POST') return send(res, 200, await notifier.run({ force: true }));

    if (p === '/api/data' && req.method === 'GET') {
      return send(res, 200, await fsp.readFile(DATA_FILE, 'utf8'), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    }
    if (p === '/api/data' && req.method === 'PUT') {
      const body = await readBody(req).catch(() => null);
      if (!body || typeof body.data !== 'object' || typeof body.rev !== 'number') return send(res, 400, { error: 'bad body' });
      const result = await (writing = writing.catch(() => {}).then(async () => {
        const raw = await fsp.readFile(DATA_FILE, 'utf8');
        const cur = JSON.parse(raw);
        if (!body.force && body.rev !== cur.rev) return { code: 409, body: cur };
        const next = { rev: cur.rev + 1, data: body.data, savedAt: new Date().toISOString() };
        await writeStore(next, raw);
        return { code: 200, body: { rev: next.rev, savedAt: next.savedAt } };
      }).catch(e => ({ code: 500, body: { error: String(e) } })));
      return send(res, result.code, result.body);
    }
    const slip = p.match(/^\/api\/payslips\/([a-z0-9]{6,24})(?:\.pdf)?$/);
    if (slip) {
      const file = path.join(SLIP_DIR, slip[1] + '.pdf');
      if (req.method === 'PUT') {
        const buf = await readBuf(req, 10e6).catch(() => null);
        if (!buf || buf.subarray(0, 5).toString() !== '%PDF-') return send(res, 400, { error: 'expected a PDF up to 10MB' });
        await fsp.writeFile(file, buf);
        return send(res, 200, { ok: true, bytes: buf.length });
      }
      if (req.method === 'DELETE') { await fsp.unlink(file).catch(() => {}); return send(res, 200, { ok: true }); }
      if (req.method === 'GET') {
        const buf = await fsp.readFile(file).catch(() => null);
        if (!buf) return send(res, 404, 'no file');
        res.writeHead(200, { ...SEC_HEADERS, 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="payslip-${slip[1]}.pdf"`, 'Cache-Control': 'private, no-store', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'self'" });
        return res.end(buf);
      }
    }
    if (p === '/api/holidays' && req.method === 'GET') return send(res, 200, { dates: holidays.dates, fetchedAt: holidays.fetchedAt }, { 'Cache-Control': 'no-store' });
    if (p === '/api/base-rate' && req.method === 'GET') {
      const { series, current, fetchedAt, live, error } = baseInfo(null);
      return send(res, 200, { series, current, fetchedAt, live, error }, { 'Cache-Control': 'no-store' });
    }
    if (p === '/api/backups' && req.method === 'GET') {
      const files = (await fsp.readdir(BACKUP_DIR)).filter(f => f.endsWith('.json')).sort().reverse();
      return send(res, 200, files);
    }
    if (p === '/api/logo') {
      const src = (url.searchParams.get('src') || '').trim();
      if (!src || src.length > 300 || !(/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(src) || /^https:\/\/[^\s]+$/i.test(src))) return send(res, 400, 'bad src');
      const img = await getLogo(src);
      if (!img) return send(res, 404, 'no logo', { 'Cache-Control': 'max-age=3600' });
      res.writeHead(200, { ...SEC_HEADERS, 'Content-Type': img.type, 'Cache-Control': 'private, max-age=604800' });
      return res.end(img.buf);
    }
    return send(res, 404, { error: 'not found' });
  }

  // self-hosted fonts (from the @fontsource packages)
  const fm = p.match(/^\/fonts\/(fraunces|figtree|caveat)\/([\w.\-\/]+\.(css|woff2))$/);
  if (fm) {
    const pkg = { fraunces: '@fontsource-variable/fraunces', figtree: '@fontsource-variable/figtree', caveat: '@fontsource/caveat' }[fm[1]];
    const base = path.join(__dirname, 'node_modules', pkg), file = path.normalize(path.join(base, fm[2]));
    if (!file.startsWith(base + path.sep)) return send(res, 403, 'forbidden');
    const buf = await fsp.readFile(file).catch(() => null);
    if (!buf) return send(res, 404, 'not found');
    res.writeHead(200, { ...SEC_HEADERS, 'Content-Type': fm[3] === 'css' ? 'text/css; charset=utf-8' : 'font/woff2', 'Cache-Control': 'public, max-age=2592000' });
    return res.end(buf);
  }

  // shared logic + pdf.js for reading payslips in the browser
  const extra = { '/core.js': path.join(__dirname, 'lib', 'core.js'), '/vendor/pdf.min.mjs': path.join(PDFJS, 'pdf.min.mjs'), '/vendor/pdf.worker.min.mjs': path.join(PDFJS, 'pdf.worker.min.mjs'), '/vendor/webauthn.js': path.join(__dirname, 'node_modules', '@simplewebauthn', 'browser', 'dist', 'bundle', 'index.umd.min.js') }[p];
  if (extra) {
    const buf = await fsp.readFile(extra).catch(() => null);
    if (!buf) return send(res, 404, 'not found');
    res.writeHead(200, { ...SEC_HEADERS, 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': p.startsWith('/vendor/') ? 'public, max-age=604800' : 'no-cache' });
    return res.end(buf);
  }

  // static files
  let rel = decodeURIComponent(p);
  if (rel === '/' || !path.extname(rel)) rel = '/index.html';
  const file = path.normalize(path.join(PUB, rel));
  if (!file.startsWith(PUB + path.sep)) return send(res, 403, 'forbidden');
  try {
    const buf = await fsp.readFile(file);
    res.writeHead(200, { ...SEC_HEADERS, 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  } catch { send(res, 404, 'not found'); }
}

const LOG_ALL = process.env.LOG_REQUESTS === 'all';
http.createServer((req, res) => {
  const t0 = Date.now(), p = (req.url || '').split('?')[0];
  if (LOG_ALL || p === '/mcp' || p.startsWith('/oauth/') || p.startsWith('/.well-known/')) {
    res.on('finish', () => {
      const who = (req.headers['user-agent'] || '-').slice(0, 40), ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
      console.log(`${new Date().toISOString()} ${req.method} ${p} ${res.statusCode} ${Date.now() - t0}ms ${req.rpcInfo || ''} ip=${ip} ua="${who}"${res.logNote ? ' — ' + res.logNote : ''}`);
    });
  }
  handle(req, res).catch(e => { console.error(e); res.logNote = String(e.message || e); if (!res.headersSent) send(res, 500, { error: 'server error' }); });
})
  .listen(PORT, () => console.log(`Budget Planner on :${PORT}${PASSWORD ? '' : '  (WARNING: no APP_PASSWORD set — open to anyone)'}`));
