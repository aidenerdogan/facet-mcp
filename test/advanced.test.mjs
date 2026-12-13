import test from 'node:test';
import assert from 'node:assert/strict';
import {compileView} from '../dist/projection.js';

const project = (fields, options = {}) => compileView({fields, maxBytes: 256, ...options}, true, true);
const field = (type, extra = {}) => ({type, pointer: '/x', ...extra});
const decimal = field('decimal');
const list = field('list', {fields: {id: '/id'}, maxItems: 2});
const mismatch = {error: 'VIEW_MISMATCH'};
const overflow = {error: 'OUTPUT_TOO_LARGE'};
const malformed = {error: 'INVALID_RESPONSE'};
const invalid = /^Error: INVALID_MANIFEST$/;

test('decimal selection preserves the original source token for each own member', () => {
  const render = project({
    x: decimal,
    items: field('list', {pointer: '/items', fields: {x: decimal}, maxItems: 3}),
    n: field('integer', {pointer: '/n'}),
    i: '/n'
  });
  const body = '{"x":9007199254740993.00000,"items":[{"x":-0},{"x":1.11000e+023},{"x":1e-4000}],"n":-0}';
  assert.equal(render(body), '{"i":0,"items":[{"x":"-0"},{"x":"1.11000e+023"},{"x":"1e-4000"}],"n":0,"x":"9007199254740993.00000"}');
  const money = project({a: decimal, b: decimal, z: {...decimal, pointer: '/nested/x'}});
  assert.equal(money('{"x":1.00,"nested":{"x":1.00000000000000000000000001}}'),
    '{"a":"1.00","b":"1.00","z":"1.00000000000000000000000001"}');
  for (const bad of ['{"x":1e4000}', '{"x":2,"ignored":1e4000}', '{"x":1,"\\u0078":2}', '{"x":1.}', '{}.']) {
    assert.deepEqual(project({x: decimal})(bad), malformed);
  }
  for (const x of [null, false, {}, [], '', 'one', '01', '-00.1', '1.', '1e', ' 1', '1 ', '1\n', '.1', '+1',
    'NaN', 'Infinity', '１', '1'.repeat(129)]) {
    assert.deepEqual(project({x: decimal})(JSON.stringify({x})), mismatch);
  }
  const boundary = '1'.repeat(128);
  for (const x of ['-0', '0.0010', '-2.100E-009', '1E+309', boundary]) {
    const body = JSON.stringify({x});
    assert.equal(project({x: decimal})(body), body);
  }
  assert.equal(project({x: decimal})('{"x":' + boundary + '}'), JSON.stringify({x: boundary}));
  assert.deepEqual(project({x: decimal})('{"x":' + boundary + '1}'), mismatch);
  assert.deepEqual(project({x: decimal, token: '/x/source'})('{"x":1.25}'), mismatch);
  assert.deepEqual(project({x: decimal, n: '/x'})('{"x":1.25}'), mismatch);
  assert.deepEqual(project({x: decimal})('1.25'), malformed);
});

test('nested views follow escaped pointers, sort aliases, preserve source order and drop unselected data', () => {
  const fields = {
    wallet: field('object', {pointer: '/a~1b/~0', fields: {
      records: {...list, pointer: '/records', fields: {total: decimal, id: '/id'}},
      name: '/name'
    }}),
    active: '/active'
  };
  const render = project(fields, {list: {pointer: '/data', maxItems: 2}});
  const row = {active: false, hidden: 'SECRET', 'a/b': {'~': {name: 'é', hidden: 'SECRET', records: [
    {id: 3, x: '0.010', hidden: 'SECRET'}, {id: 1, x: 1.25}
  ]}}};
  const body = () => JSON.stringify({data: [row]});
  assert.equal(render(body()), '[{"active":false,"wallet":{"name":"é","records":[{"id":3,"total":"0.010"},{"id":1,"total":"1.25"}]}}]');
  row['a/b']['~'].records = [];
  assert.equal(render(body()), '[{"active":false,"wallet":{"name":"é","records":[]}}]');
  for (const records of [null, {}, [null], [1], [[]], [{id: 1}], Array(3).fill({id: 1, x: 1})]) {
    row['a/b']['~'].records = records;
    assert.deepEqual(render(body()), mismatch);
  }
});

test('optional fields only omit absent keys and nullable fields only accept explicit null', () => {
  const render = project({
    a: field('string', {optional: true, pointer: '/meta/name', maxLength: 1, enum: ['A', 'BC']}),
    b: field('decimal', {optional: true, pointer: '/value', nullable: true}),
    c: {...list, nullable: true, optional: true}
  });
  for (const body of ['{}', '{"meta":{}}']) assert.equal(render(body), '{}');
  assert.equal(render('{"value":null,"x":null}'), '{"b":null,"c":null}');
  assert.equal(render('{"meta":{"name":"A"},"x":[{"id":1}]}'), '{"a":"A","c":[{"id":1}]}');
  for (const meta of [null, [], true, 1, 'text', {name: null}, {name: 'B'}, {name: 'BC'}]) {
    assert.deepEqual(render(JSON.stringify({meta})), mismatch);
  }
  assert.deepEqual(project({x: {...list, nullable: true}})('{}'), mismatch);
  assert.deepEqual(render('{"value":"bad"}'), mismatch);
  assert.deepEqual(render('{"x":{}}'), mismatch);
  const child = field('object', {optional: true, fields: {id: '/id'}});
  assert.equal(project({x: child})('{}'), '{}');
  assert.deepEqual(project({x: child})('{"x":{}}'), mismatch);
});

