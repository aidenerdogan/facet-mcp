// Run after npm run build. All inputs are deterministic synthetic JSON.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {cpus} from 'node:os';
import {fileURLToPath} from 'node:url';
import {loadTools} from '../dist/index.js';
import {parseJSON, V1_MAX_DEPTH} from '../dist/json.js';

const records = 1200;
const passes = 5;
const methods = ['handwritten', 'handwrittenStrictParser', 'facet'];
const pick = (values, n) => values[n % values.length];
const areas = ['permissions', 'release notes', 'CLI setup', 'authentication', 'localization'];
const changes = ['Document', 'Update', 'Correct', 'Clarify', 'Review', 'Simplify', 'Test'];
const languages = ['English', 'Français', '日本語', 'Türkçe'];

function issue(n, pull = false) {
  const login = 'contributor-' + (n % 73);
  const number = 21000 + n;
  const state = pull || n % 3 ? 'open' : 'closed';
  const area = pick(areas, n);
  const created = new Date(Date.UTC(2025, 0, 1, n)).toISOString();
  const base = 'https://example.invalid/team/docs/';
  return {
    number, state, title:pick(changes, n) + ' ' + area + ' (' + pick(languages, n) + ') #' + number,
    html_url:base + (pull ? 'pull/' : 'issues/') + number,
    user:{login, id:100 + (n % 73), avatar_url:base + 'avatar/' + login, type:'User'},
    labels:[{id:n % 5, name:area}, {id:12, name:'docs'}], locked:false,
    comments:n % 19, created_at:created, updated_at:created, assignees:[],
    body:'## Details\n\n' + ('Reproduce with the supplied example. Check the ' + area +
      ' section against the current release.\n').repeat(1 + (n * 17) % 67),
    ...(pull && {head:{ref:'docs/' + number, sha:number.toString(16).padStart(40, '0')},
      base:{ref:'main', repo:{name:'docs', owner:{login:'team'}}}, draft:n % 4 === 0})
  };
}

function project(n) {
  const name = 'package-' + n;
  const group = 'workspace-' + n % 27;
  return {
    id:n, name, namespace:{id:n % 27, name:group, full_path:'organization/' + group, kind:'group'},
    path:name, visibility:'public', default_branch:'main', star_count:n % 340,
    forks_count:n % 17, archived:n % 12 === 0, topics:[pick(areas,n), 'docs'],
    description:n % 9 === 0 ? null : 'Reference material for ' + pick(areas, n) + ' in ' + pick(languages, n),
    web_url:'https://example.invalid/' + group + '/' + name, open_issues_count:n % 31,
    statistics:{commit_count:n * 37, storage_size:n * 998, repository_size:n * 607},
    permissions:{project_access:null, group_access:{access_level:10}},
    links:['issues', 'commits', 'members', 'merge_requests'].map(key => ({
      rel:key, href:'https://example.invalid/api/projects/' + n + '/' + key
    }))
  };
}

const workloads = {
  issue_summary: {
    provider:'github', width:1,
    sample:i => [{number:21000 + i}, issue(i)],
    select:r => ({author:r.user.login, state:r.state, title:r.title, url:r.html_url})
  },
  open_pulls: {
    provider:'github', width:5,
    sample:i => [{count:5, page:1 + i % 100}, Array.from({length:5}, (_, j) => issue(5 * i + j, true))],
    select:rows => rows.map(r => ({author:r.user.login, number:r.number, title:r.title}))
  },
  project_summary: {
    provider:'gitlab', width:1,
    sample:i => [{id:i + 1}, project(i + 1)],
    select:r => ({description:r.description, name:r.name, namespace:r.namespace.full_path, visibility:r.visibility})
  }
};

function workload(name) {
  const {provider, width, sample, select} = workloads[name];
  const data = Array.from({length:records / width}, (_, i) => sample(i).map(v => JSON.stringify(v)));
  const manifest = readFileSync(new URL('../examples/' + provider + '.json', import.meta.url), 'utf8');
  const tool = loadTools(manifest).find(t => t.describeTool().name === name);
  // The two fixed selectors assume valid data. Neither implements a policy.
  const manual = parse => (_input, body) => ({
    resultType:'complete', isError:false, content:[{type:'text', text:JSON.stringify(select(parse(body)))}]
  });
  return {data, run:{
    handwritten:manual(JSON.parse),
    handwrittenStrictParser:manual(body => parseJSON(body, V1_MAX_DEPTH)),
    facet:tool.execute
  }};
}

function verify(name) {
  const {data, run} = workload(name);
  const hash = createHash('sha256');
  let responseBytes = 0, viewBytes = 0;
  for (const [input, body] of data) {
    const expected = run.handwritten(input, body);
    assert.deepEqual(run.handwrittenStrictParser(input, body), expected);
    assert.deepEqual(run.facet(input, body), expected);
    const text = expected.content[0].text;
    responseBytes += Buffer.byteLength(body);
    viewBytes += Buffer.byteLength(text);
    hash.update(input + '\n' + body + '\n' + text + '\n');
  }
  return {name, records, callsPerPass:data.length, responseBytes, viewBytes, sha256:hash.digest('hex')};
}

const round = value => Math.round(value * 100) / 100;
function measure(name, method) {
  const {data, run} = workload(name);
  const execute = run[method];
  let warmup = 0;
  for (const [input, body] of data) warmup += execute(input, body).content[0].text.length;
  const calls = data.length * passes;
  const elapsed = new Float64Array(calls);
  let length = 0, index = 0;
  const start = process.cpuUsage();
  for (let i = 0; i < passes; i++) {
    for (const [input, body] of data) {
      const before = performance.now();
      const result = execute(input, body);
      elapsed[index++] = (performance.now() - before) * 1000;
      length += result.content[0].text.length;
    }
  }
  const cpu = process.cpuUsage(start);
  const peakRssMiB = process.resourceUsage().maxRSS / 1024;
  assert.equal(length, warmup * passes);
  elapsed.sort();
  const quantile = p => round(elapsed[Math.ceil(calls * p) - 1]);
  return {method, calls, p50Us:quantile(0.5), p95Us:quantile(0.95),
    cpuUsPerCall:round((cpu.user + cpu.system) / calls), peakRssMiB:round(peakRssMiB)};
}

if (process.argv[2] === '--worker') {
  console.log(JSON.stringify(measure(process.argv[3], process.argv[4])));
} else {
  // Verify separately. Per-method processes keep peak RSS independent.
  const summary = Object.keys(workloads).map(verify);
  for (const item of summary) {
    item.measurements = methods.map(method => JSON.parse(execFileSync(process.execPath, [
      fileURLToPath(import.meta.url), '--worker', item.name, method
    ], {encoding:'utf8', timeout:120_000})));
  }
  console.log(JSON.stringify({
    node:process.version, platform:process.platform, arch:process.arch, cpu:cpus()[0]?.model,
    warmupPasses:1, timedPasses:passes, outputsIdentical:true, workloads:summary
  }, null, 2));
}
