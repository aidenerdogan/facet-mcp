// Deterministic, entirely local comparisons with an independently specified
// order-summary view. The credentials, orders, names and endpoints are synthetic.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {contentBytes, executeHTTP, loadManifest} from '../dist/index.js';

const encode = JSON.stringify;
const bytes = value => Buffer.byteLength(encode(value));
const decimals = ['0.0100', '-0', '9007199254740993.7000', '-1.01e-002', '1E+004',
  '0.123456789012345678901234567890', '9e-400', '7'.repeat(128)];
const profiles = ['Ångström', '東京', 'e\u0301', 'A "quote"\n', '🧑‍💻', '𝄞', 'one\\two', 'A\tB'];
const pathPairs = [['west/retail', 'west%2Fretail'], ['east #', 'east%20%23'], ['A+B', 'A%2BB'], ['北', '%E5%8C%97']];

function scenario(variant, mode) {
  const id = variant + '/' + mode;
  const [tenant, segment] = pathPairs[variant % pathPairs.length];
  const quantity = variant + 1;
  const apiKey = 'fixture-only.' + variant + '==';
  const environment = {FIXTURE_KEY: apiKey};
  const account = {pointer:'/client/info', type:'object', nullable:true, fields:{
    zone:{pointer:'/region', type:'string', enum:['EU','APAC']},
    label:{pointer:'/public~1name', type:'string', optional:true, nullable:true}
  }};
  const lines = {pointer:'/entries', type:'list', maxItems:2, fields:{
    quantity:{pointer:'/units', type:'integer'}, price:{pointer:'/amount', type:'decimal'}
  }};
  const request = {
    method:'GET', url:'https://orders.example.invalid/stores/{tenant}', apiKeyEnv:'FIXTURE_KEY',
    query:{limit:'{count}'}, pagination:{pageKey:'batch', hasMore:'/meta/more~0pages', maxPages:2}
  };
  const view = {
    fields:{lines, id:'/order', account}, list:{pointer:'/data/items', maxItems:2},
    maxBytes:8192, structured:variant % 2 === 0
  };
  const manifest = {
    facetVersion:'1.1', name:'orders', description:'Read public order summaries',
    inputSchema:{type:'object', properties:{
      tenant:{type:'string', minLength:1, maxLength:32}, count:{type:'integer', minimum:1, maximum:5}
    }, required:['tenant','count'], additionalProperties:false},
    request, view
  };
  // Compose source and expected views separately. Preserve JSON number text
  // without any decimal conversion by the fixture generator.
  function order(i) {
    const n = variant + i;
    const price = decimals[n % decimals.length];
    const zone = n % 2 ? 'EU' : 'APAC';
    const label = n % 3 === 0 ? undefined : n % 3 === 1 ? null : profiles[n % profiles.length];
    const orderId = 10000 + n;
    const source = {
      order:orderId, notes:'UNSELECTED', client:{info:{'public/name':label, region:zone, email:'UNSELECTED'}},
      entries:[{units:quantity, amount:n % 4 < 2 ? JSON.rawJSON(price) : price, warehouse:'UNSELECTED'},
        {units:1, amount:JSON.rawJSON('0.10')}]
    };
    const expected = {
      account:{...(label === undefined ? {} : {label}), zone},
      id:orderId, lines:[{price, quantity}, {price:'0.10', quantity:1}]
    };
    return {source, expected};
  }
  const a = order(0), b = order(1);
  const page = (more, ...items) => ({meta:{'more~pages':more}, data:{items}});
  let sources = [page(true, a.source), page(false, b.source)];
  let selected = [a.expected, b.expected];
  let args = {tenant, count:2};
  let code, pages;
  const expectedBytes = () => bytes(selected) +
    (view.structured ? bytes(view.list ? {items:selected} : selected) : 0);
  switch (mode) {
    case 0: break;
    case 1:
      sources = [page(true), page(false, a.source, b.source)];
      break;
    case 2:
      delete request.pagination;
      delete request.apiKeyEnv;
      request.bearerTokenEnv = 'FIXTURE_KEY';
      sources = [page(false, a.source, b.source)];
      break;
    case 3:
      delete request.pagination;
      delete request.apiKeyEnv;
      delete view.list;
      sources = [a.source];
      selected = a.expected;
      break;
    case 4:
      a.source.client.info = null;
      a.expected.account = null;
      b.source.entries = [];
      b.expected.lines = [];
      break;
    case 5: case 6:
      b.source.client.info['public/name'] = '東京'.repeat(40);
      b.expected.account = {label:'東京'.repeat(40), zone:b.expected.account.zone};
      view.maxBytes = expectedBytes() - (mode === 6 ? 1 : 0);
      if (mode === 6) code = 'OUTPUT_TOO_LARGE';
      break;
    case 7: case 8:
      lines.maxBytes = Math.max(bytes(a.expected.lines), bytes(b.expected.lines)) - (mode === 8 ? 1 : 0);
      if (mode === 8) code = 'OUTPUT_TOO_LARGE';
      break;
    case 9: view.list.maxItems = 1; code = 'VIEW_MISMATCH'; break;
    case 10: sources[1].meta['more~pages'] = true; code = 'VIEW_MISMATCH'; break;
    case 11: sources.pop(); code = 'VIEW_MISMATCH'; break;
    case 12: sources.push(page(false)); code = 'VIEW_MISMATCH'; break;
    case 13: sources[1].meta['more~pages'] = variant % 2 ? 0 : undefined; code = 'VIEW_MISMATCH'; break;
    case 14: b.source.entries.push(b.source.entries[0]); code = 'VIEW_MISMATCH'; break;
    case 15:
      b.source.entries[1].amount = ['01', '1.2 ', ' +1', '1'.repeat(129)][variant % 4];
      code = 'VIEW_MISMATCH';
      break;
    case 16: b.source.client = null; code = 'VIEW_MISMATCH'; break;
    case 17: delete b.source.client.info.region; code = 'VIEW_MISMATCH'; break;
    case 18: pages = [encode(sources[0]), '{']; code = 'INVALID_RESPONSE'; break;
    case 19: pages = ['{"data":{},"\\u0064ata":{}}']; code = 'INVALID_RESPONSE'; break;
    case 20: pages = ['{"unselected":1e400}']; code = 'INVALID_RESPONSE'; break;
    case 21: args.batch = 3; pages = ['{']; code = 'INVALID_INPUT'; break;
    case 22: args.tenant = variant % 2 ? '..' : ''; code = 'INVALID_INPUT'; break;
    case 23: environment.FIXTURE_KEY = variant % 2 ? '' : 'bad key'; code = 'INVALID_MANIFEST'; break;
    case 24: request.bearerTokenEnv = 'FIXTURE_KEY'; code = 'INVALID_MANIFEST'; break;
    case 25: request.pagination.pageKey = 'limit'; code = 'INVALID_MANIFEST'; break;
    case 26: request.pagination.maxPages = variant % 2 ? 11 : 0; code = 'INVALID_MANIFEST'; break;
    case 27: lines.fields.price.maxBytes = variant % 2 ? -1 : 1.5; code = 'INVALID_MANIFEST'; break;
    case 28:
      lines.fields.price.maxBytes = 1;
      a.source.entries[1].units = false;
      code = 'VIEW_MISMATCH';
      break;
    case 29:
      view.structured = true;
      account.fields = {...account.fields, ['__proto__']:'/region'};
      code = 'INVALID_MANIFEST';
      break;
    case 30:
      const full = '9'.repeat(128);
      b.source.entries[0].amount = JSON.rawJSON(full);
      b.expected.lines[0].price = full;
      break;
    case 31:
      b.source.client.info['public/name'] = '\ud800';
      b.expected.account = {label:'\ud800', zone:b.expected.account.zone};
      if (view.structured) code = 'VIEW_MISMATCH';
      break;
  }
  const fixture = {id, manifest:encode(manifest), input:encode(args), environment, pages:pages ?? sources.map(x => encode(x))};
  if (code === 'INVALID_MANIFEST') return {fixture, code, expected:{error:code}};
  const headers = {Accept:'application/json'};
  if (request.apiKeyEnv) headers['X-API-Key'] = apiKey;
  if (request.bearerTokenEnv) headers.Authorization = 'Bearer ' + apiKey;
  const url = 'https://orders.example.invalid/stores/' + segment + '?limit=2';
  const expectedRequest = number => ({
    method:'GET', headers, url:url + (request.pagination ? '&batch=' + number : '')
  });
  const text = encode(code ? {error:code} : selected);
  const result = {resultType:'complete', isError:!!code, content:[{type:'text', text}]};
  if (!code && view.structured) result.structuredContent = view.list ? {items:selected} : selected;
  const expected = {request:code === 'INVALID_INPUT' ? {error:code} : expectedRequest(1), result};
  if (!code) expected.requests = sources.map((_, index) => expectedRequest(index + 1));
  return {fixture, code, expected, count:code ? Buffer.byteLength(text) : expectedBytes()};
}

