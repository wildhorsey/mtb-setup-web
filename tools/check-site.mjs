// Checks the site before it can be published. Node only, no packages.
//   node tools/check-site.mjs                      every rule
//   node tools/check-site.mjs --draft              lists open placeholders without failing on them
//   node tools/check-site.mjs --rename NAME DIR    copies the site to DIR under another name
//   node tools/check-site.mjs --built DIR [--source DIR] [--without-name-of DIR]
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSIONS = 'app/versions.json';
const POLICY = 'privacy/index.md';
const LAYOUT = '_layouts/default.html';
const MAX_BYTES = 10 * 1024;
const MAX_MESSAGE = 200;
// The largest number the app can hold in one part of a version.
const MAX_PART = 2147483647;
const SKIPPED = new Set(['.git', '_site', '_renamed', '_renamed_site']);
// The least text, without headings, that can pass for a policy.
const MIN_POLICY_TEXT = 200;
// An open placeholder, also with the usual typing errors.
const MARKERS = [
  /\[[\s*_\\]*(?:owner|todo)(?![a-z])[^\]]*\]?/gi,
  /(?<![A-Za-z])(?:OWNER|TODO)(?![A-Za-z])[^\])\n]*/g,
  /(?<![a-z])(?:owner|todo)[\s*_]*\d+[\s*_]*:[^\])\n]*/gi,
  /\(\s*(?:owner|todo)\s*:[^)\n]*/gi,
];

// The one page that may stand at the policy's address without being a policy. It is accepted only when it is
// exactly this header and notice followed by filler words, so that no policy, finished or not, can pass as it.
const TEST_PAGE_START = [
  '---', 'layout: default', 'title: Test page', 'test_page: true', '---',
  '# Test page', '',
  '**This is a test page. It is not the privacy policy.**', '',
].join('\n');
const TEST_NOTICE = 'This is a test page. It is not the privacy policy.';
const NOINDEX = '<meta name="robots" content="noindex">';
const NOINDEX_LINE = `{% if page.test_page %}${NOINDEX}{% endif %}`;
const FILLER_WORDS = new Set((
  'ad adipiscing aliqua aliquip amet anim aute cillum commodo consectetur consequat culpa cupidatat deserunt do dolor '
  + 'dolore duis ea eiusmod elit enim esse est et eu ex excepteur exercitation fugiat id in incididunt ipsum irure '
  + 'labore laboris laborum lorem magna minim mollit nisi non nostrud nulla occaecat officia pariatur proident qui quis '
  + 'reprehenderit sed sint sit sunt tempor ullamco ut velit veniam voluptate'
).split(' '));
// Filler words that are also used in ordinary English, so that one of them alone proves nothing.
const ORDINARY_WORDS = new Set(['ad', 'anim', 'culpa', 'do', 'ea', 'est', 'et', 'eu', 'ex', 'id', 'in', 'magna',
  'minim', 'non', 'qui', 'quis', 'sit', 'sunt', 'ut']);
// Any other one of these words is a leftover of the test page.
const FILLER = new RegExp(`\\b(?:${[...FILLER_WORDS].filter((word) => !ORDINARY_WORDS.has(word)).join('|')})\\b`, 'i');
// Also indented, where _config.yml could give every page the mark.
const TEST_MARK = /\btest_page\s*:/;

const NEEDS_HISTORY = `the full history is needed to check ${POLICY}: this copy is shallow`;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Names written twice in one object. Expects text that is already known to be valid JSON. */
function repeatedKeys(text) {
  const repeated = [];
  const open = [];
  for (const [token, string, colon] of text.matchAll(/("(?:[^"\\]|\\.)*")(\s*:)?|[{}[\]]/g)) {
    if (token === '{' || token === '[') open.push(new Set());
    else if (token === '}' || token === ']') open.pop();
    else if (colon) {
      const key = JSON.parse(string);
      if (open.at(-1).has(key)) repeated.push(key);
      open.at(-1).add(key);
    }
  }
  return repeated;
}

