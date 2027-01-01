#!/usr/bin/env node
// Task 5 verification: stats sync. Drives the real index.html in headless
// Chrome over CDP and confirms the merge rule (per-key max), the debounced
// push, the reload pull, and that signed-out play stays fully local.
//
// Usage:
//   SUPABASE_URL=... SUPABASE_SERVICE_KEY=... node tools/verify-stats-sync.mjs
//   (falls back to ~/.config/mahjong-dojo/keys.env when env vars are absent)
//
// Requires Google Chrome at the standard macOS path.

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

const ACCOUNT = { email: 'dojo-test-a@example.com', password: 'DojoTest!2027' };
const STAT_KEYS = ['handsPlayed', 'handsWon', 'selfDraws', 'bestFan', 'drillTotal', 'drillBest', 'quizTotal', 'quizCorrect', 'strategyTotal', 'strategyBest'];
const BASELINE = { handsPlayed: 100, handsWon: 40, selfDraws: 5, bestFan: 7, drillTotal: 10, drillBest: 6, quizTotal: 8, quizCorrect: 5, strategyTotal: 9, strategyBest: 4 };

let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? ' — ' + detail : ''}`);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------------- Supabase admin helpers (Node side) ---------------- */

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

async function getStats(profileId) {
  const rows = await admin('GET', `/rest/v1/stats?profile_id=eq.${profileId}&select=*`);
  const row = rows && rows[0];
  const out = {};
  for (const k of STAT_KEYS) out[k] = Number(row && row[k]) || 0;
  return out;
}

async function signInA() {
  const res = await fetch(`${URL_BASE}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: ANON, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: ACCOUNT.email, password: ACCOUNT.password }),
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) throw new Error('signInA failed: ' + JSON.stringify(data));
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
    this.events = new Map();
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
      } else if (msg.method && this.events.has(msg.method)) {
        for (const fn of this.events.get(msg.method)) fn(msg.params);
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

  // --- Node-side setup: baseline the server stats for account A ---
  const auth = await signInA();
  const userId = auth.user.id;
  await admin('PATCH', `/rest/v1/stats?profile_id=eq.${userId}`, BASELINE);
  const base = await getStats(userId);
  check('server baseline written', STAT_KEYS.every(k => base[k] === BASELINE[k]), JSON.stringify(base));

  // --- Chrome + static server ---
  const server = await startServer();
  const PORT = server.address().port;
  const PAGE_URL = `http://127.0.0.1:${PORT}/index.html`;

  const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (!fs.existsSync(CHROME)) { console.error('Chrome not found at ' + CHROME); process.exit(2); }
  const DEBUG_PORT = 9400 + Math.floor(Math.random() * 400);
  const userData = join(tmpdir(), 'mj-chrome-' + Date.now());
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
    } catch { /* Chrome still starting */ }
  }
  if (!target) { console.error('Could not connect to Chrome DevTools'); chrome.kill(); process.exit(2); }

  const cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.call('Runtime.enable');
  await cdp.call('Page.enable');
  await cdp.call('Page.navigate', { url: PAGE_URL });
  const loaded = await waitFor(cdp, 'typeof window.__dojo === "object" && window.__dojo.game && window.__dojo.ui', 20000);
  check('page loads and exposes the test hook', loaded);

  // --- 1. Sign in with empty local stats -> server stats flow down (merge: server wins) ---
  await evaluate(cdp, `localStorage.removeItem('mahjong-dojo-v1'); localStorage.setItem('mahjong-dojo-auth-v1', ${JSON.stringify(sessionJSON(auth))}); true`);
  await cdp.call('Page.reload', { ignoreCache: true });
  const signedIn = await waitFor(cdp, 'window.__dojo.ui.authUser && window.__dojo.ui.stats.handsPlayed === 100', 20000);
  const localAfterPull = await evaluate(cdp, 'JSON.stringify(window.__dojo.ui.stats)');
  check('sign-in pulls server stats into the device (per-key max: server wins when local is empty)', signedIn, localAfterPull);

  // --- 2. Play a hand signed in -> debounced push increments the server ---
  await evaluate(cdp, 'window.__dojo.actions.bumpStat("handsPlayed", 1); window.__dojo.actions.bumpStat("handsWon", 1); window.__dojo.actions.bumpStat("bestFan", 8); true');
  await sleep(2000); // debounce (900ms) + network
  const afterPlay = await getStats(userId);
  check('playing a hand signed in pushes to the server', afterPlay.handsPlayed === 101 && afterPlay.handsWon === 41 && afterPlay.bestFan === 8, JSON.stringify(afterPlay));

  // --- 3. Reload -> the pushed values come back ---
  await cdp.call('Page.reload', { ignoreCache: true });
  const reloaded = await waitFor(cdp, 'window.__dojo.ui.authUser && window.__dojo.ui.stats.handsPlayed === 101 && window.__dojo.ui.stats.handsWon === 41 && window.__dojo.ui.stats.bestFan === 8', 20000);
  check('reload restores the signed-in stats from the server', reloaded);

  // --- 4. Device with more local progress wins the merge and pushes it up ---
  const more = { handsPlayed: 150, handsWon: 50, selfDraws: 0, bestFan: 9, drillTotal: 0, drillBest: 0, quizTotal: 0, quizCorrect: 0, strategyTotal: 0, strategyBest: 0 };
  await evaluate(cdp, `localStorage.setItem('mahjong-dojo-v1', ${JSON.stringify(JSON.stringify(more))}); true`);
  await cdp.call('Page.reload', { ignoreCache: true });
  const pushedUp = await waitFor(cdp, 'window.__dojo.ui.stats.handsPlayed === 150', 20000);
  await sleep(1200); // let the reconcile push land
  const afterMergeUp = await getStats(userId);
  check('a device with more local progress wins the merge and pushes up (per-key max: local wins)', pushedUp && afterMergeUp.handsPlayed === 150 && afterMergeUp.handsWon === 50 && afterMergeUp.bestFan === 9, JSON.stringify(afterMergeUp));

  // --- 5. Signed out: game plays fully locally, server untouched ---
  const guest = { handsPlayed: 5, handsWon: 1, selfDraws: 0, bestFan: 2, drillTotal: 0, drillBest: 0, quizTotal: 0, quizCorrect: 0, strategyTotal: 0, strategyBest: 0 };
  await evaluate(cdp, `localStorage.removeItem('mahjong-dojo-auth-v1'); localStorage.setItem('mahjong-dojo-v1', ${JSON.stringify(JSON.stringify(guest))}); true`);
  await cdp.call('Page.reload', { ignoreCache: true });
  const signedOut = await waitFor(cdp, 'window.__dojo.ui && !window.__dojo.ui.authUser && window.__dojo.ui.stats.handsPlayed === 5', 20000);
  check('signed out, the game loads local stats with no account', signedOut);
  await evaluate(cdp, 'window.__dojo.actions.bumpStat("handsPlayed", 1); true');
  await sleep(400);
  const localOnly = await evaluate(cdp, `(function(){ var s = JSON.parse(localStorage.getItem('mahjong-dojo-v1') || '{}'); return { ui: window.__dojo.ui.stats.handsPlayed, stored: s.handsPlayed, phase: window.__dojo.game.phase }; })()`);
  const afterGuest = await getStats(userId);
  check('signed out, stats advance locally and the game is playable', localOnly.ui === 6 && localOnly.stored === 6 && localOnly.phase === 'user_discard', JSON.stringify(localOnly));
  check('signed out, the server is not touched', afterGuest.handsPlayed === 150 && afterGuest.handsWon === 50 && afterGuest.bestFan === 9, JSON.stringify(afterGuest));

  const pageErrors = cdp.pageErrors;
  check('no uncaught page exceptions during the run', pageErrors.length === 0, JSON.stringify(pageErrors));

  cdp.close();
  chrome.kill();
  server.close();
  try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* ignore */ }

  // Reset account A's stats so later test runs start clean.
  await admin('PATCH', `/rest/v1/stats?profile_id=eq.${userId}`, Object.fromEntries(STAT_KEYS.map(k => [k, 0])));

  console.log(`\n${failures === 0 ? 'All checks passed.' : failures + ' check(s) failed.'}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(err => { console.error(err); process.exit(1); });
