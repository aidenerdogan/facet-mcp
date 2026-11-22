import {readFileSync} from 'node:fs';
import {loadManifest} from '../../dist/index.js';
import {serveFacetStdio} from '../../dist/stdio.js';

const fixture=JSON.parse(readFileSync(new URL('../../fixtures/github.json',import.meta.url)));
const core=loadManifest(JSON.stringify(fixture.manifest),{GITHUB_TOKEN:'STDIO_CREDENTIAL_SENTINEL'});
// Mode selection belongs only to this child-process test fixture.
const transport=process.argv[2]==='throw'
 ? async()=>{throw new Error('STDIO_TRANSPORT_CALLED_SENTINEL');}
 : async()=>({status:200,headers:{private:'STDIO_HEADER_SENTINEL'},text:async()=>JSON.stringify(fixture.response)});
serveFacetStdio(core,transport);