function compareVersions(left, right) {
  const [a, b] = [left, right].map((version) => version.split('.').map(Number));
  for (let i = 0; i < 3; i += 1) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

/** Problems in the version file, given as bytes. The format is in docs/designs/app-updates.md, section 4. */
export function checkVersions(bytes) {
  if (bytes.length > MAX_BYTES) return [`the file is larger than ${MAX_BYTES} bytes`];
  let text;
  let data;
  try {
    // ignoreBOM keeps a byte-order mark in the text, so that it is refused as unreadable.
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    data = JSON.parse(text);
  } catch {
    return ['the file is not readable JSON (UTF-8 without a byte-order mark)'];
  }
  if (!isObject(data)) return ['the file must hold an object'];

  const errors = repeatedKeys(text).map((key) => `the field "${key}" is written twice`);
  if (data.schema !== 1) errors.push('"schema" must be the number 1');
  for (const key of Object.keys(data)) {
    if (!['schema', 'android', 'ios'].includes(key)) errors.push(`unknown field "${key}"`);
  }
  for (const platform of ['android', 'ios']) {
    if (!(platform in data)) continue;
    const limits = data[platform];
    if (!isObject(limits)) {
      errors.push(`"${platform}" must be an object`);
      continue;
    }
    const valid = {};
    for (const [key, value] of Object.entries(limits)) {
      const field = `"${platform}.${key}"`;
      if (key === 'message') {
        if (typeof value !== 'string') errors.push(`${field} must be text`);
        else if (value.length > MAX_MESSAGE) errors.push(`${field} is longer than ${MAX_MESSAGE} characters`);
      } else if (key !== 'minimum' && key !== 'recommended') {
        errors.push(`unknown field ${field}`);
      } else if (value !== '') {
        const isVersion = typeof value === 'string' && /^\d+(\.\d+){0,2}$/.test(value)
          && value.split('.').every((part) => Number(part) <= MAX_PART);
        if (isVersion) valid[key] = value;
        else errors.push(`${field} must be empty or a version such as "1.2.0"`);
      }
    }
    if (valid.minimum && valid.recommended && compareVersions(valid.recommended, valid.minimum) < 0) {
      errors.push(`"${platform}.recommended" is below "${platform}.minimum"`);
    }
  }
  return errors;
}

/** The name of the app from _config.yml, or null when it is not set exactly once. */
export function readName(root) {
  const path = join(root, '_config.yml');
  if (!existsSync(path)) return null;
  const lines = [...readFileSync(path, 'utf8').matchAll(/^title:[ \t]*(.*?)[ \t\r]*$/gm)];
  if (lines.length !== 1) return null;
  return lines[0][1].replace(/^(["'])(.*)\1$/, '$2').trim() || null;
}

/** Finds the name however its words are joined. Addresses of the repositories are not the name. */
export function containsName(text, name) {
  const words = name.split(/[\s_-]+/).filter(Boolean).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const withoutAddresses = text.replace(/wildhorsey(?:\.github\.io)?\/[\w.-]+/g, '');
  return new RegExp(words.join('(?:[\\s_-]|&nbsp;|%20)*'), 'i').test(withoutAddresses);
}

function listFiles(root, folder = root) {
  return readdirSync(folder).flatMap((entry) => {
    if (SKIPPED.has(entry)) return [];
    const path = join(folder, entry);
    if (lstatSync(path).isDirectory()) return listFiles(root, path);
    return [relative(root, path).split(sep).join('/')];
  });
}

export function isTestPage(text) {
  const page = text.replace(/\r/g, '');
  if (!page.startsWith(TEST_PAGE_START)) return false;
  return page.slice(TEST_PAGE_START.length).split('\n').every((line) => line === ''
    || (/^(?:## )?[A-Za-z][A-Za-z ,.]*$/.test(line)
      && line.toLowerCase().match(/[a-z]+/g).every((word) => FILLER_WORDS.has(word))));
}

/** The commits of the current branch that changed the policy's address. */
function policyHistory(root) {
  if (!existsSync(join(root, '.git'))) return [];
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  // A repository without commits has no history to read.
  if (git('rev-parse', '--verify', '--quiet', 'HEAD').status === 1) return [];
  // A shallow copy lacks earlier commits, so it cannot show that there never was a policy.
  if (git('rev-parse', '--is-shallow-repository').stdout.trim() !== 'false') return null;
  // Every commit that changed the file, also on the branches that merges would otherwise hide.
  const log = git('log', '--full-history', '--format=%H', 'HEAD', '--', POLICY);
  if (log.status !== 0) throw new Error(`cannot read the history: ${log.stderr}`);
  return log.stdout.split('\n').filter(Boolean).map((commit) => {
    const shown = git('show', `${commit}:${POLICY}`);
    // A commit that removed the file has no content to show.
    return shown.status === 0 ? shown.stdout : null;
  });
}

/** The markers in a text, each counted once. */
function findMarkers(text) {
  const found = MARKERS.flatMap((pattern) => [...text.matchAll(pattern)]).sort((a, b) => a.index - b.index);
  let end = 0;
  return found.filter((match) => {
    if (match.index < end) return false;
    end = match.index + match[0].length;
    return true;
  });
}

/** Whether text without headings is long enough to be a policy. Tags and comments do not count. */
const hasText = (body) => body.replace(/<!--[\s\S]*?-->|<[^>]*>/g, '').replace(/\s+/g, ' ').trim().length >= MIN_POLICY_TEXT;

function isPolicySource(text) {
  const body = text.replace(/\r/g, '').replace(/^---\n[\s\S]*?\n---(\n|$)/, '').replace(/<!--[\s\S]*?-->/g, '');
  return /^# \S/m.test(body) && hasText(body.replace(/^#{1,6} .*$/gm, ''));
}

function isPolicyPage(page) {
  const main = /<main>([\s\S]*)<\/main>/.exec(page)?.[1] ?? '';
  return /<h1[\s>]/.test(main) && hasText(main.replace(/<h([1-6])[\s>][\s\S]*?<\/h\1>/g, ''));
}

/** The limits the version file sets, one line each, so that a reviewer sees them. */
function listLimits(bytes) {
  let data;
  try {
    data = JSON.parse(bytes.toString('utf8'));
  } catch {
    return [];
  }
  return ['android', 'ios'].flatMap((platform) => Object.entries(isObject(data?.[platform]) ? data[platform] : {})
    .filter(([, value]) => value !== '')
    .map(([key, value]) => `${platform}.${key} ${JSON.stringify(value)}`));
}

/** Checks the source files. Placeholders are returned apart from errors, so that --draft can allow them. */
export function checkSource(root) {
  const errors = [];
  const placeholders = [];
  const notes = [];
  let limits = [];
  const files = listFiles(root);

  for (const required of ['_config.yml', LAYOUT, VERSIONS]) {
    if (!files.includes(required)) errors.push(`${required} is missing`);
  }
  if (files.includes(VERSIONS)) {
    const bytes = readFileSync(join(root, VERSIONS));
    errors.push(...checkVersions(bytes).map((error) => `${VERSIONS}: ${error}`));
    limits = listLimits(bytes);
  }

  const name = readName(root);
  if (!name) errors.push('_config.yml must set "title" exactly once');

  for (const file of files) {
    if (lstatSync(join(root, file)).isSymbolicLink()) {
      errors.push(`${file}: links to other files are not allowed`);
      continue;
    }
    const text = readFileSync(join(root, file), 'utf8');
    if (name && file !== '_config.yml' && (containsName(text, name) || containsName(file, name))) {
      errors.push(`${file}: the name of the app belongs in _config.yml only`);
    }
    // README and tools are not published, and they have to be able to talk about the marker.
    if (file === 'README.md' || file.startsWith('tools/')) continue;
    if ((TEST_MARK.test(text) || FILLER.test(text)) && !(file === POLICY && isTestPage(text))) {
      errors.push(`${file} has filler text or "test_page", but is not exactly the test page`);
    }
    for (const match of findMarkers(text)) {
      const line = text.slice(0, match.index).split('\n').length;
      placeholders.push(`${file}:${line} ${match[0].replace(/\s+/g, ' ')}`);
    }
  }

  if (!files.includes(POLICY)) {
    const history = policyHistory(root);
    if (history === null) errors.push(NEEDS_HISTORY);
    else if (history.length > 0) errors.push(`${POLICY} was removed, and the app links to it`);
    else notes.push('there is no privacy policy yet');
  } else {
    const text = readFileSync(join(root, POLICY), 'utf8');
    if (!isPolicySource(text)) errors.push(`${POLICY} needs its main heading and the text of the policy`);
    if (isTestPage(text)) {
      notes.push(`${POLICY} is the test page. There is no privacy policy yet`);
      if (files.includes(LAYOUT) && !readFileSync(join(root, LAYOUT), 'utf8').includes(NOINDEX_LINE)) {
        errors.push(`${LAYOUT} must keep the test page out of search engines`);
      }
      const history = policyHistory(root);
      if (history === null) errors.push(NEEDS_HISTORY);
      else if (history.some((earlier) => earlier !== null && !isTestPage(earlier))) {
        errors.push(`${POLICY}: the test page cannot replace a policy`);
      }
    }
  }
  return { errors, placeholders, notes, limits };
}

/** Checks what Jekyll built from "source". */
export function checkBuilt(built, source, oldName) {
  const errors = [];
  if (!existsSync(built)) return [`${built} does not exist`];
  const files = listFiles(built);
  const name = readName(source);

  if (!files.includes(VERSIONS)) errors.push(`${VERSIONS} is not in the built site`);
  else if (!readFileSync(join(built, VERSIONS)).equals(readFileSync(join(source, VERSIONS)))) {
    errors.push(`${VERSIONS} changed during the build`);
  }
  for (const file of files) {
    if (/^(README|tools\/|_config|_layouts\/)/i.test(file) || file === 'CODEOWNERS') errors.push(`${file} must not be published`);
    if (oldName && containsName(readFileSync(join(built, file), 'utf8'), oldName)) errors.push(`${file} still has the old name`);
  }
  if (existsSync(join(source, POLICY))) {
    if (!files.includes('privacy/index.html')) errors.push('privacy/index.html is not in the built site');
    else {
      const page = readFileSync(join(built, 'privacy/index.html'), 'utf8');
      if (!name || !page.includes(name)) errors.push('privacy/index.html does not show the name');
      if (!isPolicyPage(page)) errors.push('privacy/index.html needs its main heading and the text of the policy');
      if (!page.includes('name="viewport"')) errors.push('privacy/index.html does not use the site layout');
      if (isTestPage(readFileSync(join(source, POLICY), 'utf8'))) {
        if (!page.includes(NOINDEX)) errors.push('privacy/index.html must keep the test page out of search engines');
        if (!page.includes(TEST_NOTICE)) errors.push('privacy/index.html does not say that it is a test page');
      } else if (page.includes(NOINDEX) || page.includes(TEST_NOTICE) || FILLER.test(page)) {
        errors.push('privacy/index.html has parts of the test page');
      }
      if (/\{\{|\{%/.test(page)) errors.push('privacy/index.html has template code left');
      if (/<script|<iframe|<img|@import|url\(|rel="stylesheet"/i.test(page)) {
        errors.push('privacy/index.html loads something besides the page');
      }
    }
  }
  return errors;
}

/** Copies the site and gives the copy another name. */
export function renameCopy(root, name, target) {
  const skipped = new Set([...SKIPPED, basename(target)]);
  for (const entry of readdirSync(root)) {
    if (!skipped.has(entry)) cpSync(join(root, entry), join(target, entry), { recursive: true });
  }
  const config = join(target, '_config.yml');
  writeFileSync(config, readFileSync(config, 'utf8').replace(/^title:.*$/m, () => `title: ${name}`));
}

function main(args) {
  const report = (errors) => errors.forEach((error) => console.error(`REFUSED  ${error}`));
  const [command, ...rest] = args;

  if (command === '--rename' && rest.length === 2) {
    renameCopy('.', rest[0], rest[1]);
    return 0;
  }
  if (command === '--built' && rest.length % 2 === 1) {
    const options = { '--source': '.', '--without-name-of': null };
    for (let i = 1; i < rest.length; i += 2) {
      if (!(rest[i] in options)) return usage();
      options[rest[i]] = rest[i + 1];
    }
    const old = options['--without-name-of'];
    const errors = checkBuilt(rest[0], options['--source'], old && readName(old));
    report(errors);
    if (errors.length === 0) console.log(`The built site in ${rest[0]} passed.`);
    return errors.length === 0 ? 0 : 1;
  }
  if (rest.length > 0 || (command !== undefined && command !== '--draft')) return usage();

  const draft = command === '--draft';
  const { errors, placeholders, notes, limits } = checkSource('.');
  notes.forEach((note) => console.log(`NOTE     ${note}`));
  if (limits.length === 0) console.log('NOTE     the version file sets no limit');
  limits.forEach((limit) => console.log(`LIMIT    ${limit}`));
  report(errors);
  placeholders.forEach((placeholder) => (draft ? console.log : console.error)(`OPEN     ${placeholder}`));
  if (errors.length > 0 || (!draft && placeholders.length > 0)) {
    console.error(`Failed: ${errors.length} refused, ${placeholders.length} open placeholders.`);
    return 1;
  }
  console.log(draft
    ? `Draft passed with ${placeholders.length} open placeholders. This is not ready to publish.`
    : 'The site passed.');
  return 0;
}

function usage() {
  console.error('Usage: check-site.mjs [--draft] | --rename NAME DIR | --built DIR [--source DIR] [--without-name-of DIR]');
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
