import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHandler } from '../netlify/functions/issue-briefs.mjs';

const key = 'registry-v1';
const data = new Map();
let revision = 0;
const store = {
  get:async key=>data.get(key)?.data,
  getWithMetadata:async key=>data.get(key),
  set:async (key,bytes)=>{ if(!data.has(key))data.set(key,{data:bytes}); },
  setJSON:async (key,value,options)=>{
    if (options.onlyIfNew ? data.has(key) : data.get(key)?.etag!==options.onlyIfMatch) return {modified:false};
    data.set(key,{data:value,etag:String(++revision)});
    return {modified:true};
  }
};
const token = 'automatic_test_only_'+'a'.repeat(32);
const handle = createHandler({store,verifyUser:async value=>value==='admin-test',secret:token});
const origin = 'https://gotosaelo.netlify.app/.netlify/functions/issue-briefs';
const send = (method,body,bearer,query='')=>handle(new Request(origin+query,{
  method,headers:{authorization:bearer?'Bearer '+bearer:'','content-type':'application/json'},
  body:body?JSON.stringify(body):undefined
}));
const pdf = await readFile(new URL('../public/issue-brief/files/SAELOGOCHIM_ISSUE_BRIEF_20261211.pdf',import.meta.url));
const image = await readFile(new URL('../public/issue-brief/files/SAELOGOCHIM_ISSUE_BRIEF_20261211_thumbnail.png',import.meta.url));
const payload = {date:'2026-12-14',title:'테스트 제조 AX',summary:'본문',volume:'ISSUE BRIEF test',pdf:pdf.toString('base64'),thumbnail:image.toString('base64')};
assert.equal((await send('GET')).status,200);
assert.equal((await send('POST',payload)).status,401);
assert.equal((await send('POST',{...payload,date:'2026-02-31'},token)).status,400);
assert.equal((await send('POST',{...payload,thumbnail:pdf.toString('base64')},token)).status,400);
const results = await Promise.all([send('POST',payload,token),send('POST',payload,token)]);
assert.deepEqual(results.map(response=>response.status).sort(),[201,409]);
const published = (await results.find(r=>r.status===201).json()).post;
const duplicate = await send('POST',{...payload,title:'테스트 제조　AX!'},token);
assert.equal((await duplicate.json()).result,'already_published');
assert.equal((await send('PATCH',{...payload,...published,summary:'새 요약'},token)).status,403);
const read = await send('GET',null,null,'?asset=pdf&id='+published.id);
assert.equal(read.headers.get('content-type'),'application/pdf');
assert.deepEqual(Buffer.from(await read.arrayBuffer()),pdf);
const downloadable = await send('GET',null,null,'?asset=pdf&download=1&id='+published.id);
assert.match(downloadable.headers.get('content-disposition'),/^attachment;/);
const edited = await send('PATCH',{id:published.id,revision:published.revision,date:payload.date,
  volume:payload.volume,title:payload.title,summary:'새 요약'},'admin-test');
const updated = (await edited.json()).post;
assert.equal(updated.content,'새 요약');
assert.equal((await send('DELETE',{id:updated.id,revision:published.revision},'admin-test')).status,409);
assert.equal((await send('DELETE',{id:updated.id,revision:updated.revision},'admin-test')).status,200);
assert.equal((await send('GET',null,null,'?asset=pdf&id='+updated.id)).status,404);
assert.equal(data.get(key).data.length,1);
console.log('API contract PASS: auth, validation, publish, concurrency, deduplication, downloadable PDF, edit, delete');
