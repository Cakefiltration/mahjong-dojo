#!/usr/bin/env node
// Task 1 verification: exercises the Supabase schema and RLS policies as anon
// and as two (plus one temporary) authenticated test accounts over live HTTP.
//
// Usage:
//   SUPABASE_URL=... SUPABASE_ANON_KEY=... SUPABASE_SERVICE_KEY=... \
//     node tools/verify-backend.mjs
//
// Prints one PASS/FAIL line per check and exits non-zero on any failure.

const URL_BASE = process.env.SUPABASE_URL;
const ANON = process.env.SUPABASE_ANON_KEY;
const SERVICE = process.env.SUPABASE_SERVICE_KEY;

if (!URL_BASE || !ANON || !SERVICE) {
  console.error('Set SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_KEY.');
  process.exit(2);
}

const PASSWORD = 'DojoTest!2027';
const ACCOUNTS = {
  a: { email: 'dojo-test-a@example.com', name: 'Test Alpha' },
  b: { email: 'dojo-test-b@example.com', name: 'Test Beta' },
  c: { email: 'dojo-test-c@example.com', name: 'Test Charlie' },
};
const STAT_KEYS = [
  'handsPlayed', 'handsWon', 'selfDraws', 'bestFan',
  'drillTotal', 'drillBest', 'quizTotal', 'quizCorrect',
  'strategyTotal', 'strategyBest',
];
const PLAYER_ID_RE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/;

