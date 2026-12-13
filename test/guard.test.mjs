import test from 'node:test';
import assert from 'node:assert/strict';
import {denyPrivateAddresses, isReservedAddress} from '../dist/runtime.js';

const init = {method:'GET', headers:{Accept:'application/json'}, redirect:'error'};
const okay = {status:200, async text() { return '{}'; }};

test('reserved ranges cover private, loopback, link-local, metadata and mapped addresses', () => {
  for (const address of ['10.1.2.3', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.1.1',
    '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fc00::1', 'fd12::1', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:10.0.0.1', 'not an address', '',
    '::127.0.0.1', '::7f00:1', '64:ff9b::7f00:1', '64:ff9b::a00:1', '64:ff9b::a9fe:a9fe', '64:ff9b:1::1',
    '2002:7f00:1::', '2002:a00:1::', '::ffff:0:127.0.0.1', '::ffff:0:a9fe:a9fe', 'fec0::1', '2001::1',
    '64:ff9b::10.0.0.1', 'fe80::1%eth0']) {
    assert.equal(isReservedAddress(address), true, address);
  }
  for (const address of ['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8',
    '64:ff9b::808:808', '64:ff9b::8.8.8.8', '2002:808:808::', '::ffff:0:8.8.8.8', '2001:db8::1']) {
    assert.equal(isReservedAddress(address), false, address);
  }
});

test('a host resolving to any reserved address is refused before the base transport runs', async () => {
  let calls = 0;
  const base = async () => { calls++; return okay; };
  for (const addresses of [
    [{address:'127.0.0.1'}], [{address:'93.184.216.34'}, {address:'10.0.0.5'}], [{address:'::1'}], []
  ]) {
    const transport = denyPrivateAddresses(base, async () => addresses);
    await assert.rejects(transport('https://api.example.org/x', init), /^Error: UPSTREAM_ERROR$/);
  }
  assert.equal(calls, 0);
});

test('a resolver failure is refused and a public host reaches the base transport once', async () => {
  let calls = 0;
  const base = async url => { calls++; assert.equal(url, 'https://api.example.org/x'); return okay; };
  await assert.rejects(
    denyPrivateAddresses(base, async () => { throw new Error('ENOTFOUND'); })('https://api.example.org/x', init));
  const seen = [];
  const transport = denyPrivateAddresses(base, async host => { seen.push(host); return [{address:'93.184.216.34'}]; });
  assert.equal(await transport('https://api.example.org/x', init), okay);
  assert.deepEqual(seen, ['api.example.org']);
  assert.equal(calls, 1);
});

// A scripted requester stands in for node:https, so no socket opens and no certificate is needed.
import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {gzipSync, brotliCompressSync, deflateSync} from 'node:zlib';
import {pinnedFetchTransport} from '../dist/runtime.js';

function scripted(reply) {
  const seen = [];
  const requester = (url, options) => {
    seen.push({url, options});
    const request = new EventEmitter();
    request.destroy = error => queueMicrotask(() => request.emit('error', error));
    request.end = () => queueMicrotask(() => {
      const {status = 200, headers = {}, chunks = [Buffer.from('{}')]} = reply(options);
      const response = Readable.from(chunks, {objectMode: false});
      response.statusCode = status;
      response.headers = headers;
      request.emit('response', response);
    });
    return request;
  };
  return {requester, seen};
}
const publicHost = async () => [{address: '93.184.216.34'}];

test('direct guarded transports require HTTPS DNS targets before lookup or connection', async () => {
  let calls = 0;
  const unexpected = () => { calls++; throw new Error('unexpected call'); };
  for (const transport of [denyPrivateAddresses(unexpected, unexpected), pinnedFetchTransport(unexpected, unexpected)]) {
    for (const url of ['https://127.0.0.1/', 'https://[::1]/', 'https://8.8.8.8/',
      'http://api.example.org/', 'https://user@api.example.org/']) {
      await assert.rejects(transport(url, init), /^Error: UPSTREAM_ERROR$/);
    }
  }
  assert.equal(calls, 0);
});

