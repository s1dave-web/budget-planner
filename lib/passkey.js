'use strict';
// Passkeys (fingerprint / face / device PIN) via WebAuthn: sign in without the password, and unlock the app when the
// "lock with fingerprint" setting is on for a device. Credentials live in /data/passkeys.json.
const fs = require('fs'), fsp = fs.promises, path = require('path'), crypto = require('crypto');
const SW = require('@simplewebauthn/server');

function createPasskeys({ dataDir, owner = () => 'main' }) {
  const file = path.join(dataDir, 'passkeys.json');
  let creds = []; try { creds = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const save = () => fsp.writeFile(file, JSON.stringify(creds, null, 1), { mode: 0o600 });
  const challenges = new Map(); // id -> { challenge, exp }
  const keep = (challenge) => { const id = crypto.randomBytes(12).toString('base64url'); challenges.set(id, { challenge, exp: Date.now() + 5 * 60e3 }); for (const [k, v] of challenges) if (v.exp < Date.now()) challenges.delete(k); return id; };
  const take = (id) => { const c = challenges.get(id); challenges.delete(id); if (!c || c.exp < Date.now()) throw new Error('That took too long — try again'); return c.challenge; };
  // The relying party is the site's own host name (budget.example.com); the origin is what the browser shows.
  const rp = (req) => {
    if (process.env.PUBLIC_URL) { const u = new URL(process.env.PUBLIC_URL); return { rpID: u.hostname, origin: u.origin }; }
    const host = (req.headers['x-forwarded-host'] || req.headers.host || 'localhost').split(',')[0].trim();
    const proto = (req.headers['x-forwarded-proto'] || '').includes('https') ? 'https' : 'http';
    return { rpID: host.replace(/:\d+$/, ''), origin: `${proto}://${host}` };
  };

  return {
    // each credential belongs to a profile (user); ones from before profiles existed belong to the owner
    list: (user) => creds.filter(c => user === undefined || (c.user || owner()) === user).map(c => ({ id: c.id, name: c.name, created: c.created, lastUsed: c.lastUsed || null })),
    count: () => creds.length,
    async registerOptions(req, user = owner(), displayName = 'Budget planner') {
      const { rpID } = rp(req);
      const mine = creds.filter(c => (c.user || owner()) === user);
      const opts = await SW.generateRegistrationOptions({
        rpName: 'Budget planner', rpID, userName: `budget-${user}`, userDisplayName: `Budget planner — ${displayName}`, userID: new TextEncoder().encode(user === owner() ? 'budget-owner' : `budget-${user}`),
        attestationType: 'none', excludeCredentials: mine.map(c => ({ id: c.id, transports: c.transports })),
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'required', authenticatorAttachment: 'platform' },
      });
      return { options: opts, ticket: keep(opts.challenge) };
    },
    async registerVerify(req, { ticket, response, name, user = owner() }) {
      const { rpID, origin } = rp(req);
      const v = await SW.verifyRegistrationResponse({ response, expectedChallenge: take(ticket), expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true });
      if (!v.verified || !v.registrationInfo) throw new Error('Couldn’t verify that passkey');
      const c = v.registrationInfo.credential;
      creds.push({ id: c.id, publicKey: Buffer.from(c.publicKey).toString('base64url'), counter: c.counter, transports: c.transports || response.response?.transports || [], name: String(name || 'This device').slice(0, 60), user, created: new Date().toISOString() });
      await save();
      return { ok: true };
    },
    async loginOptions(req) {
      const { rpID } = rp(req);
      if (!creds.length) throw new Error('No fingerprint set up yet');
      const opts = await SW.generateAuthenticationOptions({ rpID, userVerification: 'required', allowCredentials: creds.map(c => ({ id: c.id, transports: c.transports })) });
      return { options: opts, ticket: keep(opts.challenge) };
    },
    async loginVerify(req, { ticket, response }) {
      const { rpID, origin } = rp(req);
      const c = creds.find(x => x.id === response?.id);
      if (!c) throw new Error('That passkey isn’t registered here');
      const v = await SW.verifyAuthenticationResponse({ response, expectedChallenge: take(ticket), expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
        credential: { id: c.id, publicKey: Buffer.from(c.publicKey, 'base64url'), counter: c.counter, transports: c.transports } });
      if (!v.verified) throw new Error('Fingerprint check failed');
      c.counter = v.authenticationInfo.newCounter; c.lastUsed = new Date().toISOString(); await save();
      return { ok: true, name: c.name, user: c.user || owner() };
    },
    async remove(id, user) { creds = creds.filter(c => !(c.id === id && (user === undefined || (c.user || owner()) === user))); await save(); },
    async removeUser(user) { creds = creds.filter(c => (c.user || owner()) !== user); await save(); },
  };
}
module.exports = { createPasskeys };
