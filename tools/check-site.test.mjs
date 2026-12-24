import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkBuilt, checkSource, checkVersions, containsName, isTestPage, readName, renameCopy } from './check-site.mjs';

const script = fileURLToPath(new URL('./check-site.mjs', import.meta.url));
const root = fileURLToPath(new URL('..', import.meta.url));
const versions = (value) => checkVersions(Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)));
const android = (limits) => versions({ schema: 1, android: limits });

const TEXT = 'This sentence stands for the text of the policy. '.repeat(5);

const GOOD = {
  '_config.yml': 'title: Trail Notes\nexclude:\n  - README.md\n',
  '_layouts/default.html': '<meta name="viewport"><title>{{ site.title }}</title>{{ content }}',
  'app/versions.json': '{"schema": 1, "android": {}, "ios": {}}\n',
  'privacy/index.md': `---\nlayout: default\n---\n# Privacy policy for {{ site.title }}\n\n${TEXT}\n`,
};

function site(t, changes = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'check-site-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  write(folder, { ...GOOD, ...changes });
  return folder;
}

function write(folder, files) {
  for (const [file, content] of Object.entries(files)) {
    if (content === null) continue;
    mkdirSync(dirname(join(folder, file)), { recursive: true });
    writeFileSync(join(folder, file), content);
  }
}

const policy = (more) => `${GOOD['privacy/index.md']}\n${more}\n`;

const run = (folder, ...args) => spawnSync(process.execPath, [script, ...args], { cwd: folder, encoding: 'utf8' });

test('accepts valid version files', () => {
  for (const good of [
    { schema: 1, android: {}, ios: {} },
    { schema: 1 },
    { schema: 1, android: { minimum: '1', recommended: '1.2', message: '' } },
    { schema: 1, android: { minimum: '1.2', recommended: '1.2.0' }, ios: { minimum: '', recommended: '2.0.1' } },
    { schema: 1, android: { minimum: '1.9', recommended: '1.10' } },
    { schema: 1, android: { message: 'x'.repeat(200) } },
  ]) assert.deepEqual(versions(good), [], JSON.stringify(good));
});

test('refuses unreadable files', () => {
  for (const bad of ['', '{', '{"schema": 1,}', 'null', '[]', '1', '\ufeff{"schema": 1}']) {
    assert.notDeepEqual(versions(bad), [], JSON.stringify(bad));
  }
  assert.notDeepEqual(checkVersions(Buffer.from([0x22, 0xff, 0x22])), []);
});

test('refuses a file over 10 KB and accepts one at the limit', () => {
  const sized = (bytes) => '{"schema": 1}'.padEnd(bytes, ' ');
  assert.deepEqual(versions(sized(10240)), []);
  assert.match(versions(sized(10241))[0], /larger/);
});

test('refuses any other schema', () => {
  for (const bad of [{}, { schema: '1' }, { schema: 0 }, { schema: 2 }]) {
    assert.match(versions(bad).join(), /schema/, JSON.stringify(bad));
  }
});

test('refuses a platform that is not an object', () => {
  for (const bad of [null, [], '1.0', 1]) assert.match(android(bad).join(), /must be an object/, JSON.stringify(bad));
});

test('refuses versions that are not one to three numbers', () => {
  for (const bad of ['1.2.3.4', '1.x', 'v1.0', '-1', ' 1.0', '1.0 ', '1.0\n', '1.', '.1', '1..0', '99999999999', '\u0661', 1, null, true, []]) {
    assert.match(android({ minimum: bad }).join(), /minimum/, JSON.stringify(bad));
    assert.match(android({ recommended: bad }).join(), /recommended/, JSON.stringify(bad));
  }
});

test('refuses a recommended version below the minimum', () => {
  for (const [minimum, recommended] of [['1.2', '1.1.9'], ['1.10', '1.9'], ['2', '1.99.99']]) {
    assert.match(android({ minimum, recommended }).join(), /is below/, `${minimum} ${recommended}`);
  }
});

test('refuses a message that is not text or is too long', () => {
  assert.match(android({ message: 'x'.repeat(201) }).join(), /longer than 200/);
  for (const bad of [null, 1, {}]) assert.match(android({ message: bad }).join(), /must be text/);
});

test('refuses unknown and repeated fields', () => {
  assert.match(versions({ schema: 1, andriod: {} }).join(), /unknown field "andriod"/);
  assert.match(android({ minimun: '1' }).join(), /unknown field "android.minimun"/);
  assert.match(versions('{"schema": 1, "schema": 1}').join(), /"schema" is written twice/);
  assert.match(versions('{"schema": 1, "android": {"minimum": "1", "minim\\u0075m": "2"}}').join(), /"minimum" is written twice/);
  assert.deepEqual(versions({ schema: 1, android: { minimum: '1' }, ios: { minimum: '1' } }), []);
  assert.deepEqual(android({ message: 'say "minimum": {twice}' }), []);
});

