// Every text the game shows must have a Swedish translation. Run with
// node --test, or with go test, which also checks the names and descriptions
// of units, buildings, technologies and levels (web/i18n_test.go).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const ROOT = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, ROOT), 'utf8');
const { default: sv } = await import(new URL('web/js/lang/sv.js', ROOT));
const { pickLang, setLang } = await import(new URL('web/js/i18n.js', ROOT));
const { say } = await import(new URL('web/js/messages.js', ROOT));

const used = new Map(); // text -> file where it is used
const bad = [];
// The administrators' page (admin.html, admin.js) is in English only.
const files = readdirSync(new URL('web/js/', ROOT), { recursive: true }).filter((f) => f.endsWith('.js') && !['i18n.js', 'admin.js', 'lang/sv.js'].includes(f));
for (const f of files) {
  const src = read('web/js/' + f);
  for (const m of src.matchAll(/\b(?:t|tr|N_)\(\s*'((?:[^'\\\n]|\\.)*)'/g)) used.set(m[1].replace(/\\(.)/g, '$1'), f);
  for (const m of src.matchAll(/\b(?:t|tr|N_)\(\s*["`].*/g)) bad.push(`${f}: ${m[0]}`);
}

// The pages, by the same rules as readPage() in i18n.js.
for (const page of ['index.html', 'editor.html']) {
  let html = read('web/' + page).replace(/^[^]*<body[^>]*>/, '').replace(/<!--[^]*?-->|<(script|noscript)\b[^]*?<\/\1>/g, '');
  html = html.replace(/<(\w+)[^>]*translate="no"[^>]*>[^]*?<\/\1>/g, '');
  const addHtml = (s) => {
    s = s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&nbsp;/g, '\u00a0').replace(/&amp;/g, '&');
    s = s.replace(/\s+/g, ' ').trim();
    if (/\p{L}{2}/u.test(s)) used.set(s, page);
  };
  for (const m of html.matchAll(/\s(?:aria-label|title|placeholder|alt|data-default)="([^"]*)"/g)) addHtml(m[1]);
  for (const s of html.split(/<[^>]*>/)) addHtml(s);
}

const GO = ['internal/game/defs.go', 'internal/game/level.go', 'internal/levels/levels.go'].map(read).join('\n');

test('t() and N_() get plain single-quoted strings', () => assert.deepEqual(bad, []));

test('every text has a Swedish translation', () => {
  assert.ok(used.size > 300, 'found the texts');
  assert.deepEqual([...used].filter(([k]) => !sv[k]).map(([k, f]) => `${f}: ${k}`), []);
});

test('no translation is left over', () => {
  assert.deepEqual(Object.keys(sv).filter((k) => !used.has(k) && !GO.includes(JSON.stringify(k))), []);
});

test('translations keep placeholders', () => {
  const marks = (s) => (s.match(/\{\w+\}/g) || []).sort();
  for (const [k, v] of Object.entries(sv)) assert.deepEqual(marks(v), marks(k), k);
});

test('language: saved choice, then browser, then English', () => {
  assert.equal(pickLang('en', ['sv-SE']), 'en');
  assert.equal(pickLang('', ['sv-SE', 'en']), 'sv');
  assert.equal(pickLang('', ['de-DE', 'sv']), 'sv');
  assert.equal(pickLang(undefined, ['fr']), 'en');
});

test('what the server says is translated by its English text', () => {
  assert.equal(say('name already taken'), 'name already taken');
  globalThis.document = { documentElement: {}, body: { matches: () => true } };
  setLang('sv');
  try {
    assert.equal(say('name already taken'), sv['name already taken']);
    assert.equal(say('map size must be between 24 and 256'), 'kartan måste vara mellan 24 och 256 rutor');
    assert.equal(say('saved game is damaged: corrupt queue'), 'det sparade spelet är skadat: trasig kö');
    assert.equal(say('Demo: Iron Age coastal'), 'Demo: Järnåldern, kust');
    assert.equal(say('Quick save: The First Fire — 3:20'), 'Snabbsparat: Den första elden — 3:20');
    assert.equal(say('Ada\'s battle'), 'Adas strid');
    assert.equal(say('something new'), 'something new');
    assert.equal(say(null), '');
  } finally {
    setLang('en');
  }
});

test('every error the server can answer a player is known here', () => {
  const seen = new Set();
  const dir = (d) => readdirSync(new URL(d, ROOT)).filter((f) => f.endsWith('.go') && !f.endsWith('_test.go')).map((f) => d + f);
  // admin.go and metrics.go answer the administrators' page
  const all = [...dir('internal/server/'), ...dir('internal/game/'), ...dir('internal/levels/'), 'internal/store/store.go'];
  for (const f of all.filter((f) => !/\/(metrics)\.go$/.test(f))) {
    const re = f.endsWith('admin.go') ? /hub\.kick\([\w.]+, "([^"]+)"/g
      : /(?:writeErr\(w, [\w.]+, |errors\.New\(|Errorf\(|errorMsg\(|"error": |"message": |"msg": )"([^"]+)"/g;
    for (const m of read(f).matchAll(re)) seen.add(m[1]);
  }
  // said to the operator when the server starts, not to players
  for (const s of ['store required', 'data directory required', 'accounts.bootstrapAdmin is set but LOTL_ADMIN_PASSWORD is empty', '%s: %w']) seen.delete(s);
  const shape = (s) => s.replace(/%[a-z]|\{\w+\}/g, '#').replace(/: $/, ': #');
  const have = new Set([...used.keys()].map(shape));
  assert.ok(seen.size > 100);
  assert.deepEqual([...seen].filter((s) => !have.has(shape(s))), []);
});

test('the Swedish manual and FAQ have the same sections, tables and working links', () => {
  // GitHub's anchors, as slug() in manual.js makes them
  const slug = (s) => s.toLowerCase().replace(/[`*_]/g, '').replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s/g, '-');
  const heads = (md) => [...md.matchAll(/^(#{1,4})\s+(.*)$/gm)];
  const docs = Object.fromEntries(['manual', 'faq'].map((n) => [n, read(`docs/${n}.sv.md`)]));
  for (const [name, md] of Object.entries(docs)) {
    const en = read(`docs/${name}.md`);
    assert.deepEqual(heads(md).map((m) => m[1]), heads(en).map((m) => m[1]), name + ': headings');
    const rows = (s) => s.split('\n').filter((l) => l.startsWith('|')).map((l) => l.split('|').length);
    assert.deepEqual(rows(md), rows(en), name + ': tables');
    for (const [, file, hash] of md.matchAll(/\]\((?:(manual|faq)\.sv\.md)?(?:#([^)]*))?\)/g)) {
      if (hash) assert.ok(heads(docs[file || name]).some((m) => slug(m[2]) === hash), `${name}: #${hash}`);
    }
    assert.doesNotMatch(md, /\]\((manual|faq)\.md/, name + ': links to the English one');
  }
});
