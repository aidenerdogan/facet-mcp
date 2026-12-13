import { createInterface } from 'node:readline';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseJSON, V1_MAX_DEPTH } from './json.js';
import { describe, explained, label, manifestError } from './diagnostic.js';
import { isObject } from './policy.js';
import { inspectPolicy } from './review.js';

/** A directory is equivalent to a v1 bundle, including its 64-tool and uniqueness checks. */
export function readPolicy(path:string): string {
  if (!statSync(path).isDirectory()) return readFileSync(path, 'utf8');
  const entries = readdirSync(path,{withFileTypes:true}).filter(entry => entry.name.endsWith('.json'));
  const tools: unknown[] = [];
  let version: string | undefined;
  if (!entries.length || entries.length > 64 || entries.some(entry => !entry.isFile())) {
    throw manifestError('a policy directory needs 1 to 64 regular .json files');
  }
  for (const name of entries.map(entry => entry.name).sort()) {
    const text = readFileSync(join(path,name),'utf8');
    let profile: ReturnType<typeof inspectPolicy>;
    try { profile = inspectPolicy(text); }
    catch (cause) { throw explained('INVALID_MANIFEST', describe(name, cause)); }
    // Never promote a file to a different profile by combining it with a neighbor.
    version ??= profile.version;
    if (profile.kind !== 'http' || !['1.0','1.1'].includes(version) || version !== profile.version) {
      throw manifestError(label(name) + ' must be an HTTP policy with the same facetVersion as its neighbors');
    }
    const {facetVersion, ...rest} = JSON.parse(text);
    if (Object.hasOwn(rest,'tools')) tools.push(...rest.tools);
    else tools.push(rest);
    if (tools.length > 64) throw manifestError('a policy directory holds at most 64 tools');
  }
  const result = JSON.stringify({facetVersion:version,tools});
  inspectPolicy(result);
  return result;
}

/** Explicitly author a policy without probing the endpoint or sampling records. */
export async function promptManifest():Promise<string> {
  const lines = createInterface({input:process.stdin, crlfDelay:Infinity});
  const it = lines[Symbol.asyncIterator]();
  async function ask(prompt:string) {
    process.stderr.write(prompt + '\n> ');
    const answer = await it.next();
    if (answer.done) throw new Error();
    return answer.value.trim();
  }
  try {
    const name = await ask('Tool name');
    const description = await ask('Description visible to the model');
    const url = await ask('HTTPS GET URL, for example https://api.example.org/projects/{id}. Never enter a secret.');
    const properties:Record<string,unknown> = Object.create(null);
    for (const [,key] of url.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
      if (!key || Object.hasOwn(properties,key)) continue;
      const type = await ask('Type of ' + key + ' (string or integer)');
      if (type === 'integer') properties[key] = {type,minimum:1,maximum:2147483647};
      else if (type === 'string') properties[key] = {type,minLength:1,maxLength:128};
      else throw new Error();
    }
    const fields = parseJSON(await ask('Allowed fields as JSON, for example {"name":"/name"}'),V1_MAX_DEPTH);
    if (!isObject(fields)) throw new Error();
    const maxBytes = parseJSON(await ask('Output byte limit (at least 256)'),V1_MAX_DEPTH);
    const text = JSON.stringify({facetVersion:'1.0', name, description, inputSchema:{
      type:'object',properties,required:Object.keys(properties),additionalProperties:false
    },request:{method:'GET',url},view:{fields,maxBytes}},null,2) + '\n';
    inspectPolicy(text);
    return text;
  } finally { lines.close(); }
}
