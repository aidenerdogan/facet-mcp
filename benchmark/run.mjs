// Public, unauthenticated examples only. Never print or persist response fields.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { getEncoding } from 'js-tiktoken';
import { loadTools, executeHTTP } from '../dist/index.js';
import { nativeFetchTransport } from '../dist/runtime.js';

const encoding = getEncoding('o200k_base');
const tokens = text => encoding.encode(text, [], []).length;
const cases = [
  ['github', 'issue_summary', {number: 45334}, r => ({
    author: r.user.login, state: r.state, title: r.title, url: r.html_url
  })],
  ['github', 'open_pulls', {count: 5}, rows => rows.map(r => ({
    author: r.user.login, number: r.number, title: r.title
  }))],
  ['gitlab', 'project_summary', {id: 278964}, r => ({
    description: r.description, name: r.name, namespace: r.namespace.full_path, visibility: r.visibility
  })],
  ['pypi', 'package_version', {project: 'httpx'}, r => ({
    name: r.info.name, version: r.info.version
  })]
];
const measurements = [];
for (const [provider, tool, args, manual] of cases) {
  const path = new URL('../examples/' + provider + '.json', import.meta.url);
  const core = loadTools(readFileSync(path, 'utf8')).find(c => c.describeTool().name === tool);
  const input = JSON.stringify(args);
  const request = core.buildRequest(input);
  if (!request.url || request.headers.Authorization) throw new Error('Expected public example');
  let raw;
  const result = await executeHTTP(core, input, async (url, options) => {
    const response = await nativeFetchTransport(url, options);
    return {...response, async text() { raw = await response.text(); return raw; }};
  });
  if (result.isError) throw new Error(tool + ' ' + result.content[0].text);
  const record = JSON.parse(raw);
  const compact = JSON.stringify(record);
  const projected = result.content[0].text;
  if (JSON.stringify(manual(record)) !== projected) throw new Error(tool + ' projection mismatch');
  measurements.push({
    provider, tool, url: request.url, records: Array.isArray(record) ? record.length : 1,
    compactSHA256: createHash('sha256').update(compact).digest('hex'),
    rawBytes: Buffer.byteLength(compact), projectedBytes: Buffer.byteLength(projected),
    rawTokens: tokens(compact), projectedTokens: tokens(projected), handwrittenIdentical: true
  });
}
console.log(JSON.stringify({
  measuredAt: new Date().toISOString(), node: process.version,
  encoding: 'o200k_base', tokenizer: 'js-tiktoken@1.0.21', measurements
}, null, 2));
