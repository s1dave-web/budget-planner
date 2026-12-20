// Profiles: separate budgets per person, each sign-in sees only what it should.
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');

const PORT = 1290 + Math.floor(Math.random() * 300);
const B = `http://127.0.0.1:${PORT}`;
let srv, dir;

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-prof-'));
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, DATA_DIR: dir, PORT: String(PORT), APP_PASSWORD: 'owner-pass-1', MCP_TOKEN: 'mcp-tok' }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(B + '/healthz')).ok) return; } catch {} await new Promise(r => setTimeout(r, 100)); }
  throw new Error('server did not start');
});
test.after(() => { srv && srv.kill(); });

const cookieOf = (r) => (r.headers.getSetCookie?.() || []).map(c => c.split(';')[0]).join('; ');
async function login(pw) { const r = await fetch(B + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw }) }); return { ok: r.ok, cookie: cookieOf(r), body: await r.json() }; }
const call = (cookie, p, opts = {}) => fetch(B + p, { ...opts, headers: { 'Content-Type': 'application/json', cookie, ...(opts.headers || {}) } });
const sess = (c) => c.split('; ').find(x => x.startsWith('bp_session='));
async function mcp(name, args) {
  const r = await fetch(B + '/mcp', { method: 'POST', headers: { Authorization: 'Bearer mcp-tok', 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
  const j = await r.json(); const t = j.result.content[0].text;
  if (j.result.isError) throw new Error(t);
  return JSON.parse(t);
}

test('separate budgets with their own sign-ins', async () => {
  const dave = await login('owner-pass-1');
  assert.ok(dave.ok); assert.strictEqual(dave.body.user.owner, true);

  // add Angela and give her a password (not the owner's)
  let r = await call(dave.cookie, '/api/profiles', { method: 'POST', body: JSON.stringify({ name: 'Angela' }) });
  assert.strictEqual((await r.json()).id, 'angela');
  r = await call(dave.cookie, '/api/profiles/angela', { method: 'PUT', body: JSON.stringify({ password: 'owner-pass-1' }) });
  assert.strictEqual(r.status, 400);
  r = await call(dave.cookie, '/api/profiles/angela', { method: 'PUT', body: JSON.stringify({ password: 'angela-pass-1' }) });
  assert.strictEqual((await r.json()).login, true);

  // the owner can open Angela's budget; it starts empty
  r = await call(`${sess(dave.cookie)}; bp_profile=angela`, '/api/data');
  assert.strictEqual(r.headers.get('x-profile'), 'angela');
  assert.strictEqual((await r.json()).data.recurring.length, 0);

  // the connector writes to the profile named
  await mcp('set_recurring_bill', { profile: 'Angela', payee: 'Test Mortgage', amount: 500, frequency: 'monthly', day: '1', apply_to_future: true });
  assert.deepStrictEqual((await mcp('list_bills', { profile: 'angela' })).recurring.map(x => x.name), ['Test Mortgage']);
  assert.ok(!JSON.stringify(await mcp('list_bills', {})).includes('Test Mortgage'));
  await assert.rejects(mcp('list_bills', { profile: 'Nobody' }), /No profile/);

  // Angela signs in: only her budget, even if she asks for the owner's
  const ang = await login('angela-pass-1');
  assert.ok(ang.ok); assert.strictEqual(ang.body.user.id, 'angela');
  const P = await (await call(ang.cookie, '/api/profiles')).json();
  assert.deepStrictEqual(P.profiles.map(p => p.id), ['angela']);
  r = await call(`${sess(ang.cookie)}; bp_profile=main`, '/api/data');
  assert.strictEqual(r.headers.get('x-profile'), 'angela');
  assert.ok(JSON.stringify(await r.json()).includes('TESTMORT'));
  // and can't manage profiles, or reach Home Assistant (linked to the owner's budget)
  assert.strictEqual((await call(ang.cookie, '/api/profiles', { method: 'POST', body: JSON.stringify({ name: 'X' }) })).status, 403);
  assert.strictEqual((await call(ang.cookie, '/api/solar-ha', { method: 'PUT', body: '{}' })).status, 403);

  // a save meant for one profile can't land in another (tab switched profile meanwhile)
  const cur = await (await call(`${sess(dave.cookie)}; bp_profile=main`, '/api/data')).json();
  r = await call(`${sess(dave.cookie)}; bp_profile=main`, '/api/data', { method: 'PUT', body: JSON.stringify({ rev: cur.rev, data: cur.data, profile: 'angela' }) });
  assert.strictEqual(r.status, 409);

  // removing her sign-in ends her session
  await call(dave.cookie, '/api/profiles/angela', { method: 'PUT', body: JSON.stringify({ password: null }) });
  assert.strictEqual((await call(ang.cookie, '/api/data')).status, 401);
  assert.strictEqual((await login('angela-pass-1')).ok, false);
});
