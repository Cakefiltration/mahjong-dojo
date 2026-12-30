// tools/check-dojo.mjs — dev checks for index.html. Run: node tools/check-dojo.mjs
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const coreSrc = scripts.find(s => s.includes('root.MJ = api'));
const appSrc = scripts.find(s => s.includes('window.__dojo'));

let failures = 0;
function fail(msg) { failures++; console.error('FAIL ' + msg); }

if (!coreSrc || !appSrc) fail('could not locate core/app script blocks');

const mod = { exports: {} };
new Function('module', coreSrc)(mod);
const MJ = mod.exports;
if (!MJ || typeof MJ.generateDiscardDrill !== 'function') {
  fail('core module did not export the expected API');
}

// 1. Japanese jargon must not appear in user-visible strings.
//    We inspect the *contents* of string literals rather than the raw source, so
//    identifiers kept by design (a.ukeire, r.shanten, MJ.shantenCounts, the
//    `.shanten-flow` CSS class) are not mistaken for display text.
function stringLiterals(src) {
  const out = [];
  const re = /'([^'\\\n]*(?:\\.[^'\\\n]*)*)'|"([^"\\\n]*(?:\\.[^"\\\n]*)*)"/g;
  let m;
  while ((m = re.exec(src))) out.push(m[1] !== undefined ? m[1] : m[2]);
  return out;
}
const jpRe = /(?<![\w-])(?:shanten|tenpai|ukeire)(?![\w-])/;
for (const [src, name] of [[coreSrc, 'core script'], [appSrc, 'app script']]) {
  for (const lit of stringLiterals(src)) {
    if (jpRe.test(lit)) fail('Japanese jargon in ' + name + ' string literal: ' + JSON.stringify(lit));
  }
}
// Static HTML + CSS: flag the words only when they stand alone (not part of a
// longer identifier or a `.class-name`).
const headSrc = html.slice(0, html.indexOf('<script>'));
const headJpRe = /(?:^|[^.\w-])(?:shanten|tenpai|ukeire)\b/gim;
for (const m of headSrc.match(headJpRe) || []) fail('Japanese jargon in HTML/CSS text: ' + m.trim());

// 2. Core drills still generate (20-seed smoke run).
function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(7);
let okDrill = 0;
let okQuiz = 0;
for (let i = 0; i < 20; i++) {
  if (MJ.generateDiscardDrill(rng)) okDrill++;
  if (MJ.generateWaitQuiz(rng)) okQuiz++;
}
if (okDrill < 18) fail('generateDiscardDrill returned null too often: ' + okDrill + '/20');
if (okQuiz < 18) fail('generateWaitQuiz returned null too often: ' + okQuiz + '/20');

// 3. Glossary/fan data integrity: 50 glossary entries, 32 fan patterns, and every
//    entry carries a non-empty tone-marked pinyin.
const glossCount = (appSrc.match(/\{\s*zh:\s*'([^']+)'/g) || []).length;
const fanCount = (appSrc.match(/\{\s*fan:\s*'[^']+',\s*zh:\s*'([^']+)'/g) || []).length;
if (glossCount !== 58) fail('GLOSSARY should have 58 entries, found ' + glossCount);
if (fanCount !== 32) fail('FAN_GUIDE should have 32 entries, found ' + fanCount);
for (const m of appSrc.matchAll(/\{[^{}]*\}/g)) {
  const block = m[0];
  const zh = block.match(/zh:\s*'([^']*)'/);
  if (!zh) continue;
  const py = block.match(/\bpy:\s*'([^']*)'/);
  if (!py) fail('entry missing py field: ' + zh[1]);
  else if (!py[1].trim()) fail('entry has empty py: ' + zh[1]);
}

// 4. Every CJK token in the file is covered by GLOSSARY, FAN_GUIDE, or an allowlist.
const entries = new Set();
for (const m of appSrc.matchAll(/\{[^{}]*\}/g)) {
  const zh = m[0].match(/zh:\s*'([^']+)'/);
  if (zh) entries.add(zh[1]);
}
const ALLOW = new Set('一二三四五六七八九流'.split(''));
function covered(token) {
  if (ALLOW.has(token) || entries.has(token)) return true;
  const dp = new Array(token.length + 1).fill(false);
  dp[0] = true;
  for (let i = 1; i <= token.length; i++) {
    for (let j = 0; j < i; j++) {
      if (dp[j] && entries.has(token.slice(j, i))) { dp[i] = true; break; }
    }
  }
  return dp[token.length];
}
const tokens = new Set(html.match(/[\u3400-\u9fff]+/g) || []);
for (const t of tokens) if (!covered(t)) fail('CJK token not in glossary: ' + t);
console.log('glossary entries: ' + entries.size + ', CJK tokens: ' + tokens.size);

// 5. Strategy drills generate, and satisfy their strategy's sanity check.
for (const id of MJ.STRATEGY_IDS) {
  let n = 0;
  const t0 = Date.now();
  for (let i = 0; i < 10; i++) {
    const r = mulberry32(100 + i);
    const d = MJ.generateStrategyDrill(id, r, { minFan: 3 });
    if (!d) continue;
    n++;
    if (!d.rows || !d.optimal.length) fail(id + ': drill missing rows/optimal');
    if (!d.optimal.every(o => o.ukeire === d.bestUk && o.shanten === d.minSh)) fail(id + ': optimal set inconsistent');
    if (id === 'two-sided' && d.minSh !== 0) fail(id + ': two-sided drill is not 聽牌');
    if (id === 'value-first') {
      if (MJ.maxFanFrom13(d.optimal[0].counts13, 0, 3).best >= 3) fail('value-first: fast discard already reaches 3 fan');
    }
    if (id === 'ukeire-tiebreak' && d.gap < 4) fail('ukeire-tiebreak: gap below 4');
  }
  const ms = Math.round((Date.now() - t0) / 10);
  console.log('strategy ' + id + ': ' + n + '/10 hands, avg ' + ms + ' ms each');
  if (n < 8) fail(id + ': generated only ' + n + '/10');
  if (ms > 500) fail(id + ': too slow (' + ms + ' ms avg; lower attempts in generateStrategyDrill)');
}

// 6. Colour token discipline: exactly one :root, and no colour literal outside
//    it except the tile-token values declared in the JS TILE object.
function colourLiterals(src) {
  const out = [];
  for (const m of src.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) out.push(m[0]);
  for (const m of src.matchAll(/\brgba?\([^)]*\)/g)) if (!/var\(/.test(m[0])) out.push(m[0]);
  return out;
}
const styleBlock = html.slice(html.indexOf('<style>') + '<style>'.length, html.indexOf('</style>'));
const rootCount = (styleBlock.match(/:root\s*\{/g) || []).length;
if (rootCount !== 1) fail('expected exactly one :root block, found ' + rootCount);
const rootMatch = /:root\s*\{/.exec(styleBlock);
if (!rootMatch) {
  fail('missing :root block');
} else {
  const rootOpen = styleBlock.indexOf('{', rootMatch.index);
  let depth = 0, rootEnd = -1;
  for (let i = rootOpen; i < styleBlock.length; i++) {
    if (styleBlock[i] === '{') depth++;
    else if (styleBlock[i] === '}') { depth--; if (depth === 0) { rootEnd = i; break; } }
  }
  if (rootEnd === -1) fail(':root block has no closing brace');
  const cssOutside = styleBlock.slice(0, rootMatch.index) + styleBlock.slice(rootEnd + 1);
  for (const v of new Set(colourLiterals(cssOutside))) fail('colour literal outside :root in CSS: ' + v);
}
const tileDecl = (appSrc.match(/const\s+TILE\s*=\s*\{[\s\S]*?\n\s*\};/) || [])[0] || '';
if (!tileDecl) fail('TILE object not found in app script');
for (const src of [coreSrc, appSrc]) {
  for (const v of new Set(colourLiterals(src.replace(tileDecl, '')))) {
    fail('colour literal outside TILE object in JS: ' + v);
  }
}

if (failures) process.exit(1);
console.log('OK — jargon gate clean; discard drills ' + okDrill + '/20; wait quizzes ' + okQuiz + '/20; colour tokens clean');
