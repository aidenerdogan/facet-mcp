import {readFileSync, writeFileSync, copyFileSync, mkdirSync, existsSync} from 'node:fs';
import {dirname, resolve, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Marked} from 'marked';
import {parseFragment} from 'parse5';

process.chdir(dirname(fileURLToPath(import.meta.url)));
const read = name => readFileSync(name,'utf8');
const {version, homepage} = JSON.parse(read('../package.json'));
const repo = 'https://github.com/aidenerdogan/facetsieve';
const source = repo+'/blob/v'+version+'/';
const groups = {
  'Get started': {index:'Quickstart', clients:'Connect a client', python:'Python & FastMCP', catalog:'Example catalog'},
  'Build a policy': {review:'Write and review', import:'OpenAPI import', 'profile-1.1':'Nested data & pages', proxy:'Stdio proxy'},
  'Run in production': {http:'Streamable HTTP',operations:'Runtime limits',metrics:'Metrics',deployment:'Verify a release'},
  'Reference': {spec:'Manifest 1.0', benchmarks:'Benchmarks', changelog:'Changelog'}
};
const pages = Object.assign({},...Object.values(groups));
const files = {index:'README.md',python:'implementations/python/README.md',spec:'SPEC.md',changelog:'CHANGELOG.md'};
for(const id of Object.keys(pages)) files[id] ??= 'docs/'+id+'.md';
const archive = Object.fromEntries(Object.entries(files).map(([id,file])=>[file,id]));
const sub = (str, map) => str.replace(/&|<|>|"/g, c=>map[c]);
const esc = str=>sub(str,{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'});
// Extract visible text for search and navigation. Escape it again at HTML output.
function text(node) {
  if (node.nodeName === '#text') return node.value;
  const value = (node.childNodes ?? []).map(text).join('');
  return ['p','li','td','th','h1','h2','h3','h4','pre'].includes(node.tagName) ? value + ' ' : value;
}
const strip = html => text(parseFragment(html)).trim();
const slug = str=>strip(str).toLowerCase().replace(/[^\p{Letter}\p{Number}_ -]/gu,'').trim().replace(/ /g,'-');
const dist = 'dist/';
mkdirSync(dist, {recursive:true});
for(const name of ['style.css','app.js','../docs/facetsieve.svg']) copyFileSync(name, dist+name.split('/').at(-1));
const db = [], headers = {}, links = [];
for(const [id,title] of Object.entries(pages)) {
  const file = files[id], toc = [], seen = new Set();
  const md = new Marked({renderer:{
    html({text}) { return esc(text); },
    heading({depth,tokens}) {
      const label = this.parser.parseInline(tokens);
      const base = slug(label) || 'section';
      let hash=base;
      for(let i=1;seen.has(hash);i++) hash=base+'-'+i;
      seen.add(hash);
      if(depth===2) toc.push([hash,strip(label)]);
      return '<h'+depth+' id="'+hash+'">'+label+'</h'+depth+'>';
    }
  }});
  let body = read('../'+file);
  if(id==='index') body = body.slice(body.indexOf('## Preview'),body.indexOf('## Choose a workflow'))+
    '\n## Next steps\n\n[Connect a client](docs/clients.md) · [Inspect a policy](docs/review.md) · [Try 20 tools](docs/catalog.md)\n\n'+
    body.slice(body.indexOf('## Operating limits'),body.indexOf('## From source'));
  body = body.replace(/<!-- mcp-name: .* -->\n\n.*\n/,'');
  const html = md.parse(body).replace(/href="([^"]+)"/g, (_,href)=>{
    if(href.startsWith(homepage)) return 'href="'+(href.slice(homepage.length)||'index.html')+'"';
    if(href.startsWith(source)) href='/'+href.slice(source.length);
    if(/^https?:/.test(href)) return 'href="'+href+'"';
    const [path,hash] = href.split('#');
    const target = !path ? file : path.startsWith('/') ? path.slice(1) : relative('..',resolve('..',dirname(file),path));
    if(target.startsWith('..') || !existsSync('../'+target)) throw Error(file+' broken link '+href);
    const local = archive[target];
    const url = local && !(local==='index' && hash) ? local+'.html' : source+target;
    return 'href="'+url+(hash?'#'+hash:'')+'"';
  }).replaceAll('<table>', '<div class="scroll"><table>').replaceAll('</table>', '</table></div>');
  headers[id]=seen;
  const nav = Object.entries(groups).map(([g,items])=>'<h3>'+g+'</h3>'+Object.entries(items).map(([key,label])=>
    '<a '+(key===id?'aria-current="page" ':'')+'href="'+key+'.html">'+esc(label)+'</a>').join('')).join('');
  const hero = id==='index' ? `
    <h1>Choose what your<br>MCP tools return.</h1>
    <p class="lead">Expose selected fields from an HTTPS API with one JSON file. Set a byte limit and return the complete view or a fixed error.</p>
    <section class="example" aria-label="Illustration using the first fixture record">
      <div><b>API response</b><pre>{
  "number": 11,
  "title": "Fix link",
  "user": {
    "login": "ada",
    <s>"email": "excluded@example.org"</s>
  },
  <s>"body": "Excluded text"</s>
}</pre></div>
      <div class="flow"><img src="facetsieve.svg" alt="FacetSieve" width="46" height="46"></div>
      <div><b>Selected fields</b><pre>{
  "author": "ada",
  "number": 11,
  "title": "Fix link"
}</pre></div>
    </section>
    <p class="note">First record from the offline example below. The manifest maps <code>/user/login</code> to <code>author</code>.</p>` : '';
  const sidebar = toc.map(([hash,name])=>'<a href="#'+hash+'">'+esc(name)+'</a>').join('');
  const doc = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<title>${esc(title)} · FacetSieve</title><meta name="description" content="FacetSieve documentation · ${esc(title)}. Field selection and output limits for read-only MCP tools.">
<link rel="canonical" href="${homepage}${id==='index'?'':id+'.html'}">
<link rel="icon" href="facetsieve.svg"><link rel="stylesheet" href="style.css"><script defer src="app.js"></script></head>
<body><a href="#main" class="skip">Skip to content</a>
<header><div class="top"><a class="brand" href="index.html"><img width="34" height="34" src="facetsieve.svg" alt="">FacetSieve</a>
<a class="version" href="${repo}/releases/tag/v${version}">v${version}</a>
<button id="search" hidden>Search docs <kbd>/</kbd></button>
<a class="github" href="${repo}">GitHub ↗</a><button id="menu" aria-expanded="false" aria-controls="nav" hidden>Menu</button></div></header>
<div class="layout"><nav id="nav" aria-label="Documentation">${nav}</nav>
<main id="main"><div class="label">Documentation &nbsp; / &nbsp; ${esc(title)}</div>
${hero}${html}
<footer><a href="${source+file}">View source ↗</a> <a href="https://www.npmjs.com/package/@aidenerdogan/facetsieve">npm ↗</a> <a href="https://pypi.org/project/facetsieve/">PyPI ↗</a></footer>
</main><aside>${sidebar?'<h3>On this page</h3>'+sidebar:''}</aside></div>
<dialog aria-label="Search documentation"><form method="dialog"><input type="search" aria-label="Search documentation" placeholder="Search documentation" autofocus><button>Close</button></form><div id="results"></div></dialog>
</body></html>`;
  writeFileSync(dist+id+'.html',doc);
  for (const [,href] of doc.matchAll(/href="([^"]+)"/g)) if(!href.includes('://')) links.push([id,href]);
  for(const section of html.split(/(?=<h2 )/)) {
    const hash = section.match(/^<h2 id="([^"]+)"/)?.[1];
    db.push({title:title+(hash?' · '+toc.find(([k])=>k===hash)[1]:''),url:id+'.html'+(hash?'#'+hash:''),text:strip(section).replace(/\s+/g,' ')});
  }
}
for(const [id,href] of links) {
  const [file,hash]=href.split('#');
  if(file && !existsSync(dist+file)) throw Error(id+' missing '+href);
  if(hash && hash!=='main' && !headers[file?file.replace('.html',''):id]?.has(hash)) throw Error(id+' missing anchor '+href);
}
writeFileSync(dist+'search.json',JSON.stringify(db));
console.log(Object.keys(pages).length+' pages, '+links.length+' local links checked');
