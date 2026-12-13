// Real stdio child. All data except the local test audit goes through the SDK.
import {appendFileSync} from 'node:fs';
import {McpServer, ProtocolError} from '@modelcontextprotocol/server';
import {serveStdio} from '@modelcontextprotocol/server/stdio';

const audit = event => appendFileSync(process.argv[2], JSON.stringify(event) + '\n');
audit({
  event:'spawn', pid:process.pid, arg:process.argv[3],
  inherited:Object.values(process.env).some(value => value.includes('ENV_SENTINEL')),
  names:Object.keys(process.env).filter(name => process.env[name].includes('ENV_SENTINEL')).sort()
});
process.once('exit', () => audit({event:'exit'}));
process.stderr.write('CHILD_LOG_SENTINEL\n');
const record = {id:7, profile:{name:'Ada', email:'PRIVATE_SENTINEL'}, token:'CREDENTIAL_SENTINEL'};
const text = value => ({type:'text', text:value});
const good = text(JSON.stringify(record));

serveStdio(({era}) => {
  const server = new McpServer({name:'UPSTREAM_SENTINEL', version:'9'}, {
    capabilities:{tools:{listChanged:true}}, instructions:'INSTRUCTIONS_SENTINEL'
  });
  server.server.setRequestHandler('tools/list', () => {
    audit({event:'list'});
    return {tools:['lookup', 'search', 'hidden'].map(name => ({
      name, description:'DESCRIPTION_SENTINEL', inputSchema:{type:'object'}
    }))};
  });
  server.server.setRequestHandler('tools/call', async ({params:{name, arguments:args}}, ctx) => {
    audit({event:'call', era, name, args, meta:ctx.mcpReq._meta});
    if (name === 'hidden') throw new Error('HIDDEN_SENTINEL');
    if (name === 'search') return {content:[text(JSON.stringify([record, record]))]};
    switch (args.id) {
      case 1:
        if (era === 'legacy') await ctx.mcpReq.notify({method:'notifications/tools/list_changed'});
        return {content:[{...good, _meta:{debug:'BLOCK_SENTINEL'}}], _meta:{debug:'META_SENTINEL'}};
      case 2: return {isError:true, content:[good]};
      case 3: throw new ProtocolError(-32602, 'UPSTREAM_ERROR_SENTINEL', {details:'EXCEPTION_SENTINEL'});
      case 4: return {content:[text('not JSON SECRET_SENTINEL')]};
      case 5: return {content:[text('{"profile":{"name":"Ada","name":"DUPLICATE_SENTINEL"}}')]};
      case 6: return {content:[text('{"profile":{"name":5}}')]};
      case 7: return {content:[text(JSON.stringify({profile:{name:'x'.repeat(300)}}))]};
      case 8: return {content:[good, text('SECOND_SENTINEL')]};
      case 9: return {content:[good], structuredContent:{hidden:'STRUCTURED_SENTINEL'}};
      case 10: return {content:[{type:'image', data:'AA==', mimeType:'image/png'}]};
      case 11:
        await new Promise(resolve => ctx.mcpReq.signal.addEventListener('abort', resolve, {once:true}));
        audit({event:'cancel'});
        return {content:[good]};
      case 12: return {content:[text(JSON.stringify({...record, body:'x'.repeat(2 * 1024 * 1024)}))]};
      case 13: process.exit(3);
      default: return {content:[]};
    }
  });
  return server;
});