let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? ' — ' + detail : ''}`);
}

async function call(method, path, { token = ANON, body, prefer, apikey = ANON, absolute } = {}) {
  const url = absolute ? path : `${URL_BASE}${path}`;
  const headers = { apikey, Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;
  const res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

const rest = (path) => `/rest/v1${path}`;

async function ensureUser(account) {
  const created = await call('POST', '/auth/v1/admin/users', {
    token: SERVICE,
    apikey: SERVICE,
    body: { email: account.email, password: PASSWORD, email_confirm: true, user_metadata: { name: account.name } },
  });
  let user = created.data && created.data.id ? created.data : null;
  if (!user) {
    // Already exists: find it and reset password/name so reruns are deterministic.
    const list = await call('GET', '/auth/v1/admin/users?page=1&per_page=1000', { token: SERVICE, apikey: SERVICE });
    const users = (list.data && list.data.users) || [];
    user = users.find((u) => u.email === account.email);
    if (!user) throw new Error(`could not create or find ${account.email}: ${JSON.stringify(created.data)}`);
    await call('PUT', `/auth/v1/admin/users/${user.id}`, {
      token: SERVICE,
      apikey: SERVICE,
      body: { password: PASSWORD, user_metadata: { name: account.name } },
    });
  }
  const tokenRes = await call('POST', '/auth/v1/token?grant_type=password', {
    body: { email: account.email, password: PASSWORD },
  });
  if (!tokenRes.data || !tokenRes.data.access_token) {
    throw new Error(`sign-in failed for ${account.email}: ${JSON.stringify(tokenRes.data)}`);
  }
  return { id: user.id, email: account.email, jwt: tokenRes.data.access_token };
}

async function main() {
  // --- accounts + signup trigger ---
  const A = await ensureUser(ACCOUNTS.a);
  const B = await ensureUser(ACCOUNTS.b);
  const C = await ensureUser(ACCOUNTS.c);

  const getA = await call('GET', rest(`/profiles?id=eq.${A.id}&select=*`));
  const getB = await call('GET', rest(`/profiles?id=eq.${B.id}&select=*`));
  const getC = await call('GET', rest(`/profiles?id=eq.${C.id}&select=*`));
  const pA = getA.data && getA.data[0];
  const pB = getB.data && getB.data[0];
  const pC = getC.data && getC.data[0];
  check('signup trigger creates a profile row', !!pA && !!pB && !!pC);
  check('player_id is 8 chars from the safe alphabet', !!pA && PLAYER_ID_RE.test(pA.player_id), pA && pA.player_id);
  check('player_id is unique across accounts', pA && pB && pA.player_id !== pB.player_id);
  check('emblem_seed is derived and stable', !!pA && Number.isInteger(pA.emblem_seed) && pA.emblem_seed >= 0);
  check('profile has no email column', !!pA && !('email' in pA), pA && Object.keys(pA).join(','));

  const sA = await call('GET', rest(`/stats?profile_id=eq.${A.id}&select=*`));
  const statsRow = sA.data && sA.data[0];
  check('signup trigger creates a zeroed stats row', !!statsRow && STAT_KEYS.every((k) => statsRow[k] === 0));

  // --- anon: public read of profiles/stats, nothing else ---
  const anonProfiles = await call('GET', rest('/profiles?select=*'));
  check('anon can read profiles', anonProfiles.status === 200 && anonProfiles.data.length >= 2);
  const anonStats = await call('GET', rest(`/stats?profile_id=eq.${A.id}&select=*`));
  check('anon can read stats', anonStats.status === 200 && anonStats.data.length === 1);
  const anonFriends = await call('GET', rest('/friendships?select=*'));
  check('anon cannot read friendships', [401, 403].includes(anonFriends.status), `status ${anonFriends.status}`);
  const anonPatchProfile = await call('PATCH', rest(`/profiles?id=eq.${A.id}`), { body: { name: 'Anon' } });
  check('anon cannot update profiles', [401, 403].includes(anonPatchProfile.status), `status ${anonPatchProfile.status}`);
  const anonPatchStats = await call('PATCH', rest(`/stats?profile_id=eq.${A.id}`), { body: { handsPlayed: 99 } });
  check('anon cannot update stats', [401, 403].includes(anonPatchStats.status), `status ${anonPatchStats.status}`);

  // --- profile: write your own row only ---
  const updOwn = await call('PATCH', rest(`/profiles?id=eq.${A.id}`), {
    token: A.jwt, prefer: 'return=representation', body: { name: 'Test Alpha', bio: 'Line one\nLine two' },
  });
  check('player updates own name and bio', updOwn.status === 200 && updOwn.data[0].name === 'Test Alpha');
  const updPlayerId = await call('PATCH', rest(`/profiles?id=eq.${A.id}`), {
    token: A.jwt, body: { player_id: 'ZZZZZZZZ' },
  });
  check('player cannot change player_id', [401, 403].includes(updPlayerId.status), `status ${updPlayerId.status}`);
  const updSeed = await call('PATCH', rest(`/profiles?id=eq.${A.id}`), { token: A.jwt, body: { emblem_seed: 1 } });
  check('player cannot change emblem_seed', [401, 403].includes(updSeed.status), `status ${updSeed.status}`);
  const updOther = await call('PATCH', rest(`/profiles?id=eq.${B.id}`), {
    token: A.jwt, prefer: 'return=representation', body: { name: 'Hacked' },
  });
  const bAfter = await call('GET', rest(`/profiles?id=eq.${B.id}&select=name`));
  check('player cannot update another profile (RLS hides the row)', updOther.status < 300 && (updOther.data || []).length === 0 && bAfter.data[0].name !== 'Hacked');
  const tooLongName = await call('PATCH', rest(`/profiles?id=eq.${A.id}`), { token: A.jwt, body: { name: 'x'.repeat(25) } });
  check('name cap (24 chars) enforced', tooLongName.status === 400, `status ${tooLongName.status}`);
  const tooLongBio = await call('PATCH', rest(`/profiles?id=eq.${A.id}`), { token: A.jwt, body: { bio: 'x'.repeat(161) } });
  check('bio cap (160 chars) enforced', tooLongBio.status === 400, `status ${tooLongBio.status}`);
  const tooManyLines = await call('PATCH', rest(`/profiles?id=eq.${A.id}`), { token: A.jwt, body: { bio: 'a\nb\nc\nd' } });
  check('bio cap (3 lines) enforced', tooManyLines.status === 400, `status ${tooManyLines.status}`);

  // --- stats: write your own row only ---
  const resetOwn = await call('PATCH', rest(`/stats?profile_id=eq.${A.id}`), {
    token: A.jwt, body: Object.fromEntries(STAT_KEYS.map((k) => [k, 0])),
  });
  check('player resets own stats', resetOwn.status < 300);
  const bump = await call('PATCH', rest(`/stats?profile_id=eq.${A.id}`), {
    token: A.jwt, prefer: 'return=representation', body: { handsPlayed: 3, bestFan: 8 },
  });
  check('player updates own stats', bump.status === 200 && bump.data[0].handsPlayed === 3 && bump.data[0].bestFan === 8);
  const patchOtherStats = await call('PATCH', rest(`/stats?profile_id=eq.${B.id}`), {
    token: A.jwt, prefer: 'return=representation', body: { handsPlayed: 77 },
  });
  const statsB = await call('GET', rest(`/stats?profile_id=eq.${B.id}&select=handsPlayed`));
  check('player cannot update another player stats (RLS)', patchOtherStats.status < 300 && (patchOtherStats.data || []).length === 0 && statsB.data[0].handsPlayed === 0);
  const insertForOther = await call('POST', rest('/stats'), {
    token: A.jwt, body: { profile_id: B.id, handsPlayed: 5 },
  });
  check('player cannot insert stats for another profile (RLS)', insertForOther.status === 403, `status ${insertForOther.status}`);
  const negative = await call('PATCH', rest(`/stats?profile_id=eq.${A.id}`), { token: A.jwt, body: { handsPlayed: -1 } });
  check('negative stats rejected', negative.status === 400, `status ${negative.status}`);
  const moveStats = await call('PATCH', rest(`/stats?profile_id=eq.${A.id}`), { token: A.jwt, body: { profile_id: B.id } });
  check('stats profile_id cannot be changed', [401, 403].includes(moveStats.status), `status ${moveStats.status}`);

  // --- friendships: mutual request / accept ---
  // Clean any leftover rows between A and B so the script is rerunnable.
  await call('DELETE', rest(`/friendships?or=(user_a.eq.${A.id},user_b.eq.${A.id})`), { token: A.jwt });

  const [lo, hi] = [A.id, B.id].sort();
  const row = (requester, extra = {}) => ({ user_a: lo, user_b: hi, requester, status: 'pending', ...extra });

  const req = await call('POST', rest('/friendships'), {
    token: A.jwt, prefer: 'return=representation', body: row(A.id),
  });
  check('A sends a friend request to B', req.status === 201 && req.data[0].status === 'pending');
  const reqId = req.data && req.data[0] && req.data[0].id;
  const dup = await call('POST', rest('/friendships'), { token: A.jwt, body: row(A.id) });
  check('duplicate pair rejected (unique)', dup.status === 409, `status ${dup.status}`);
  const spoof = await call('POST', rest('/friendships'), { token: A.jwt, body: row(B.id) });
  check('cannot create a request on someone else\'s behalf (RLS)', spoof.status === 403, `status ${spoof.status}`);
  const acceptedInsert = await call('POST', rest('/friendships'), { token: A.jwt, body: row(A.id, { status: 'accepted' }) });
  check('a new friendship must start pending', [400, 403].includes(acceptedInsert.status), `status ${acceptedInsert.status}`);
  const unordered = await call('POST', rest('/friendships'), {
    token: A.jwt, body: { user_a: hi, user_b: lo, requester: A.id, status: 'pending' },
  });
  check('unordered / self pair rejected by schema', unordered.status === 400, `status ${unordered.status}`);

  const listA = await call('GET', rest('/friendships?select=*'), { token: A.jwt });
  const listB = await call('GET', rest('/friendships?select=*'), { token: B.jwt });
  const listC = await call('GET', rest('/friendships?select=*'), { token: C.jwt });
  check('requester and recipient both see the request', listA.data.length === 1 && listB.data.length === 1);
  check('a non-party sees no friendships (RLS)', listC.status === 200 && listC.data.length === 0);
  const anonListAfter = await call('GET', rest('/friendships?select=*'));
  check('anon still cannot read friendships', [401, 403].includes(anonListAfter.status));

  const selfAccept = await call('PATCH', rest(`/friendships?id=eq.${reqId}`), {
    token: A.jwt, body: { status: 'accepted' },
  });
  check('requester cannot accept their own request', selfAccept.status === 400, `status ${selfAccept.status}`);
  const notPartyUpdate = await call('PATCH', rest(`/friendships?id=eq.${reqId}`), {
    token: C.jwt, prefer: 'return=representation', body: { status: 'accepted' },
  });
  check('non-party cannot accept (RLS hides the row)', notPartyUpdate.status < 300 && (notPartyUpdate.data || []).length === 0);

  const accept = await call('PATCH', rest(`/friendships?id=eq.${reqId}`), {
    token: B.jwt, prefer: 'return=representation', body: { status: 'accepted' },
  });
  check('recipient accepts the request', accept.status === 200 && accept.data[0].status === 'accepted');
  const acceptedDecline = await call('PATCH', rest(`/friendships?id=eq.${reqId}`), {
    token: A.jwt, body: { status: 'declined' },
  });
  check('accepted friendship status cannot change', acceptedDecline.status === 400, `status ${acceptedDecline.status}`);
  const notPartyDelete = await call('DELETE', rest(`/friendships?id=eq.${reqId}`), { token: C.jwt });
  const stillThere = await call('GET', rest(`/friendships?id=eq.${reqId}&select=id`), { token: A.jwt });
  check('non-party cannot delete a friendship', stillThere.data.length === 1, `status ${notPartyDelete.status}`);
  const unfriend = await call('DELETE', rest(`/friendships?id=eq.${reqId}`), { token: B.jwt });
  const afterUnfriend = await call('GET', rest(`/friendships?id=eq.${reqId}&select=id`), { token: A.jwt });
  check('either friend can remove an accepted friendship', unfriend.status < 300 && afterUnfriend.data.length === 0);

  // Decline, then requester re-sends, then accept.
  const req2 = await call('POST', rest('/friendships'), { token: A.jwt, prefer: 'return=representation', body: row(A.id) });
  const req2Id = req2.data && req2.data[0] && req2.data[0].id;
  const decline = await call('PATCH', rest(`/friendships?id=eq.${req2Id}`), {
    token: B.jwt, prefer: 'return=representation', body: { status: 'declined' },
  });
  check('recipient declines the request', decline.status === 200 && decline.data[0].status === 'declined');
  const recipientResend = await call('PATCH', rest(`/friendships?id=eq.${req2Id}`), { token: B.jwt, body: { status: 'pending' } });
  check('recipient cannot reopen a declined request', recipientResend.status === 400, `status ${recipientResend.status}`);
  const resend = await call('PATCH', rest(`/friendships?id=eq.${req2Id}`), {
    token: A.jwt, prefer: 'return=representation', body: { status: 'pending' },
  });
  check('original requester can re-send a declined request', resend.status === 200 && resend.data[0].status === 'pending');
  const accept2 = await call('PATCH', rest(`/friendships?id=eq.${req2Id}`), { token: B.jwt, body: { status: 'accepted' } });
  check('recipient accepts the re-sent request', accept2.status < 300);
  await call('DELETE', rest(`/friendships?id=eq.${req2Id}`), { token: A.jwt });

  // --- cleanup the temporary third account; verify cascade ---
  const del = await call('DELETE', `/auth/v1/admin/users/${C.id}`, { token: SERVICE, apikey: SERVICE });
  const goneProfile = await call('GET', rest(`/profiles?id=eq.${C.id}&select=id`));
  const goneStats = await call('GET', rest(`/stats?profile_id=eq.${C.id}&select=profile_id`));
  check('deleting an account cascades to profile and stats', del.status < 300 && goneProfile.data.length === 0 && goneStats.data.length === 0);

  // Keep A and B tidy for the next task's checks.
  await call('PATCH', rest(`/profiles?id=eq.${A.id}`), { token: A.jwt, body: { bio: '' } });
  await call('PATCH', rest(`/stats?profile_id=eq.${A.id}`), {
    token: A.jwt, body: Object.fromEntries(STAT_KEYS.map((k) => [k, 0])),
  });

  console.log(`\n${failures === 0 ? 'All checks passed.' : failures + ' check(s) failed.'}`);
  console.log(`Test accounts: ${A.email}, ${B.email} (password: ${PASSWORD})`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
