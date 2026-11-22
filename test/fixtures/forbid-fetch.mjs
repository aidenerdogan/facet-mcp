// Node preload for bootstrap tests only; production has no test transport switch.
globalThis.fetch=()=>{
 process.stderr.write('UNEXPECTED_FETCH_SENTINEL\n');
 throw new Error('UNEXPECTED_FETCH_SENTINEL');
};
