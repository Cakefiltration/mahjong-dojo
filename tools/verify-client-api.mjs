#!/usr/bin/env node
// Task 2 verification: evaluates the hand-rolled client API module inside
// index.html (the exact code the page runs) in Node, and exercises every call
// against the live Supabase endpoint with the two test accounts.
//
// Usage:
//   SUPABASE_URL=... SUPABASE_SERVICE_KEY=... node tools/verify-client-api.mjs
// (The client's own URL/anon key come from index.html, not from the environment.)

import fs from 'node:fs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const cloudSrc = scripts.find(s => s.includes('root.DojoCloud = api'));
if (!cloudSrc) { console.error('FAIL could not find the DojoCloud script block in index.html'); process.exit(1); }
const mod = { exports: {} };
new Function('module', cloudSrc)(mod);
const Cloud = mod.exports;

const URL_BASE = process.env.SUPABASE_URL;
const SERVICE = process.env.SUPABASE_SERVICE_KEY;
if (!URL_BASE || !SERVICE) { console.error('Set SUPABASE_URL and SUPABASE_SERVICE_KEY.'); process.exit(2); }

const PASSWORD = 'DojoTest!2027';
const ACCOUNTS = {
  a: { email: 'dojo-test-a@example.com', name: 'Test Alpha' },
  b: { email: 'dojo-test-b@example.com', name: 'Test Beta' },
};

