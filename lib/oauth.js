'use strict';
// Minimal OAuth 2.1 authorization server (dynamic client registration + PKCE) so Claude
// can connect as a custom connector. Signing in = typing the planner password.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const b64u = (b) => Buffer.from(b).toString('base64url');
const sha256u = (s) => crypto.createHash('sha256').update(s).digest('base64url');

function createOAuth({ dataDir, secret, checkPassword, redirectHosts }) {
  const file = path.join(dataDir, 'oauth-clients.json');
  let clients = {};
  try { clients = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const saveClients = () => fs.writeFileSync(file, JSON.stringify(clients, null, 1));
  const codes = new Map();

  const sign = (payload) => { const body = b64u(JSON.stringify(payload)); return body + '.' + crypto.createHmac('sha256', secret).update(body).digest('base64url'); };
  function verify(token, typ) {
    if (!token || !token.includes('.')) return null;
    const [body, sig] = token.split('.');
    const want = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
    try {
      const p = JSON.parse(Buffer.from(body, 'base64url').toString());
      if (p.typ !== typ || p.exp < Date.now() || !clients[p.cid]) return null; // removing a client revokes it
      return p;
    } catch { return null; }
  }
  function redirectAllowed(u) {
    try {
      const url = new URL(u);
      const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
      if (!local && url.protocol !== 'https:') return false;
      return local || redirectHosts.some(h => url.hostname === h || url.hostname.endsWith('.' + h));
    } catch { return false; }
  }
  function issueTokens(cid, scope) {
    return {
      access_token: sign({ typ: 'at', cid, exp: Date.now() + 3600e3, n: b64u(crypto.randomBytes(6)) }),
      token_type: 'Bearer', expires_in: 3600,
      refresh_token: sign({ typ: 'rt', cid, exp: Date.now() + 90 * 864e5, n: b64u(crypto.randomBytes(6)) }),
      ...(scope ? { scope } : {}),
    };
  }

  const metadata = (base) => ({
    issuer: base,
    authorization_endpoint: base + '/oauth/authorize',
    token_endpoint: base + '/oauth/token',
    registration_endpoint: base + '/oauth/register',
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
  });
  const resourceMetadata = (base) => ({ resource: base + '/mcp', authorization_servers: [base], bearer_methods_supported: ['header'], resource_name: 'Budget Planner' });

  function register(body) {
    const uris = body?.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || !uris.every(u => typeof u === 'string' && redirectAllowed(u)))
      return { status: 400, body: { error: 'invalid_redirect_uri', error_description: 'redirect_uris must be on an allowed host (set OAUTH_REDIRECT_HOSTS to add more)' } };
    const id = 'c_' + b64u(crypto.randomBytes(12));
    clients[id] = { name: String(body.client_name || 'MCP client').slice(0, 80), redirect_uris: uris, created: new Date().toISOString() };
    saveClients();
    return { status: 201, body: { client_id: id, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: clients[id].name, redirect_uris: uris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' } };
  }

  function checkAuthorizeParams(q) {
    const c = clients[q.client_id];
    if (!c) return 'Unknown client. Remove and re-add the connector.';
    if (!c.redirect_uris.includes(q.redirect_uri)) return 'redirect_uri not registered for this client';
    if (q.response_type !== 'code') return 'response_type must be code';
    if (!q.code_challenge || q.code_challenge_method !== 'S256') return 'PKCE (S256) is required';
    return null;
  }
  function authorizePage(q, error = '') {
    const e = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const hidden = ['client_id', 'redirect_uri', 'response_type', 'state', 'code_challenge', 'code_challenge_method', 'scope', 'resource'].map(k => `<input type="hidden" name="${k}" value="${e(q[k])}">`).join('');
    const who = clients[q.client_id]?.name || 'An app';
    return `<!DOCTYPE html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect to Budget Planner</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0c1016;color:#e8eef6;font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:20px;box-sizing:border-box}
form{background:#151b24;border:1px solid #243041;border-radius:20px;padding:30px;width:min(380px,100%);text-align:center}img{width:56px;height:56px;border-radius:16px}
h1{font-size:20px;margin:10px 0 4px}p{color:#8a97a8;margin:0 0 18px}input[type=password]{width:100%;box-sizing:border-box;padding:12px;border-radius:12px;border:1px solid #243041;background:#11161e;color:inherit;font-size:16px;margin-bottom:12px}
button{width:100%;padding:12px;border:0;border-radius:12px;background:#46d9a0;color:#062a1c;font-weight:700;font-size:15px;cursor:pointer}.err{color:#ff8170;margin:0 0 12px}</style></head>
<body><form method="post" action="/oauth/authorize"><img src="/icon.svg" alt=""><h1>Connect ${e(who)}</h1><p>It will be able to read and edit your budget. Enter your planner password to allow it.</p>
${error ? `<p class="err">${e(error)}</p>` : ''}${hidden}<input type="password" name="password" placeholder="Password" autofocus autocomplete="current-password"><button>Allow access</button></form></body></html>`;
  }
  // returns { redirect } or { page, status }
  function authorize(q, password) {
    const bad = checkAuthorizeParams(q);
    if (bad) return { status: 400, page: authorizePage(q, bad) };
    if (password === undefined) return { status: 200, page: authorizePage(q) };
    if (!checkPassword(password)) return { status: 401, page: authorizePage(q, 'Wrong password'), failed: true };
    const code = b64u(crypto.randomBytes(24));
    codes.set(code, { cid: q.client_id, redirect_uri: q.redirect_uri, challenge: q.code_challenge, scope: q.scope || '', exp: Date.now() + 5 * 60e3 });
    const u = new URL(q.redirect_uri);
    u.searchParams.set('code', code);
    if (q.state) u.searchParams.set('state', q.state);
    return { redirect: u.toString() };
  }

  function token(form, basicAuth) {
    const fail = (error, d) => ({ status: 400, body: { error, error_description: d } });
    let cid = form.client_id;
    if (!cid && basicAuth) cid = decodeURIComponent(Buffer.from(basicAuth, 'base64').toString().split(':')[0]);
    if (form.grant_type === 'authorization_code') {
      const c = codes.get(form.code); codes.delete(form.code);
      if (!c || c.exp < Date.now()) return fail('invalid_grant', 'code expired or unknown');
      if (cid && cid !== c.cid) return fail('invalid_grant', 'client mismatch');
      if (form.redirect_uri && form.redirect_uri !== c.redirect_uri) return fail('invalid_grant', 'redirect_uri mismatch');
      if (!form.code_verifier || sha256u(form.code_verifier) !== c.challenge) return fail('invalid_grant', 'PKCE check failed');
      return { status: 200, body: issueTokens(c.cid, c.scope) };
    }
    if (form.grant_type === 'refresh_token') {
      const p = verify(form.refresh_token, 'rt');
      if (!p || (cid && cid !== p.cid)) return fail('invalid_grant', 'bad refresh token');
      return { status: 200, body: issueTokens(p.cid, form.scope || p.scope) };
    }
    return fail('unsupported_grant_type', 'use authorization_code or refresh_token');
  }

  for (const [k, v] of codes) if (v.exp < Date.now()) codes.delete(k);
  return { metadata, resourceMetadata, register, authorize, token, verifyAccess: (t) => verify(t, 'at'), clients: () => clients };
}

module.exports = { createOAuth };
