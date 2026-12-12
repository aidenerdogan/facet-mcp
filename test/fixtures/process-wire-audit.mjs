import {writeFileSync} from 'node:fs';
// Passive test instrumentation: forward the original chunk and arguments unchanged.
export function recordWire(path,extra=()=>({})) {
 const chunks=[];
 let eof=false,signal=null;
 const write=process.stdout.write.bind(process.stdout);
 process.stdout.write=(chunk,...args)=>{
  chunks.push(typeof chunk==='string'?Buffer.from(chunk,typeof args[0]==='string'?args[0]:'utf8'):Buffer.from(chunk));
  return write(chunk,...args);
 };
 process.stdin.on('end',()=>{eof=true;});
 for(const name of ['SIGTERM','SIGINT'])process.on(name,()=>{signal=name;process.exit(1);});
 process.on('exit',code=>writeFileSync(path,JSON.stringify({code,eof,signal,stdoutBase64:Buffer.concat(chunks).toString('base64'),...extra()}),{mode:0o600}));
}
