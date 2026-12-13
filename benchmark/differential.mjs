// Generate the same v1 cases for both languages. No external data or packages.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {loadManifest} from '../dist/index.js';

const seeds = [0x321fabcd, 0x9e3779b9, 0xdeadbeef, 0xc0decafe];
const casesPerSeed = 512;
const alphabet = ['A', 'z', 'é', 'e\u0301', '中', 'א', '٣', '🧑‍💻', '\u0000', '\n', '\t', '"',
  '\\', '\u2028', '\u2029', ' ', '/', '~', '+', '%', '?', '#', '=', '&', '!', "'"];

function generate(seed) {
  // xorshift32 with a fixed nonzero state for reproducible byte strings.
  let state = seed;
  function random(limit) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % limit;
  }
  const pick = choices => choices[random(choices.length)];
  const unicode = () => Array.from({length:1 + random(9)}, () => {
    if (random(4)) return pick(alphabet);
    const cp = random(0x110000);
    return String.fromCodePoint(cp >= 0xd800 && cp <= 0xdfff ? 0xfffd : cp);
  }).join('');

  return Array.from({length:casesPerSeed}, (_, index) => {
    const id = seed.toString(16) + '/' + index;
    const mode = index % 16;
    const list = [1, 2, 9, 10, 15].includes(mode) || (mode >= 4 && mode < 9 && random(2) === 1);
    const wrapped = list && (mode === 2 || (mode !== 1 && random(2) === 1));
    const alias = pick(['Z', 'alpha', '__proto__', 'constructor', 'v2']);
    const limit = 2 + random(5);
    const rule = {type:'string', minLength:0, maxLength:48};
    const manifest = {
      facetVersion:'1.0', name:'read_' + random(1000), description:'Lookup ' + unicode(),
      inputSchema:{type:'object', required:['key'], additionalProperties:false,
        properties:{key:rule, q:rule, page:{type:'integer', minimum:0, maximum:200}}},
      request:{method:'GET', url:'https://example.invalid/objects/{key}', query:{q:'{q}', page:'{page}'}},
      view:{
        fields:{
          title:{pointer:'/a~1b~0/name', type:'string', maxLength:1024},
          status:{pointer:'/state', type:'string', nullable:true, enum:['ready','closed']},
          n:{pointer:'/count', type:'integer'},
          enabled:{pointer:'/active', type:'boolean'},
          [alias]:'/extra'
        },
        maxBytes:2048,
        ...(list && {list:{pointer:wrapped ? '/items' : '', maxItems:limit}})
      }
    };
    const args = {key:'k' + unicode()};
    if (random(2)) args.q = pick(['', '.', '..', unicode()]);
    if (random(2)) args.page = random(201);
    const row = () => ({
      'a/b~':{name:unicode() + pick(['', '\ud800', '\udfff']), private:unicode()},
      state:pick(['ready','closed',null]), count:pick([0, -1, random(10000), 2**53 - 1, 1 - 2**53]),
      active:random(2) === 0, extra:pick([true, null, unicode(), random(1000)]), hidden:'EXCLUDED_SENTINEL'
    });
    const rows = Array.from({length:list ? 1 + random(limit) : 1}, row);
    // Independent expected content, including the exact ASCII alias order.
    function selected() {
      const views = rows.map(r => {
        const flat = {[alias]:r.extra, enabled:r.active, n:r.count, status:r.state, title:r['a/b~'].name};
        return Object.fromEntries(Object.keys(flat).sort().map(k => [k, flat[k]]));
      });
      return JSON.stringify(list ? views : views[0]);
    }
    let input, response, code;
    switch (mode) {
      case 0: case 1: case 2: break; // Single, array, nested array.
      case 3:
        args.key = unicode() + '/%2F';
        args.q = " %&/?#'+*()!" + unicode();
        break;
      case 4:
        args.key = pick(['.', '..', '\ud800', 'x'.repeat(49), null, 0]);
        response = '{';
        code = 'INVALID_INPUT';
        break;
      case 5:
        input = pick(['{}', '{"key":"a","key":"b"}', '{"key":"x","__proto__":1}', '{"key":"y","page":201}']);
        code = 'INVALID_INPUT';
        break;
      case 6:
        response = pick(['{', '{"x":1,"\\u0078":2}', '{"ignored":1e400}', '['.repeat(129) + ']'.repeat(129)]);
        code = 'INVALID_RESPONSE';
        break;
      case 7:
        delete rows.at(-1)['a/b~'].name;
        code = 'VIEW_MISMATCH';
        break;
      case 8:
        rows.at(-1).count = pick([true, '1', 1.5, 2**53, null]);
        code = 'VIEW_MISMATCH';
        break;
      case 9:
        while (rows.length <= limit) rows.push(row());
        code = 'VIEW_MISMATCH';
        break;
      case 10:
        rows.length = 0;
        break;
      case 11: case 12: case 13: {
        // One byte below, at, or above an exact serialized UTF-8 budget.
        const budget = 320 + random(128);
        manifest.view.maxBytes = budget;
        rows[0]['a/b~'].name += 'x'.repeat(budget - Buffer.byteLength(selected()) + mode - 12);
        assert.equal(Buffer.byteLength(selected()), budget + mode - 12);
        if (mode === 13) code = 'OUTPUT_TOO_LARGE';
        break;
      }
      case 14:
        manifest.view.maxBytes = pick([255, null, 1.5, '256']);
        code = 'INVALID_MANIFEST';
        break;
      case 15:
        manifest.view.maxBytes = 256;
        if (rows.length === 1) rows.push(row());
        rows[0]['a/b~'].name = '雪'.repeat(200);
        rows.at(-1).state = 'unknown';
        code = 'VIEW_MISMATCH'; // A later mismatch takes precedence over overflow.
        break;
    }
    const expected = code ? JSON.stringify({error:code}) : selected();
    const sample = {
      id, manifest:JSON.stringify(manifest), input:input ?? JSON.stringify(args),
      response:response ?? JSON.stringify(wrapped ? {items:rows} : list ? rows : rows[0])
    };
    return {sample, code, expected, maxBytes:manifest.view.maxBytes};
  });
}

