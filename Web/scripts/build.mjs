import {cp, mkdir, writeFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const raw=process.env.API_BASE_URL;
const demoOnly=process.env.PUBLIC_DEMO_ONLY==='true'||process.argv.includes('--demo');
const rawInference=process.env.PUBLIC_INFERENCE_API_URL||'';
let api=null;
let inferenceApi=null;
if(!demoOnly&&!raw) throw new Error('Set API_BASE_URL for a research deployment, or PUBLIC_DEMO_ONLY=true for the public portfolio demo.');
if(!demoOnly){
  api=new URL(raw);
  if(api.protocol!=='https:'||api.username||api.password||api.search||api.hash||!['','/'].includes(api.pathname)) throw new Error('API_BASE_URL must be an HTTPS origin without credentials.');
}
if(rawInference){
  inferenceApi=new URL(rawInference);
  const localHost=['localhost','127.0.0.1','[::1]'].includes(inferenceApi.hostname);
  if((inferenceApi.protocol!=='https:'&&!localHost)||inferenceApi.username||inferenceApi.password||inferenceApi.search||inferenceApi.hash||!['','/'].includes(inferenceApi.pathname)) throw new Error('PUBLIC_INFERENCE_API_URL must be an HTTPS origin (HTTP is allowed for localhost).');
}
const dest=path.join(root,'dist');
if(path.dirname(dest)!==root || path.basename(dest)!=='dist')throw new Error('Unsafe output path');
await rm(dest,{recursive:true,force:true});
await mkdir(dest,{recursive:true});
await cp(path.join(root,'public'),dest,{recursive:true});
const apiOrigin=api?.origin||'';
const inferenceOrigin=inferenceApi?.origin||'';
await writeFile(path.join(dest,'config.js'),`window.APP_CONFIG = ${JSON.stringify({apiBaseUrl:'',uploadBaseUrl:apiOrigin,publicDemoOnly:demoOnly,inferenceApiUrl:inferenceOrigin})};\n`);
await writeFile(path.join(dest,'_headers'),`/*\n  Content-Security-Policy: default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; script-src 'self'; style-src 'self'; font-src 'self'; worker-src 'self'; connect-src 'self' ${apiOrigin} ${inferenceOrigin}; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'\n  Permissions-Policy: camera=(self), microphone=()\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n  X-Frame-Options: DENY\n  Cache-Control: no-cache\n/app.webmanifest\n  Content-Type: application/manifest+json; charset=utf-8\n`);
if(apiOrigin) await writeFile(path.join(dest,'_redirects'),`/api/* ${apiOrigin}/api/:splat 200!\n`);
else await writeFile(path.join(dest,'_redirects'),'');
console.log('Frontend construido en dist;',demoOnly?`demo pública; API de inferencia: ${inferenceOrigin||'no configurada'}`:`API: ${apiOrigin}`);
