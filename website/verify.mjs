// Validate the pages as browsers parse them, including Markdown-generated markup.
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {parse} from 'parse5';

const dist = new URL('./dist/', import.meta.url);
const pages = readdirSync(dist).filter(name => name.endsWith('.html'));
assert.ok(pages.length > 0);
for (const file of pages) {
  const scripts = [];
  let policy;
  function inspect(node) {
    const attrs = Object.fromEntries((node.attrs ?? []).map(({name,value}) => [name,value]));
    if (node.tagName === 'meta' && attrs['http-equiv'] === 'Content-Security-Policy') {
      policy = attrs.content;
    }
    if (node.tagName === 'script') {
      assert.ok(policy, file + ': policy must precede scripts');
      scripts.push(attrs.src);
      assert.equal(node.childNodes.length, 0, file);
    }
    assert.ok(!['iframe','object','embed','base','style'].includes(node.tagName), file);
    assert.ok(!Object.keys(attrs).some(name => name.startsWith('on') || name === 'style'), file);
    for (const key of ['src','href']) {
      if (attrs[key] === undefined) continue;
      const url = new URL(attrs[key], 'https://docs.example/');
      assert.equal(url.protocol, 'https:', file);
      if (key === 'src') assert.equal(url.origin, 'https://docs.example', file);
    }
    for (const child of node.childNodes ?? []) inspect(child);
  }
  inspect(parse(readFileSync(new URL(file, dist), 'utf8')));
  assert.deepEqual(scripts, ['app.js'], file);
  const directives = policy.split(';').map(s => s.trim());
  for (const required of ["default-src 'none'", "script-src 'self'", "base-uri 'none'", "form-action 'none'"]) {
    assert.ok(directives.includes(required), file + ': missing ' + required);
  }
}
console.log('Verified scripts, links and content policy on ' + pages.length + ' pages');