function evaluate({manifest, input, response}) {
  let tool;
  try { tool = loadManifest(manifest); }
  catch (error) {
    if (error.message !== 'INVALID_MANIFEST') throw error;
    return {error:error.message};
  }
  const result = tool.execute(input, response);
  return {descriptor:tool.describeTool(), request:tool.buildRequest(input), result,
    bytes:Buffer.byteLength(result.content[0].text)};
}

const cases = seeds.flatMap(generate);
const payload = JSON.stringify(cases.map(c => c.sample));
const helper = fileURLToPath(new URL('./differential.py', import.meta.url));
const {python, results} = JSON.parse(execFileSync(process.env.PYTHON || 'python3', ['-I', '-B', helper], {
  input:payload, encoding:'utf8', maxBuffer:32 * 1024 * 1024, timeout:120_000
}));
assert.equal(results.length, cases.length);
const outcomes = {};
for (const [index, {sample, code, expected, maxBytes}] of cases.entries()) {
  try {
    const actual = evaluate(sample);
    assert.deepEqual(actual, results[index]);
    if (code === 'INVALID_MANIFEST') {
      assert.deepEqual(actual, {error:code});
    } else {
      assert.deepEqual(actual.result, {
        resultType:'complete', isError:!!code, content:[{type:'text', text:expected}]
      });
      assert.equal(actual.request.error, code === 'INVALID_INPUT' ? code : undefined);
      assert.ok(actual.bytes <= maxBytes);
    }
    const outcome = code ?? 'SUCCESS';
    outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
  } catch (error) {
    console.error('Differential failure for seed/index and synthetic fixture', JSON.stringify(sample));
    throw error;
  }
}
console.log(JSON.stringify({
  node:process.version, python, seeds:seeds.map(seed => seed.toString(16)), cases:cases.length, outcomes,
  corpusSHA256:createHash('sha256').update(payload).digest('hex')
}, null, 2));
