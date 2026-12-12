import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';

const token = process.env.ISSUE_BRIEF_PUBLISH_TOKEN;
if (!token || token.length < 32) throw new Error('ISSUE_BRIEF_PUBLISH_TOKEN is missing from the approved runtime secret store.');
const [metadata, document, cover] = process.argv.slice(2);
if (!cover) throw new Error('Usage: node scripts/publish.mjs metadata.json issue.pdf thumbnail.png');
const [data, pdf, image] = await Promise.all([readFile(metadata,'utf8'),readFile(document),readFile(cover)]);
if (pdf.length > 2_850_000 || image.length > 1_050_000) throw new Error('The upload exceeds the supported sizes.');
const origin = 'https://gotosaelo.netlify.app';
const api = origin+'/.netlify/functions/issue-briefs';
const payload = JSON.stringify({...JSON.parse(data),pdf:pdf.toString('base64'),thumbnail:image.toString('base64')});
let result;
for (let attempt=0; attempt<3; attempt++) {
  const response = await fetch(api,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:payload,signal:AbortSignal.timeout(25000)});
  result = await response.json();
  if (response.ok) break;
  if (attempt===2 || ![409,503].includes(response.status)) throw new Error('Publication HTTP '+response.status);
  await setTimeout(1000*(attempt+1));
}
const publicEntry = await fetch(api+'?id='+encodeURIComponent(result.post.id)).then(response=>{
  if (!response.ok) throw new Error('Public metadata HTTP '+response.status);
  return response.json();
});
const sha = bytes=>createHash('sha256').update(bytes).digest('hex');
const [publicPDF,publicImage] = await Promise.all([publicEntry.pdf,publicEntry.thumbnail].map(async route=>{
  const link = new URL(route,origin);
  if (link.origin !== origin) throw new Error('Unexpected public asset origin.');
  const response = await fetch(link,{signal:AbortSignal.timeout(25000)});
  if (!response.ok) throw new Error('Public asset HTTP '+response.status);
  return Buffer.from(await response.arrayBuffer());
}));
if (result.result==='published' && (sha(publicPDF)!==sha(pdf) || sha(publicImage)!==sha(image))) {
  throw new Error('Public assets do not match the uploaded files.');
}
console.log(JSON.stringify({result:result.result,url:publicEntry.url}));