test('field byte limits count the compact value with quotes, escaping and containers', () => {
  for (const [rule, value] of [
    [field('string'), 'é"\n😀'], [field('string', {nullable: true}), null],
    [field('integer'), -42], [field('boolean'), false], [decimal, '12.00'],
    [list, [{id: 1}, {id: 'a'}]], [field('object', {fields: {word: '/word'}}), {word: 'é'}]
  ]) {
    const maxBytes = Buffer.byteLength(JSON.stringify(value));
    const text = JSON.stringify({x: value});
    assert.equal(project({x: {...rule, maxBytes}})(text), text);
    assert.deepEqual(project({x: {...rule, maxBytes: maxBytes - 1}})(text), overflow);
  }
  assert.deepEqual(project({x: {...decimal, maxBytes: 4}})('{"x":1.0}'), overflow);
  const child = {...list, fields: {x: field('string', {maxBytes: 1})}};
  const response = x => JSON.stringify({x});
  assert.deepEqual(project({x: child})(response([{x: 'xx'}])), overflow);
  assert.deepEqual(project({x: child})(response([{x: 'xx'}, {x: false}])), mismatch);
  assert.deepEqual(project({x: child, z: '/z'})(response([{x: 'xx'}])), mismatch);
  assert.deepEqual(project({x: list})(response([{id: 'a'.repeat(256)}, {}])), mismatch);
  const exact = response([{id: 'a'.repeat(256 - response([{id: ''}]).length)}]);
  assert.equal(project({x: list})(exact), exact);
  assert.deepEqual(project({x: list})(exact.replace('a', 'aa')), overflow);
});

test('advanced schema remains closed and opt-in, limits nested depth and enforces required list bounds', () => {
  const wrap = depth => depth === 0 ? field('integer') :
    field('object', {fields: {x: wrap(depth - 1)}});
  assert.doesNotThrow(() => project({x: wrap(8)}));
  for (const spec of [wrap(9), {...list, maxItems: 0}, {...list, maxItems: 1001}, {...list, maxItems: 1.1},
    {...list, fields: {}}, field('list', {fields: {id: '/id'}}), field('object'), {...list, type: 'object'},
    {...list, enum: ['x']}, {...decimal, maxLength: 2}, {...decimal, fields: {}}, {...decimal, nullable: null},
    {...decimal, optional: 1}, field('string', {optional: null}), field('integer', {maxBytes: false}),
    ...[0, -1, 1.5, '1', 2 ** 53].map(maxBytes => ({...decimal, maxBytes}))
  ]) assert.throws(() => project({x: spec}), invalid);
  for (const options of [{maxBytes: 255}, {maxBytes: 2097153}, {structured: 1}, {default: true}]) {
    assert.throws(() => project({x: decimal}, options), invalid);
  }
  for (const spec of [list, decimal, field('integer', {optional: false}), field('string', {maxBytes: 1})]) {
    assert.throws(() => compileView({fields: {x: spec}, maxBytes: 256}, true), invalid);
  }
  assert.throws(() => compileView({fields: {x: '/x'}, maxBytes: 256, structured: false}, true), invalid);
});

test('nested expansion includes omitted fields in the 10,000 visit limit', () => {
  const repeated = length => Object.fromEntries(Array.from({length}, (_, i) =>
    ['opt' + i, field('string', {optional: true})]));
  const rows = JSON.stringify(Array(1000).fill({}));
  const options = {list: {pointer: '', maxItems: 1000}, maxBytes: 4096};
  assert.equal(project(repeated(10), options)(rows), rows);
  assert.deepEqual(project(repeated(11), options)(rows), mismatch);
  const render = project({x: {...list, maxItems: 1000, fields: repeated(10)}});
  assert.deepEqual(render('{"x":' + rows + '}'), mismatch);
});

test('only structured views restrict prototype aliases and reject unpaired surrogate output', () => {
  const fields = {['__proto__']: decimal, constructor: '/constructor'};
  const render = project(fields);
  assert.equal(render('{"x":1.00,"constructor":5}'), '{"__proto__":"1.00","constructor":5}');
  assert.throws(() => project(fields, {structured: true}), invalid);
  assert.throws(() => project({x: {...list, fields}}, {structured: true}), invalid);
  const structured = project({x: list}, {structured: true});
  for (const id of ['\ud800', '\udfff']) {
    const text = JSON.stringify({x: [{id}]});
    assert.equal(project({x: list})(text), text);
    assert.deepEqual(structured(text), mismatch);
  }
  assert.equal(structured('{"x":[{"id":"😀","ignored":"\\ud800"}]}'), '{"x":[{"id":"😀"}]}');
});