test('reads the name only from one title line', (t) => {
  assert.equal(readName(site(t, { '_config.yml': 'title: "Trail Notes"\r\n' })), 'Trail Notes');
  for (const config of ['exclude: []\n', 'title:\n', 'title: A\ntitle: B\n']) {
    assert.match(checkSource(site(t, { '_config.yml': config })).errors.join(), /exactly once/);
  }
});

test('refuses the name outside _config.yml', (t) => {
  for (const [file, content] of [
    ['privacy/index.md', policy('Trail Notes is an app.')],
    ['README.md', 'About trail\nnotes'],
    ['_layouts/default.html', '<title>Trail&nbsp;Notes</title>'],
    ['app/versions.json', '{"schema": 1, "android": {"message": "Update TrailNotes"}}'],
    ['about/trail-notes.md', 'A page.'],
  ]) {
    assert.match(checkSource(site(t, { [file]: content })).errors.join(), /_config\.yml only/, file);
  }
});

test('allows the addresses of the repositories', () => {
  assert.equal(containsName('https://wildhorsey.github.io/trail-notes-web/privacy/ and wildhorsey/trail-notes#28', 'Trail Notes'), false);
  assert.equal(containsName('The Trail Notes app, see https://wildhorsey.github.io/x/', 'Trail Notes'), true);
});

test('requires the version file and the layout', (t) => {
  for (const file of ['app/versions.json', '_layouts/default.html']) {
    assert.match(checkSource(site(t, { [file]: null })).errors.join(), /is missing/);
  }
});

test('the strict form refuses a placeholder and --draft lists it', (t) => {
  const folder = site(t, { 'privacy/index.md': policy('Contact:\n[OWNER 3: contact address].') });
  const strict = run(folder);
  assert.equal(strict.status, 1);
  assert.match(strict.stderr, /privacy\/index\.md:\d+ \[OWNER 3: contact address\]/);
  const draft = run(folder, '--draft');
  assert.equal(draft.status, 0, draft.stderr);
  assert.match(draft.stdout, /\[OWNER 3: contact address\]/);
  assert.match(draft.stdout, /not ready to publish/);
});

test('finds placeholders that are broken or in another published file', (t) => {
  for (const changes of [
    { 'privacy/index.md': policy('[owner 1: date]') },
    { 'privacy/index.md': policy('[OWNER 1: date') },
    { 'privacy/index.md': policy('[\nOWNER 1: a\nlong one]') },
    { '_layouts/default.html': '<footer>[OWNER 2: name]</footer>' },
  ]) assert.equal(checkSource(site(t, changes)).placeholders.length, 1, JSON.stringify(changes));
});

test('finds markers with small typing errors', (t) => {
  for (const marker of [
    '[OWNER1: x]', '[OWNER_1: x]', '[**OWNER 1**: x]', '(OWNER 1: x)', 'OWNER 1: x', 'OWNER1: x', '**OWNER 1:** x',
    '[TODO: x]', 'TODO: x', '(todo: x)', 'owner 1: x', '[ Owner 1 ]',
  ]) {
    const found = checkSource(site(t, { 'privacy/index.md': policy(`Contact: ${marker}`) })).placeholders;
    assert.equal(found.length, 1, `${marker} ${JSON.stringify(found)}`);
  }
});

test('does not take normal text for a marker', (t) => {
  const folder = site(t, {
    'privacy/index.md': policy('Ask the owner. The owner: a person (the owner of the phone). Owners of 2 phones, see [the owners](x). A to-do list.'),
    '.github/CODEOWNERS': '# Every change needs the owner. See CODEOWNERS.\n* @someone\n',
  });
  assert.deepEqual(checkSource(folder).placeholders, []);
});

const EMPTY_POLICIES = [
  '',
  '---\nlayout: default\ntitle: Privacy policy\n---\n',
  '---\nlayout: default\n---\n# Privacy policy\n',
  '---\nlayout: default\n---\n# Privacy policy\n\n## In short\n\n<!-- ${TEXT} -->\n',
  `---\nlayout: default\n---\n## In short\n\n${TEXT}\n`,
];

