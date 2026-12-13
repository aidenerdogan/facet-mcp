import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadTools, executeHTTP } from '../dist/index.js';
import { readPolicy } from '../dist/author.js';

const dir = fileURLToPath(new URL('../examples/catalog/', import.meta.url));
const fixture = name => readFileSync(join(dir, 'fixtures', name + '.json'), 'utf8');
const inputs = JSON.parse(fixture('inputs'));
const manifest = readPolicy(dir);
const policies = JSON.parse(manifest).tools;
const cores = loadTools(manifest);
const expected = {
  pypi_release: [
    'https://pypi.org/pypi/httpx/0.28.1/json',
    { name: 'httpx', version: '0.28.1', python: '>=3.8', yanked: false }
  ],
  npm_latest: [
    'https://registry.npmjs.org/typescript/latest',
    { name: 'typescript', version: '5.7.0', tarball: 'https://example.org/compiler.tgz' }
  ],
  npm_downloads: [
    'https://api.npmjs.org/downloads/point/last-week/express',
    { name: 'express', downloads: 1250000, start: '2026-01-05', end: '2026-01-11' }
  ],
  npm_search: [
    'https://registry.npmjs.org/-/v1/search?size=3&text=markdown%20parser',
    [{ name: 'markdown-demo', version: '1.0.2', url: 'https://example.org/markdown-demo' }]
  ],
  place_search: [
    'https://geocoding-api.open-meteo.com/v1/search?count=3&name=Berlin',
    [{ id: 2950159, name: 'Berlin', country: 'DE', timezone: 'Europe/Berlin' }]
  ],
  postal_places: [
    'https://api.zippopotam.us/us/90210',
    [{ name: 'Beverly Hills', state: 'California', abbreviation: 'CA' }]
  ],
  holiday_calendar: [
    'https://nagerholidays.com/api/v4/Holidays/AT/2026',
    [{ date: '2026-01-01', name: 'New Year', national: true }]
  ],
  berlin_conditions: [
    'https://api.open-meteo.com/v1/forecast?latitude=52.52&longitude=13.41&current=weather_code,is_day',
    { time: '2026-01-01T15:00', code: 3, daylight: 0 }
  ],
  gitlab_project: [
    'https://gitlab.com/api/v4/projects/278964',
    { path: 'gitlab-org/gitlab', visibility: 'public', lastActivity: '2026-01-01T12:00:00Z' }
  ],
  gitlab_issues: [
    'https://gitlab.com/api/v4/projects/278964/issues?per_page=3',
    [{ issue: 13, title: 'Check audit log', state: 'opened', url: 'https://example.org/issues/13' }]
  ],
  github_status: [
    'https://www.githubstatus.com/api/v2/status.json',
    { indicator: 'none', message: 'All systems operational', updated: '2026-01-01T15:00:00Z' }
  ],
  cloudflare_incidents: [
    'https://www.cloudflarestatus.com/api/v2/incidents/unresolved.json',
    [{ name: 'Elevated latency', status: 'monitoring', impact: 'minor', link: 'https://example.org/incident' }]
  ],
  book_search: [
    'https://openlibrary.org/search.json?limit=3&q=pride%20and%20prejudice',
    [{ key: '/works/OL1W', title: 'Pride and Prejudice', editions: 38 }]
  ],
  journal_info: [
    'https://api.crossref.org/journals/0028-0836',
    { title: 'Sample journal', publisher: 'Example Press', dois: 782 }
  ],
  artwork_info: [
    'https://api.artic.edu/api/v1/artworks/27992',
    { title: 'Winter landscape', artist: null, date: '1880', publicDomain: true }
  ],
  tv_show: [
    'https://api.tvmaze.com/shows/82',
    { title: 'Example show', status: 'Ended', premiered: '2016-01-01', url: 'https://example.org/show/82' }
  ],
  github_repo: [
    'https://api.github.com/repos/nodejs/node',
    { branch: 'main', archived: false, stars: 321, forks: 10 }
  ],
  github_release: [
    'https://api.github.com/repos/cli/cli/releases/latest',
    { tag: 'v2.0.1', published: '2026-01-01T09:00:00Z', url: 'https://example.org/v2.0.1' }
  ],
  github_pulls: [
    'https://api.github.com/repos/github/docs/pulls?page=1&per_page=3',
    [{ number: 4, title: 'Fix broken links', url: 'https://example.org/pulls/4' }]
  ],
  github_runs: [
    'https://api.github.com/repos/cli/cli/actions/runs?per_page=3',
    [{ run: 12345678901, status: 'in_progress', conclusion: null, url: 'https://example.org/runs/12345678901' }]
  ]
};