test('the pinned transport sends only a fixed GET and returns the decoded, counted body', async () => {
  const body = JSON.stringify({a: 'x'.repeat(100)});
  for (const [encoding, bytes] of [['identity', Buffer.from(body)], ['gzip', gzipSync(body)],
    ['deflate', deflateSync(body)], ['br', brotliCompressSync(body)]]) {
    const {requester, seen} = scripted(() => ({headers: {'content-encoding': encoding}, chunks: [bytes]}));
    const response = await pinnedFetchTransport(requester, publicHost)('https://api.example.org/x?y=1',
      {...init, headers: {Accept: 'application/json', Authorization: 'Bearer T'}});
    assert.equal(response.status, 200);
    assert.equal(response.redirected, false);
    assert.equal(await response.text(), body);
    assert.equal(response.bodyBytes, Buffer.byteLength(body), encoding);
    assert.equal(seen[0].url.href, 'https://api.example.org/x?y=1');
    assert.equal(seen[0].options.method, 'GET');
    assert.equal(seen[0].options.agent, false, 'each guarded request owns its connection');
    assert.equal(seen[0].options.headers.Authorization, 'Bearer T');
    assert.equal(seen[0].options.headers['User-Agent'], 'facetsieve');
    assert.equal(seen[0].options.headers['Accept-Encoding'], 'gzip, deflate, br');
  }
});

test('the pinned transport counts decoded bytes, so a compression bomb hits the limit', async () => {
  const bomb = gzipSync(Buffer.alloc(1_000_000, 0x20));
  assert.ok(bomb.length < 5000);
  const {requester} = scripted(() => ({headers: {'content-encoding': 'gzip'}, chunks: [bomb]}));
  const response = await pinnedFetchTransport(requester, publicHost)('https://api.example.org/x',
    {...init, maxResponseBytes: 10_000});
  await assert.rejects(response.text(), /^Error: UPSTREAM_ERROR$/);
  const plain = scripted(() => ({chunks: [Buffer.alloc(6000), Buffer.alloc(6000)]}));
  const second = await pinnedFetchTransport(plain.requester, publicHost)('https://api.example.org/x',
    {...init, maxResponseBytes: 10_000});
  await assert.rejects(second.text(), /^Error: UPSTREAM_ERROR$/);
});

test('the pinned transport rejects unknown encodings and reports non-2xx and redirect statuses', async () => {
  for (const encoding of ['zstd', 'constructor', 'gzip, br']) {
    const unknown = scripted(() => ({headers: {'content-encoding': encoding}}));
    await assert.rejects(pinnedFetchTransport(unknown.requester, publicHost)('https://api.example.org/x', init),
      /^Error: UPSTREAM_ERROR$/);
  }
  for (const status of [301, 404, 500]) {
    const {requester} = scripted(() => ({status, headers: {location: 'https://169.254.169.254/'}}));
    const response = await pinnedFetchTransport(requester, publicHost)('https://api.example.org/x', init);
    assert.equal(response.status, status);
  }
});

test('the socket lookup only ever yields addresses the guard approved', async () => {
  for (const [addresses, allowed] of [
    [[{address: '93.184.216.34'}], true],
    [[{address: '93.184.216.34'}, {address: '10.0.0.5'}], false],
    [[{address: '64:ff9b::a9fe:a9fe'}], false],
    [[], false]
  ]) {
    const {requester, seen} = scripted(() => ({}));
    await pinnedFetchTransport(requester, async () => addresses)('https://api.example.org/x', init);
    const {lookup} = seen[0].options;
    for (const all of [true, false]) {
      const outcome = await new Promise(done => lookup('api.example.org', {all}, (error, address, family) =>
        done({error, address, family})));
      if (allowed) {
        assert.equal(outcome.error, null);
        if (all) assert.deepEqual(outcome.address, [{address: '93.184.216.34', family: 4}]);
        else assert.deepEqual([outcome.address, outcome.family], ['93.184.216.34', 4]);
      } else {
        assert.match(outcome.error.message, /^UPSTREAM_ERROR$/);
      }
    }
  }
});

test('a host that rebinds after approval cannot change the address used for the connection', async () => {
  let resolutions = 0;
  const rebinding = async () => (++resolutions === 1 ? [{address: '93.184.216.34'}] : [{address: '127.0.0.1'}]);
  const {requester, seen} = scripted(() => ({}));
  await pinnedFetchTransport(requester, rebinding)('https://api.example.org/x', init);
  const {lookup} = seen[0].options;
  const first = await new Promise(done => lookup('api.example.org', {all: false}, (e, a) => done({e, a})));
  assert.equal(first.a, '93.184.216.34');
  const second = await new Promise(done => lookup('api.example.org', {all: false}, (e, a) => done({e, a})));
  assert.match(second.e.message, /^UPSTREAM_ERROR$/);
  assert.equal(resolutions, 2);
});