test('refuses a policy without its main heading and real text', (t) => {
  for (const empty of EMPTY_POLICIES) {
    const folder = site(t, { 'privacy/index.md': empty });
    assert.match(checkSource(folder).errors.join(), /main heading and the text/, JSON.stringify(empty));
    assert.equal(run(folder, '--draft').status, 1);
  }
});

test('refuses a linked file or folder', (t) => {
  const folder = site(t);
  // A junction needs no special rights on Windows. Elsewhere the type is ignored and this is a normal link.
  symlinkSync(site(t), join(folder, 'linked'), 'junction');
  assert.match(checkSource(folder).errors.join(), /linked: links to other files are not allowed/);
});

test('accepts the version file shown in the README, and reports its limits', (t) => {
  const example = /```json\r?\n([\s\S]*?)```/.exec(readFileSync(join(root, 'README.md'), 'utf8'))[1];
  const result = run(site(t, { 'app/versions.json': example }));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /LIMIT +android\.minimum "1\.0\.0"/);
  assert.match(result.stdout, /LIMIT +android\.recommended "1\.2\.0"/);
  assert.match(result.stdout, /LIMIT +android\.message "Fixes a problem/);
});

test('says when the version file sets no limit', (t) => {
  assert.match(run(site(t)).stdout, /sets no limit/);
});

test('--draft still refuses everything else', (t) => {
  const folder = site(t, { 'app/versions.json': '{"schema": 2}', 'privacy/index.md': policy('[OWNER 1: date]') });
  const draft = run(folder, '--draft');
  assert.equal(draft.status, 1);
  assert.match(draft.stderr, /schema/);
});

test('passes a finished site and rejects unknown options', (t) => {
  const folder = site(t);
  assert.equal(run(folder).status, 0, run(folder).stderr);
  assert.equal(run(folder, '--drfat').status, 2);
});

test('passes before the first policy but not after it is removed', (t) => {
  const folder = site(t, { 'privacy/index.md': null });
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: folder, stdio: 'pipe' });
  git('init', '-q');
  assert.deepEqual(checkSource(folder).errors, []);
  git('add', '-A');
  git('commit', '-qm', 'site');
  assert.deepEqual(checkSource(folder).errors, []);
  write(folder, { 'privacy/index.md': GOOD['privacy/index.md'] });
  git('add', '-A');
  git('commit', '-qm', 'policy');
  rmSync(join(folder, 'privacy'), { recursive: true });
  git('add', '-A');
  git('commit', '-qm', 'removal');
  assert.match(checkSource(folder).errors.join(), /was removed/);
});

const PAGE = `<meta name="viewport"><main><h1 id="privacy">Trail Notes</h1><p>${TEXT}</p></main>`;
const built = (t, changes = {}) => site(t, {
  '_config.yml': null,
  '_layouts/default.html': null,
  'privacy/index.md': null,
  'privacy/index.html': PAGE,
  ...changes,
});

const TEST_PAGE = [
  '---', 'layout: default', 'title: Test page', 'test_page: true', '---',
  '# Test page', '',
  '**This is a test page. It is not the privacy policy.**', '',
  '## Lorem ipsum', '',
  `${'Lorem ipsum dolor sit amet, consectetur adipiscing elit. '.repeat(5).trim()}`, '',
].join('\n');
const NOINDEX = '<meta name="robots" content="noindex">';
const testSite = (t, page = TEST_PAGE, changes = {}) => site(t, {
  '_layouts/default.html': `{% if page.test_page %}${NOINDEX}{% endif %}${GOOD['_layouts/default.html']}`,
  'privacy/index.md': page,
  ...changes,
});
// What a half-finished policy looks like: the draft on its way to approval.
const DRAFT = policy('Questions: [OWNER 3: contact address]. Kept for [OWNER 7: period].');

test('accepts the test page, also with Windows line endings, and says what it is', (t) => {
  for (const page of [TEST_PAGE, TEST_PAGE.replaceAll('\n', '\r\n')]) {
    const result = run(testSite(t, page));
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /is the test page\. There is no privacy policy yet/);
  }
});

test('refuses everything that only resembles the test page', (t) => {
  for (const page of [
    `${TEST_PAGE}We keep your data for a year.\n`,
    `${TEST_PAGE}Lorem ipsum [OWNER 3: contact address]\n`,
    `${TEST_PAGE}Lorem ipsum someone@example.invalid\n`,
    `${TEST_PAGE}<!-- lorem -->\n`,
    TEST_PAGE.replace('It is not the privacy policy.', 'It is the privacy policy.'),
    TEST_PAGE.replace('title: Test page', 'title: Privacy policy'),
    TEST_PAGE.replace('test_page: true\n', ''),
    policy('Lorem ipsum dolor sit amet.'),
    DRAFT.replace('layout: default', 'layout: default\ntest_page: true'),
  ]) {
    assert.equal(isTestPage(page), false, page);
    const result = run(testSite(t, page), '--draft');
    assert.equal(result.status, 1, page);
    assert.match(result.stderr, /not exactly the test page/, page);
  }
});