async function evaluate({manifest, input, pages, environment}) {
  let core;
  try { core = loadManifest(manifest, environment); }
  catch (error) {
    if (error.message !== 'INVALID_MANIFEST') throw error;
    return {error:error.message};
  }
  const result = core.executePages(input, pages);
  const value = {request:core.buildRequest(input), result};
  if (!result.isError) {
    const requests = [];
    const wire = await executeHTTP(core, input, async (url, {headers, method, redirect}) => {
      assert.equal(redirect, 'error');
      const body = pages[requests.length];
      requests.push({url, headers, method});
      return {status:200, text:async () => body};
    });
    assert.deepEqual(wire, result);
    value.requests = requests;
  }
  return value;
}

const cases = Array.from({length:32 * 32}, (_, i) => scenario(Math.floor(i / 32), i % 32));
const payload = encode(cases.map(c => c.fixture));
const helper = fileURLToPath(new URL('./advanced.py', import.meta.url));
const {python, results} = JSON.parse(execFileSync(process.env.PYTHON || 'python3', ['-I', '-B', helper], {
  input:payload, encoding:'utf8', maxBuffer:16 * 1024 * 1024, timeout:120_000
}));
assert.equal(results.length, cases.length);
const outcomes = {};
for (const [index, {fixture, code, expected, count}] of cases.entries()) {
  try {
    const actual = await evaluate(fixture);
    assert.deepEqual(actual, expected, 'TypeScript differs from expected view or requests');
    assert.deepEqual(results[index], expected, 'Python differs from expected view or requests');
    if (actual.result) assert.equal(contentBytes(actual.result), count);
    const outcome = code ?? 'SUCCESS';
    outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
  } catch (error) {
    console.error('Advanced comparison failed at variant/scenario', fixture.id);
    throw error;
  }
}
console.log(encode({
  node:process.version, python, cases:cases.length, outcomes,
  corpusSHA256:createHash('sha256').update(payload).digest('hex')
}, null, 2));