let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? ' — ' + detail : ''}`);
}

function memoryStorage() {
  const m = {};
  return {
    getItem: k => (Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null),
    setItem: (k, v) => { m[k] = String(v); },
    removeItem: k => { delete m[k]; },
    dump: () => m,
  };
}

async function admin(method, path, body) {
  const res = await fetch(URL_BASE + path, {
    method,
    headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

async function expectError(fn) {
  try { await fn(); return null; } catch (e) { return e; }
}

async function clearFriends(client) {
  const lists = await client.listFriends();
  for (const e of [...lists.friends, ...lists.incoming, ...lists.outgoing]) {
    await client.removeFriend(e.id);
  }
}

async function main() {
  check('index.html points at the live Supabase project', Cloud.DEFAULT_URL === URL_BASE, Cloud.DEFAULT_URL);

  // --- sign in + error path ---
  const storeA = memoryStorage();
  const storeB = memoryStorage();
  const anon = Cloud.createClient({ storage: memoryStorage() });

  const badLogin = await expectError(() => anon.signIn({ email: ACCOUNTS.a.email, password: 'wrong-password' }));
  check('signIn rejects a wrong password', badLogin instanceof Cloud.CloudError && badLogin.status === 400 && /invalid/i.test(badLogin.message), badLogin && `${badLogin.status} ${badLogin.code} ${badLogin.message}`);

  const noSession = await expectError(() => anon.pullStats());
  check('signed-out client refuses private calls', noSession && noSession.code === 'not_signed_in');

  const A = Cloud.createClient({ storage: storeA });
  const B = Cloud.createClient({ storage: storeB });
  const sessA = await A.signIn({ email: ACCOUNTS.a.email, password: PASSWORD });
  const sessB = await B.signIn({ email: ACCOUNTS.b.email, password: PASSWORD });
  check('signIn returns a session with tokens and user id', !!(sessA.access_token && sessA.refresh_token && sessA.user.id));
  check('signIn stores the session in localStorage (separate auth key)', (() => {
    const raw = JSON.parse(storeA.getItem(Cloud.SESSION_KEY));
    return raw && raw.access_token === sessA.access_token && !('mahjong-dojo-v1' in storeA.dump()) || storeA.getItem('mahjong-dojo-v1') === null;
  })());

  // --- session restore ---
  const A2 = Cloud.createClient({ storage: storeA });
  const restored = await A2.restoreSession();
  check('restoreSession revives the stored session', restored && restored.user.id === sessA.user.id && restored.user.email === ACCOUNTS.a.email);
  const fresh = Cloud.createClient({ storage: memoryStorage() });
  check('restoreSession with no stored session returns null', (await fresh.restoreSession()) === null);

  // Expired/garbled access token must fall back to the refresh token.
  const rawSaved = JSON.parse(storeA.getItem(Cloud.SESSION_KEY));
  const storeBadAccess = memoryStorage();
  storeBadAccess.setItem(Cloud.SESSION_KEY, JSON.stringify({ ...rawSaved, access_token: 'not.a.valid.jwt', expires_at: Date.now() + 3600000 }));
  const A3 = Cloud.createClient({ storage: storeBadAccess });
  const refreshed = await A3.restoreSession();
  check('restoreSession refreshes a rejected access token', refreshed && refreshed.user.id === sessA.user.id && refreshed.access_token !== rawSaved.access_token);
  const storeGarbage = memoryStorage();
  storeGarbage.setItem(Cloud.SESSION_KEY, JSON.stringify({ access_token: 'nope', refresh_token: 'nope', expires_at: Date.now() + 3600000, user: { id: 'x', email: '' } }));
  const A4 = Cloud.createClient({ storage: storeGarbage });
  check('restoreSession clears a dead session', (await A4.restoreSession()) === null && storeGarbage.getItem(Cloud.SESSION_KEY) === null);

  // --- profile get / update + caps ---
  const profA = await A.getMyProfile();
  const profB = await B.getMyProfile();
  check('getMyProfile returns the signed-in profile', !!profA && profA.id === sessA.user.id && /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/.test(profA.player_id));
  const updated = await A.updateProfile({ name: 'Alpha Node', bio: 'First line\nSecond line' });
  check('updateProfile saves name and bio', updated.name === 'Alpha Node' && updated.bio === 'First line\nSecond line');
  const reread = await A.getMyProfile();
  check('getMyProfile sees the update', reread.name === 'Alpha Node' && reread.bio === 'First line\nSecond line');
  const eName = await expectError(() => A.updateProfile({ name: '' }));
  const eNameLong = await expectError(() => A.updateProfile({ name: 'x'.repeat(25) }));
  const eBioLong = await expectError(() => A.updateProfile({ bio: 'x'.repeat(161) }));
  const eBioLines = await expectError(() => A.updateProfile({ bio: 'a\nb\nc\nd' }));
  check('updateProfile validates name/bio caps before sending', [eName, eNameLong, eBioLong, eBioLines].every(e => e && e.status === 400) && eNameLong.code === 'invalid_name' && eBioLines.code === 'invalid_bio');

  // --- lookup by player ID (public, no session) ---
  const found = await anon.lookupPlayerId(' ' + profA.player_id.toLowerCase().slice(0, 4) + '-' + profA.player_id.toLowerCase().slice(4) + ' ');
  check('lookupPlayerId finds a player without signing in (case/spacing tolerant)', !!found && found.profile.id === profA.id && found.stats && typeof found.stats.handsPlayed === 'number');
  check('lookupPlayerId returns null for unknown/short IDs', (await anon.lookupPlayerId('ZZZZZZZZ')) === null && (await anon.lookupPlayerId('ABC')) === null);

  // --- stats push / pull ---
  const zeros = Object.fromEntries(Cloud.STAT_KEYS.map(k => [k, 0]));
  await B.pushStats(zeros);
  const pushed = await A.pushStats({ ...zeros, handsPlayed: 12, handsWon: 4, bestFan: 7, quizCorrect: 3 });
  check('pushStats writes all ten keys', pushed.handsPlayed === 12 && pushed.handsWon === 4 && pushed.bestFan === 7 && pushed.quizCorrect === 3 && Object.keys(pushed).length === 10);
  const pulled = await A.pullStats();
  check('pullStats reads them back', Cloud.STAT_KEYS.every(k => pulled[k] === pushed[k]));
  const publicView = await anon.lookupPlayerId(profA.player_id);
  check('public lookup reflects the pushed stats', publicView.stats.handsPlayed === 12 && publicView.stats.bestFan === 7);
  check('B pullStats is independent of A', (await B.pullStats()).handsPlayed === 0);

  // --- friends: request / list / accept / decline / re-send / remove ---
  await clearFriends(A);
  await clearFriends(B);
  const req = await A.sendFriendRequest(profB.player_id);
  check('sendFriendRequest creates a pending request', req && req.status === 'pending' && req.requester === sessA.user.id);
  const outA = await A.listFriends();
  const incB = await B.listFriends();
  check('requester sees it in outgoing', outA.outgoing.length === 1 && outA.outgoing[0].player.id === profB.id && outA.outgoing[0].stats);
  check('recipient sees it in incoming', incB.incoming.length === 1 && incB.incoming[0].player.id === profA.id && incB.friends.length === 0);
  const dupErr = await expectError(() => A.sendFriendRequest(profB.player_id));
  const incErr = await expectError(() => B.sendFriendRequest(profA.player_id));
  check('duplicate / opposite pending requests are rejected politely', dupErr && dupErr.code === 'already_sent' && incErr && incErr.code === 'incoming_pending');
  const selfErr = await expectError(() => A.sendFriendRequest(profA.player_id));
  const missingErr = await expectError(() => A.sendFriendRequest('ZZZZZZZZ'));
  check('self-request and unknown IDs are rejected', selfErr && selfErr.code === 'self_request' && missingErr && missingErr.code === 'player_not_found');

  const accepted = await B.acceptFriendRequest(req.id);
  check('acceptFriendRequest accepts', accepted.status === 'accepted');
  const friendsA = await A.listFriends();
  const friendsB = await B.listFriends();
  check('both sides see the accepted friend with profile + stats', friendsA.friends.length === 1 && friendsA.friends[0].player.id === profB.id && friendsB.friends.length === 1 && friendsB.friends[0].player.id === profA.id && friendsB.friends[0].stats.handsPlayed === 12);
  const alreadyErr = await expectError(() => A.sendFriendRequest(profB.player_id));
  check('requesting an existing friend is rejected', alreadyErr && alreadyErr.code === 'already_friends');
  await B.removeFriend(req.id);
  check('removeFriend unfriends for both sides', (await A.listFriends()).friends.length === 0 && (await B.listFriends()).friends.length === 0);

  const req2 = await A.sendFriendRequest(profB.player_id);
  const declined = await B.declineFriendRequest(req2.id);
  check('declineFriendRequest declines', declined.status === 'declined');
  const afterDecline = await A.listFriends();
  check('declined rows stay out of every list', afterDecline.friends.length === 0 && afterDecline.incoming.length === 0 && afterDecline.outgoing.length === 0);
  const resent = await A.sendFriendRequest(profB.player_id);
  check('requester can re-send a declined request', resent.id === req2.id && resent.status === 'pending');
  await B.acceptFriendRequest(req2.id);
  await B.removeFriend(req2.id);
  check('removeFriend after re-accept works', (await A.listFriends()).friends.length === 0);

  // I declined them earlier; then I change my mind and add them.
  const fromB = await B.sendFriendRequest(profA.player_id);
  await A.declineFriendRequest(fromB.id);
  const fromA = await A.sendFriendRequest(profB.player_id);
  check('declining a request does not block sending your own later', fromA && fromA.status === 'pending' && fromA.requester === sessA.user.id && fromA.id !== fromB.id);
  await B.acceptFriendRequest(fromA.id);
  await clearFriends(A);
  await clearFriends(B);

  // --- signUp / signIn / signOut ---
  const signupEmail = `dojo-signup-${Date.now()}@gmail.com`;
  const storeC = memoryStorage();
  const C = Cloud.createClient({ storage: storeC });
  const signup = await C.signUp({ email: signupEmail, password: 'SignupPass!2027', name: 'Signup Tester' });
  check('signUp signs the new account in immediately', signup.needsConfirmation === false && !!signup.session && !!signup.session.user.id);
  const profC = await C.getMyProfile();
  check('signUp trigger made the profile with the chosen name', profC && profC.name === 'Signup Tester' && /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/.test(profC.player_id));
  await C.signOut();
  check('signOut clears the stored session', C.getSession() === null && storeC.getItem(Cloud.SESSION_KEY) === null);
  const signedOutErr = await expectError(() => C.pullStats());
  check('signed-out client cannot pull stats', signedOutErr && signedOutErr.code === 'not_signed_in');
  const signInAgain = await C.signIn({ email: signupEmail, password: 'SignupPass!2027' });
  check('new account can sign in again', signInAgain.user.id === signup.user.id);
  const dupSignup = await expectError(() => Cloud.createClient({ storage: memoryStorage() }).signUp({ email: signupEmail, password: 'SignupPass!2027', name: 'Dup' }));
  check('signUp rejects an email that is already registered', dupSignup && [400, 422].includes(dupSignup.status), dupSignup && `${dupSignup.status} ${dupSignup.code} ${dupSignup.message}`);
  const C2 = Cloud.createClient({ storage: memoryStorage() });
  const shortPw = await expectError(() => C2.signUp({ email: 'x@y.com', password: '123' }));
  const badEmail = await expectError(() => C2.signUp({ email: 'nope', password: 'longenough' }));
  check('signUp validates email and password length', shortPw && shortPw.code === 'weak_password' && badEmail && badEmail.code === 'invalid_email');

  // Cleanup the throwaway signup account and restore A/B to a tidy state.
  if (SERVICE) await admin('DELETE', `/auth/v1/admin/users/${signup.user.id}`);
  const gone = await anon.lookupPlayerId(profC.player_id);
  check('deleting the signup account removes its profile', gone === null);

  await A.updateProfile({ name: ACCOUNTS.a.name, bio: '' });
  await B.updateProfile({ name: ACCOUNTS.b.name, bio: '' });
  await A.pushStats(zeros);
  await B.pushStats(zeros);
  await A.signOut();
  await B.signOut();

  console.log(`\n${failures === 0 ? 'All checks passed.' : failures + ' check(s) failed.'}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(err => { console.error(err); process.exit(1); });