test('still refuses the draft policy and its placeholders', (t) => {
  const result = run(testSite(t, DRAFT));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /2 open placeholders/);
});

test('requires the line that keeps the test page out of search engines', (t) => {
  const folder = testSite(t, TEST_PAGE, { '_layouts/default.html': GOOD['_layouts/default.html'] });
  assert.match(checkSource(folder).errors.join(), /out of search engines/);
});

test('lets the policy replace the test page, but not the other way round', (t) => {
  const folder = testSite(t);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: folder, stdio: 'pipe' });
  const commit = (page) => {
    write(folder, { 'privacy/index.md': page });
    git('add', '-A');
    git('commit', '-qm', 'page');
  };
  git('init', '-q');
  commit(TEST_PAGE);
  assert.deepEqual(checkSource(folder).errors, []);
  commit(GOOD['privacy/index.md']);
  assert.deepEqual(checkSource(folder).errors, []);
  write(folder, { 'privacy/index.md': TEST_PAGE });
  assert.match(checkSource(folder).errors.join(), /cannot replace a policy/);
});

function repository(t, page) {
  const folder = testSite(t, page);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: folder, stdio: 'pipe' });
  const commit = (files) => {
    write(folder, files);
    git('add', '-A');
    git('commit', '-qm', 'change');
  };
  git('init', '-q', '-b', 'main');
  commit({});
  return { folder, git, commit };
}

test('refuses a committed test page that replaced a policy', (t) => {
  const { folder, commit } = repository(t, GOOD['privacy/index.md']);
  commit({ 'privacy/index.md': TEST_PAGE });
  assert.match(checkSource(folder).errors.join(), /cannot replace a policy/);
});

test('refuses a test page that replaced a policy through a merge', (t) => {
  const { folder, git, commit } = repository(t, GOOD['privacy/index.md']);
  git('switch', '-qc', 'change');
  commit({ 'privacy/index.md': TEST_PAGE });
  git('switch', '-q', 'main');
  commit({ 'other.md': 'Another change.' });
  git('merge', '-q', '--no-ff', 'change', '-m', 'merge');
  assert.match(checkSource(folder).errors.join(), /cannot replace a policy/);
});

test('finds a policy that a merge dropped for the older test page', (t) => {
  const { folder, git, commit } = repository(t, TEST_PAGE);
  git('switch', '-qc', 'change');
  commit({ 'other.md': 'Another change.' });
  git('switch', '-q', 'main');
  commit({ 'privacy/index.md': GOOD['privacy/index.md'] });
  git('merge', '-q', '--no-ff', '--no-commit', 'change');
  git('checkout', 'change', '--', 'privacy/index.md');
  git('commit', '-qm', 'merge');
  assert.match(checkSource(folder).errors.join(), /cannot replace a policy/);
});

test('refuses to judge a test page or a removal without the full history', (t) => {
  const { folder, commit } = repository(t, GOOD['privacy/index.md']);
  commit({ 'privacy/index.md': TEST_PAGE });
  const clone = () => {
    const target = mkdtempSync(join(tmpdir(), 'check-site-'));
    t.after(() => rmSync(target, { recursive: true, force: true }));
    execFileSync('git', ['clone', '-q', '--depth', '1', pathToFileURL(folder).href, target], { stdio: 'pipe' });
    return target;
  };
  assert.match(checkSource(clone()).errors.join(), /full history/);
  rmSync(join(folder, 'privacy'), { recursive: true });
  commit({});
  assert.match(checkSource(clone()).errors.join(), /full history/);
});

test('the workflow checks out the full history', () => {
  assert.match(readFileSync(join(root, '.github/workflows/check.yml'), 'utf8'), /^ +fetch-depth: 0$/m);
});

test('refuses a single leftover sentence of filler', (t) => {
  for (const sentence of [
    'Consectetur adipiscing elit.',
    'Excepteur sint occaecat cupidatat.',
    'Duis aute irure dolor.',
    'Ut enim ad minim veniam.',
    'Sed do eiusmod tempor.',
  ]) {
    assert.match(checkSource(site(t, { 'privacy/index.md': policy(sentence) })).errors.join(), /filler text/, sentence);
    assert.match(checkBuilt(built(t, { 'privacy/index.html': `${PAGE}<p>${sentence}</p>` }), site(t)).join(), /test page/, sentence);
  }
});

