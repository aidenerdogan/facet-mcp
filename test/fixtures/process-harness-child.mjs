// Adversarial/delayed child only for harness regressions, never a corpus candidate.
import {readFileSync,existsSync} from 'node:fs';
import {recordWire} from './process-wire-audit.mjs';
const config=JSON.parse(readFileSync(process.argv[2],'utf8'));
let filesPresentAtExit=false;
recordWire(process.argv[3],()=>({filesPresentAtExit}));
process.stdin.once('data',()=>process.stdout.write(config.responseText+'\n'));
process.stdin.on('end',()=>{
 setTimeout(()=>{
  filesPresentAtExit=existsSync(process.argv[2]);
 },config.exitDelayMs);
});
process.stdin.resume();