test('catalog is one credential-free directory with exactly 20 uniquely named tools and fixtures', () => {
  const names = cores.map(core => core.describeTool().name);
  assert.equal(names.length, 20);
  assert.equal(new Set(names).size, 20);
  assert.deepEqual(names, Object.keys(inputs));
  assert.deepEqual(names, Object.keys(expected));
  assert.deepEqual(readdirSync(join(dir, 'fixtures')).sort(), [...names, 'inputs'].map(k => k + '.json').sort());
});

for (const [i, core] of cores.entries()) {
  const { name, view } = policies[i];
  test('catalog request and disclosure for ' + name, async () => {
    const [url, projection] = expected[name];
    const input = JSON.stringify(inputs[name]);
    const raw = fixture(name);
    assert.match(raw, /EXCLUDED/);
    let calls = 0;
    const transport = async (actual, options) => {
      calls++;
      assert.equal(actual, url);
      assert.equal(options.method, 'GET');
      assert.equal(options.redirect, 'error');
      assert.deepEqual(options.headers, { Accept: 'application/json' });
      return { status: 200, text: async () => raw };
    };
    const result = await executeHTTP(core, input, transport);
    assert.equal(result.isError, false);
    assert.equal(result.content.length, 1);
    const text = result.content[0].text;
    assert.deepEqual(JSON.parse(text), projection);
    assert.ok(Buffer.byteLength(text) <= view.maxBytes);
    assert.doesNotMatch(JSON.stringify(result), /EXCLUDED/);

    const invalid = JSON.stringify({ ...inputs[name], undeclared: 'EXCLUDED' });
    assert.equal((await executeHTTP(core, invalid, transport)).content[0].text, '{"error":"INVALID_INPUT"}');
    assert.equal(calls, 1);

    const body = JSON.parse(raw);
    const selected = (record, pointer) => pointer === '' ? record :
      pointer.slice(1).split('/').reduce((obj, key) => obj[key], record);
    const rows = view.list ? selected(body, view.list.pointer) : [body];
    const first = Object.values(view.fields)[0];
    const tokens = first.pointer.slice(1).split('/');
    const key = tokens.pop();
    const parent = tokens.reduce((obj, part) => obj[part], rows[0]);
    parent[key] = { secret: 'EXCLUDED' };
    assert.equal(core.execute(input, JSON.stringify(body)).content[0].text, '{"error":"VIEW_MISMATCH"}');
  });
}

test('catalog live verification is disabled by default', () => {
  const child = spawnSync(process.execPath, [
    '--import', new URL('./fixtures/forbid-fetch.mjs', import.meta.url).href,
    fileURLToPath(new URL('../acceptance/catalog.mjs', import.meta.url))
  ], { env: {}, encoding: 'utf8', timeout: 5000 });
  assert.equal(child.status, 1);
  assert.equal(child.stdout, '');
  assert.equal(child.stderr, 'Live checks require FACETSIEVE_LIVE_ACCEPT=1\n');
});

test('opt-in verifier reports only names, counts and fixed failures with injected responses', () => {
  const url = new URL('../acceptance/catalog.mjs', import.meta.url).href;
  const responses = Object.keys(inputs).map(name => name === 'cloudflare_incidents'
    ? '{"incidents":[]}' : name === 'npm_latest' ? '{"secret":"EXCLUDED"}' : fixture(name));
  // A separate process exercises the actual entry point with fetch fully replaced.
  const program = [
    'const bodies = ' + JSON.stringify(responses) + ';',
    'globalThis.fetch = async () => new Response(bodies.shift());',
    'await import(' + JSON.stringify(url) + ');',
    'if (bodies.length) throw new Error();'
  ].join('\n');
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', program], {
    env: { FACETSIEVE_LIVE_ACCEPT: '1' }, encoding: 'utf8', timeout: 5000
  });
  assert.equal(child.status, 1);
  assert.equal(child.stderr, '');
  const checks = Object.keys(inputs).map(name => name === 'npm_latest'
    ? { name, error: 'VIEW_MISMATCH' } : { name, rows: name === 'cloudflare_incidents' ? 0 : 1 });
  assert.deepEqual(JSON.parse(child.stdout), { total: 20, passed: 19, failed: 1, checks });
});