test('refuses filler text or test_page on every other published page', (t) => {
  for (const [file, content] of [
    ['about/index.md', 'Lorem ipsum dolor sit amet.'],
    ['about/index.md', '---\ntest_page: true\n---\nText.'],
    ['_config.yml', `${GOOD['_config.yml']}defaults:\n  - values:\n      test_page: true\n`],
    ['_layouts/default.html', `${GOOD['_layouts/default.html']}<p>consectetur</p>`],
    ['app/versions.json', '{"schema": 1, "android": {"message": "Dolor sit amet"}}'],
  ]) {
    assert.match(checkSource(site(t, { [file]: content })).errors.join(), /filler text/, `${file} ${content}`);
  }
});

test('does not take ordinary text for filler', (t) => {
  const text = 'We do not sell data in the EU, et cetera. Ask us via a non profit ad, id or magna.';
  assert.deepEqual(checkSource(site(t, { 'privacy/index.md': policy(text), 'README.md': 'Lorem ipsum is filler.' })).errors, []);
});

const BUILT_TEST = `${NOINDEX}${PAGE}<p><strong>This is a test page. It is not the privacy policy.</strong></p>`;

test('checks the built test page', (t) => {
  const source = testSite(t);
  assert.deepEqual(checkBuilt(built(t, { 'privacy/index.html': BUILT_TEST }), source), []);
  assert.match(checkBuilt(built(t), source).join(), /out of search engines.*test page/);
  for (const page of [`${NOINDEX}${PAGE}`, `${PAGE}<p>Lorem ipsum</p>`, BUILT_TEST]) {
    assert.match(checkBuilt(built(t, { 'privacy/index.html': page }), site(t)).join(), /parts of the test page/, page);
  }
});

test('accepts a good build', (t) => {
  assert.deepEqual(checkBuilt(built(t), site(t)), []);
});

test('refuses a bad build', (t) => {
  const source = site(t);
  for (const [changes, expected] of [
    [{ 'app/versions.json': '{"schema":1}' }, /changed during the build/],
    [{ 'app/versions.json': null }, /not in the built site/],
    [{ 'privacy/index.html': null }, /index\.html is not/],
    [{ 'README.md': 'x' }, /must not be published/],
    [{ 'tools/check-site.mjs': 'x' }, /must not be published/],
    [{ 'privacy/index.html': `${PAGE}{{ site.title }}` }, /template code/],
    [{ 'privacy/index.html': `${PAGE}<script></script>` }, /loads something/],
    [{ 'privacy/index.html': 'Trail Notes' }, /layout/],
    [{ 'privacy/index.html': PAGE.replace('Trail Notes', 'Other') }, /show the name/],
    [{ 'privacy/index.html': '' }, /main heading and the text/],
    [{ 'privacy/index.html': '<title>Trail Notes</title><meta name="viewport"><main></main>' }, /main heading and the text/],
    [{ 'privacy/index.html': `<meta name="viewport"><main><h1>Trail Notes</h1><h2>${TEXT}</h2></main>` }, /main heading and the text/],
    [{ 'privacy/index.html': `<meta name="viewport"><main><p>Trail Notes ${TEXT}</p></main>` }, /main heading and the text/],
  ]) assert.match(checkBuilt(built(t, changes), source).join(), expected, JSON.stringify(changes));
});

test('proves that another name replaces the old one', (t) => {
  const source = site(t);
  const copy = join(source, '_renamed');
  renameCopy(source, 'Another Name', copy);
  assert.equal(readName(copy), 'Another Name');
  assert.equal(readName(source), 'Trail Notes');
  const page = PAGE.replace('Trail Notes', 'Another Name');
  assert.deepEqual(checkBuilt(built(t, { 'privacy/index.html': page }), copy, 'Trail Notes'), []);
  const output = built(t, { 'privacy/index.html': page });
  const cli = run(source, '--built', output, '--source', '_renamed', '--without-name-of', '.');
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(checkBuilt(built(t, { 'privacy/index.html': `${page} Trail Notes` }), copy, 'Trail Notes').join(), /old name/);
});

test('the real files have nothing to refuse besides open placeholders', () => {
  assert.deepEqual(checkSource(root).errors, []);
});

test('the real layout loads nothing', () => {
  assert.doesNotMatch(readFileSync(join(root, '_layouts/default.html'), 'utf8'), /<script|<iframe|<img|@import|url\(|https?:/i);
});
