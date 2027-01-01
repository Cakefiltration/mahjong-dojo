#!/usr/bin/env node
// Task 6 verification: the friends UI. Drives the real index.html in headless
// Chrome over CDP with the two test accounts: look up a player ID, view their
// public profile, send a request, accept/decline it from the other account, and
// confirm the friends list shows top stats.
//
// Usage:
//   SUPABASE_URL=... SUPABASE_SERVICE_KEY=... node tools/verify-friends.mjs
//   (falls back to ~/.config/mahjong-dojo/keys.env when env vars are absent)

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = normalize(join(__dirname, '..'));
const KEYS_FILE = join(process.env.HOME || '~', '.config', 'mahjong-dojo', 'keys.env');

function loadKeys() {
  const env = { ...process.env };
  if ((!env.SUPABASE_URL || !env.SUPABASE_SERVICE_KEY) && fs.existsSync(KEYS_FILE)) {
    for (const line of fs.readFileSync(KEYS_FILE, 'utf8').split('\n')) {
      const m = line.match(/^([A-Z_]+)=(.*)$/);
      if (m) env[m[1]] = m[2].trim();
    }
  }
  return env;
}

const ENV = loadKeys();
const URL_BASE = ENV.SUPABASE_URL;
const SERVICE = ENV.SUPABASE_SERVICE_KEY;
const ANON = ENV.SUPABASE_ANON_KEY;

const ACCOUNTS = [
  { email: 'dojo-test-a@example.com', password: 'DojoTest!2027' },
  { email: 'dojo-test-b@example.com', password: 'DojoTest!2027' },
];

let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? ' — ' + detail : ''}`);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------------- Supabase helpers (Node side) ---------------- */

async function admin(method, path, body) {
  const res = await fetch(URL_BASE + path, {
    method,
    headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error(`admin ${method} ${path}: ${res.status} ${text}`);
  return data;
}

async function signIn(account) {
  const res = await fetch(`${URL_BASE}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: ANON, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: account.email, password: account.password }),
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) throw new Error('signIn failed: ' + JSON.stringify(data));
  return data;
}

function sessionJSON(data) {
  return JSON.stringify({
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: Date.now() + (Number(data.expires_in) || 3600) * 1000,
    user: { id: data.user.id, email: data.user.email },
  });
}

/* ---------------- Static server ---------------- */

function startServer() {
  return new Promise(resolve => {
    const server = http.createServer(async (req, res) => {
      try {
        let p = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
        if (p === '/') p = '/index.html';
        const file = normalize(join(REPO_ROOT, p));
        if (!file.startsWith(REPO_ROOT)) { res.writeHead(403); res.end(); return; }
        const data = await readFile(file);
        const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png' };
        res.writeHead(200, { 'Content-Type': types[extname(file)] || 'text/plain' });
        res.end(data);
      } catch (e) {
        res.writeHead(404); res.end('not found');
      }
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

/* ---------------- CDP client ---------------- */

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.pageErrors = [];
    this.opened = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', ev => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message));
        else p.resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        this.pageErrors.push(msg.params.exceptionDetails && msg.params.exceptionDetails.text || 'exception');
      }
    });
  }
  async call(method, params = {}) {
    await this.opened;
    const id = this.nextId++;
    const promise = new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
    this.ws.send(JSON.stringify({ id, method, params }));
    return promise;
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

async function evaluate(cdp, expression, awaitPromise = false) {
  const r = await cdp.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise });
  if (r.exceptionDetails) throw new Error('page exception: ' + JSON.stringify(r.exceptionDetails));
  return r.result && r.result.value;
}

async function waitFor(cdp, expression, timeoutMs = 15000, interval = 120) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await evaluate(cdp, expression)) return true;
    await sleep(interval);
  }
  return false;
}

/* ---------------- main ---------------- */

