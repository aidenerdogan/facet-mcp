import {recordWire} from './process-wire-audit.mjs';
// Test-only adapter: configuration and audit paths are outside the portable corpus.
import './forbid-fetch.mjs';
import {readFileSync} from 'node:fs';
import {loadManifest} from '../../dist/index.js';
import {serveFacetStdio} from '../../dist/stdio.js';
const fixture=JSON.parse(readFileSync(process.argv[2],'utf8'));
let upstreamCalls=0;
recordWire(process.argv[3],()=>({upstreamCalls}));
const core=loadManifest(fixture.manifestJSON,fixture.environment);
serveFacetStdio(core,async()=>{
 const outcome=fixture.upstreamOutcomes[upstreamCalls++];
 if(!outcome)throw new Error('UNEXPECTED_UPSTREAM_CALL');
 if(outcome.kind==='reject')throw new Error(outcome.message);
 return {status:outcome.status,redirected:outcome.redirected,headers:outcome.headers,text:async()=>outcome.bodyText};
});