async function main() {
  if (!URL_BASE || !SERVICE) { console.error('Set SUPABASE_URL and SUPABASE_SERVICE_KEY (or keep ~/.config/mahjong-dojo/keys.env).'); process.exit(2); }

  // --- Node-side setup: sessions, ids, clean slate ---
  const sessA = await signIn(ACCOUNTS[0]);
  const sessB = await signIn(ACCOUNTS[1]);
  const idA = sessA.user.id;
  const idB = sessB.user.id;
  const profA = (await admin('GET', `/rest/v1/profiles?id=eq.${idA}&select=*`))[0];
  const profB = (await admin('GET', `/rest/v1/profiles?id=eq.${idB}&select=*`))[0];
  check('both test accounts have profiles with 8-char player IDs', /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/.test(profA.player_id) && /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/.test(profB.player_id), `${profA.player_id} / ${profB.player_id}`);

  // Start both accounts from a clean slate (A zeroed, B with known top stats).
  await admin('PATCH', `/rest/v1/stats?profile_id=eq.${idA}`, { handsPlayed: 0, handsWon: 0, selfDraws: 0, bestFan: 0, drillTotal: 0, drillBest: 0, quizTotal: 0, quizCorrect: 0, strategyTotal: 0, strategyBest: 0 });
  await admin('PATCH', `/rest/v1/stats?profile_id=eq.${idB}`, { handsPlayed: 42, handsWon: 17, bestFan: 6, drillTotal: 11, drillBest: 5 });
  // Clear any prior friendship between the two accounts.
  await admin('DELETE', `/rest/v1/friendships?or=(user_a.eq.${idA},user_a.eq.${idB},user_b.eq.${idA},user_b.eq.${idB})`);

  // --- Chrome + static server ---
  const server = await startServer();
  const PORT = server.address().port;
  const PAGE_URL = `http://127.0.0.1:${PORT}/index.html`;
  const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (!fs.existsSync(CHROME)) { console.error('Chrome not found at ' + CHROME); process.exit(2); }
  const DEBUG_PORT = 9400 + Math.floor(Math.random() * 400);
  const userData = join(tmpdir(), 'mj-friends-' + Date.now());
  const chrome = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${userData}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
    '--window-size=1280,900', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore'] });

  let target = null;
  for (let i = 0; i < 100 && !target; i++) {
    await sleep(150);
    try {
      const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
      target = list.find(t => t.type === 'page');
    } catch { /* still starting */ }
  }
  if (!target) { console.error('Could not connect to Chrome DevTools'); chrome.kill(); process.exit(2); }

  const cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.call('Runtime.enable');
  await cdp.call('Page.enable');
  await cdp.call('Page.navigate', { url: PAGE_URL });
  await waitFor(cdp, 'typeof window.__dojo === "object" && window.__dojo.game && window.__dojo.ui', 20000);

  const setSession = async sess => {
    await evaluate(cdp, `localStorage.setItem('mahjong-dojo-auth-v1', ${JSON.stringify(sessionJSON(sess))}); true`);
    await cdp.call('Page.reload', { ignoreCache: true });
    await waitFor(cdp, 'window.__dojo && window.__dojo.ui.authUser', 20000);
  };
  const openProfile = async () => {
    await evaluate(cdp, `document.querySelector('.tab[data-mode="profile"]').click(); true`);
    await waitFor(cdp, 'window.__dojo.ui.mode === "profile"', 10000);
  };

  // --- 1. Account A signs in, looks up B -> public profile with a send button ---
  await setSession(sessA);
  await openProfile();
  await waitFor(cdp, 'window.__dojo.ui.friendsData', 15000);
  // A plays a little so A's account holds non-zero stats that would leak if the
  // local cache were shared across accounts.
  await evaluate(cdp, 'window.__dojo.actions.bumpStat("handsPlayed", 100); true');
  await sleep(1400); // let the debounced push reach the server
  await evaluate(cdp, `document.getElementById('find-id').value = ${JSON.stringify(profB.player_id)}; document.querySelector('[data-find-form] button[type="submit"]').click(); true`);
  const foundB = await waitFor(cdp, 'window.__dojo.ui.friendLookupResult && window.__dojo.ui.friendLookupResult.profile', 15000);
  const hasSend = await evaluate(cdp, `!!document.querySelector('[data-action="send-request"]')`);
  const showsB = await evaluate(cdp, `document.body.innerHTML.includes(${JSON.stringify(profB.player_id)}) && document.body.innerHTML.includes(${JSON.stringify(profB.name)})`);
  check('A looks up B and sees the public profile with a send button', foundB && hasSend && showsB);

  // --- 2. A sends the request -> button flips to "Cancel request", Sent list shows B ---
  await evaluate(cdp, `document.querySelector('[data-action="send-request"]').click(); true`);
  const sent = await waitFor(cdp, `(window.__dojo.ui.friendsData || {}).outgoing && window.__dojo.ui.friendsData.outgoing.length === 1`, 15000);
  const hasCancel = await evaluate(cdp, `!!document.querySelector('[data-action="cancel-request"]')`);
  check('A sends the request and the button flips to cancel', sent && hasCancel);

  // --- 3. B signs in -> sees the incoming request ---
  await setSession(sessB);
  await openProfile();
  await waitFor(cdp, 'window.__dojo.ui.friendsData', 15000);
  const bKeptOwnStats = await waitFor(cdp, 'window.__dojo.ui.stats.handsPlayed === 42', 15000);
  check("B keeps its own stats — A's 100 hands did not leak across accounts", bKeptOwnStats);
  const incoming = await evaluate(cdp, `JSON.stringify((window.__dojo.ui.friendsData || {}).incoming || [])`);
  const hasAccept = await evaluate(cdp, `!!document.querySelector('[data-action="accept-request"]')`);
  check('B sees the incoming request with accept/decline', incoming.includes(profA.player_id) && hasAccept, incoming);

  // --- 4. B accepts -> B's friends list shows A with top stats ---
  await evaluate(cdp, `document.querySelector('[data-action="accept-request"]').click(); true`);
  const accepted = await waitFor(cdp, `(window.__dojo.ui.friendsData || {}).friends && window.__dojo.ui.friendsData.friends.length === 1`, 15000);
  const bFriendsA = await evaluate(cdp, `document.body.innerHTML.includes(${JSON.stringify(profA.player_id)}) && !document.querySelector('[data-action="accept-request"]')`);
  check('B accepts and the friends list shows A (requests surface clears)', accepted && bFriendsA);

  // --- 5. A signs in again -> A's friends list shows B with top stats ---
  await setSession(sessA);
  await openProfile();
  await waitFor(cdp, `(window.__dojo.ui.friendsData || {}).friends && window.__dojo.ui.friendsData.friends.length === 1`, 15000);
  const aFriendsB = await evaluate(cdp, `document.body.innerHTML.includes(${JSON.stringify(profB.player_id)}) && document.body.innerHTML.includes('42 hands')`);
  check('A sees B as a friend with their top stats (42 hands)', aFriendsB);

  // --- 5b. Narrow viewports show no horizontal overflow (friend row + public profile) ---
  await evaluate(cdp, `document.getElementById('find-id').value = ${JSON.stringify(profB.player_id)}; document.querySelector('[data-find-form] button[type="submit"]').click(); true`);
  await waitFor(cdp, 'window.__dojo.ui.friendLookupResult && window.__dojo.ui.friendLookupResult.profile', 15000);
  for (const w of [390, 320]) {
    await cdp.call('Emulation.setDeviceMetricsOverride', { width: w, height: 844, deviceScaleFactor: 1, mobile: false });
    await sleep(200);
    const overflow = await evaluate(cdp, `document.documentElement.scrollWidth - document.documentElement.clientWidth`);
    check(`no horizontal overflow at ${w}px`, overflow <= 1, 'overflow ' + overflow + 'px');
  }
  await cdp.call('Emulation.clearDeviceMetricsOverride');

  // --- 6. A removes B -> both lists empty ---
  await evaluate(cdp, `document.querySelector('[data-action="remove-friend"]').click(); true`);
  const removed = await waitFor(cdp, `(window.__dojo.ui.friendsData || {}).friends && window.__dojo.ui.friendsData.friends.length === 0`, 15000);
  check('A removes the friend and the list empties', removed);

  // --- 7. Decline path: A re-sends, B declines, nothing is a friend ---
  await evaluate(cdp, `document.getElementById('find-id').value = ${JSON.stringify(profB.player_id)}; document.querySelector('[data-find-form] button[type="submit"]').click(); true`);
  await waitFor(cdp, 'window.__dojo.ui.friendLookupResult && window.__dojo.ui.friendLookupResult.profile', 15000);
  await waitFor(cdp, `!!document.querySelector('[data-action="send-request"]')`, 10000);
  await evaluate(cdp, `document.querySelector('[data-action="send-request"]').click(); true`);
  await waitFor(cdp, `(window.__dojo.ui.friendsData || {}).outgoing && window.__dojo.ui.friendsData.outgoing.length === 1`, 15000);

  await setSession(sessB);
  await openProfile();
  await waitFor(cdp, `(window.__dojo.ui.friendsData || {}).incoming && window.__dojo.ui.friendsData.incoming.length === 1`, 15000);
  await evaluate(cdp, `document.querySelector('[data-action="decline-request"]').click(); true`);
  const declined = await waitFor(cdp, `(window.__dojo.ui.friendsData || {}).incoming && window.__dojo.ui.friendsData.incoming.length === 0 && window.__dojo.ui.friendsData.friends.length === 0`, 15000);
  check('B declines the request and it disappears without a friendship', declined);

  // --- 8. Error paths in the lookup box ---
  await evaluate(cdp, `document.getElementById('find-id').value = 'ZZZZZZZZ'; document.querySelector('[data-find-form] button[type="submit"]').click(); true`);
  const notFound = await waitFor(cdp, `window.__dojo.ui.friendLookupError === 'No player with that ID.'`, 15000);
  await evaluate(cdp, `document.getElementById('find-id').value = 'ABC'; document.querySelector('[data-find-form] button[type="submit"]').click(); true`);
  const badLength = await waitFor(cdp, `window.__dojo.ui.friendLookupError === 'Player IDs are 8 letters and numbers.'`, 15000);
  check('lookup shows polite errors for unknown and short IDs', notFound && badLength);

  check('no uncaught page exceptions during the run', cdp.pageErrors.length === 0, JSON.stringify(cdp.pageErrors));

  cdp.close();
  chrome.kill();
  server.close();
  try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* ignore */ }

  // --- cleanup: clear the A-B friendship and reset both accounts' stats ---
  await admin('DELETE', `/rest/v1/friendships?or=(user_a.eq.${idA},user_a.eq.${idB},user_b.eq.${idA},user_b.eq.${idB})`);
  await admin('PATCH', `/rest/v1/stats?profile_id=eq.${idA}`, { handsPlayed: 0, handsWon: 0, selfDraws: 0, bestFan: 0, drillTotal: 0, drillBest: 0, quizTotal: 0, quizCorrect: 0, strategyTotal: 0, strategyBest: 0 });
  await admin('PATCH', `/rest/v1/stats?profile_id=eq.${idB}`, { handsPlayed: 0, handsWon: 0, selfDraws: 0, bestFan: 0, drillTotal: 0, drillBest: 0, quizTotal: 0, quizCorrect: 0, strategyTotal: 0, strategyBest: 0 });

  console.log(`\n${failures === 0 ? 'All checks passed.' : failures + ' check(s) failed.'}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(err => { console.error(err); process.exit(1); });
