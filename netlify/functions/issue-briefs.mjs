import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { getStore } from '@netlify/blobs';
import seed from './seed.json' with {type:'json'};

const path = '/.netlify/functions/issue-briefs';
const origin = 'https://gotosaelo.netlify.app';
const registryKey = 'registry-v1';
const maxPDF = 2_850_000;
const maxImage = 1_050_000;
const maxRequest = 5_250_000;
const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const json = (body, status = 200) => Response.json(body, { status, headers });

function text(value, max, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    throw new HttpError(400, label + '을 확인하세요.');
  }
  return value.normalize('NFC').trim();
}

function date(value) {
  if (typeof value !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) {
    throw new HttpError(400, '발행일 형식은 YYYY-MM-DD입니다.');
  }
  const instant = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(instant.getTime()) || instant.toISOString().slice(0, 10) !== value) {
    throw new HttpError(400, '유효한 발행일을 입력하세요.');
  }
  return value;
}

function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}

function topic(value) {
  return value.normalize('NFKC').toLocaleLowerCase('ko-KR').replace(/[\p{P}\p{Z}\p{S}\s]/gu, '');
}

function decode(value, max, type) {
  if (typeof value !== 'string' || value.length > Math.ceil(max / 3) * 4 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) {
    throw new HttpError(400, type + ' 파일 형식 또는 크기를 확인하세요.');
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length > max || bytes.toString('base64') !== value) {
    throw new HttpError(400, type + ' 파일 인코딩 또는 크기를 확인하세요.');
  }
  if (type === 'PDF') {
    if (!bytes.subarray(0, 8).toString().match(/^%PDF-[12]\.[0-9]$/) ||
        !bytes.subarray(-1024).toString().includes('%%EOF')) {
      throw new HttpError(400, '유효한 PDF 파일이 필요합니다.');
    }
    return {bytes, extension:'pdf', mime:'application/pdf'};
  }
  const png = bytes.length > 32 && bytes.subarray(0, 16).equals(Buffer.from('89504e470d0a1a0a0000000d49484452','hex'));
  const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 &&
    bytes.at(-2) === 255 && bytes.at(-1) === 217;
  if (png) return {bytes, extension:'png', mime:'image/png'};
  if (jpeg) return {bytes, extension:'jpg', mime:'image/jpeg'};
  throw new HttpError(400, '썸네일은 PNG 또는 JPEG 파일이어야 합니다.');
}

function sameHash(candidate, expectedHash) {
  if (!candidate || typeof expectedHash !== 'string' || !/^[0-9a-f]{64}$/.test(expectedHash)) return false;
  return timingSafeEqual(Buffer.from(hash(candidate),'hex'), Buffer.from(expectedHash,'hex'));
}

async function authorization(request, verifyUser, secretHash) {
  const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
  if (sameHash(token, secretHash)) return 'automation';
  if (token && await verifyUser(token)) return 'admin';
  throw new HttpError(401, '게시 권한이 필요합니다.');
}

function recordUrls(post) {
  const pdf = post.pdfAsset ? path + '?asset=pdf&id=' + post.id : post.pdf;
  const thumbnail = post.thumbnailAsset ? path + '?asset=thumbnail&id=' + post.id : post.thumbnail;
  return {id:post.id, title:post.title, content:post.content, category:post.category,
    createdAt:post.createdAt, volume:post.volume, pdf, thumbnail, revision:post.revision,
    url:origin + '/#issue-report@' + encodeURIComponent(post.id)};
}

async function assetResponse(request, store, post, kind, attachment) {
  const file = kind === 'pdf' ? post.pdfAsset : post.thumbnailAsset;
  if (!file) return Response.redirect(origin + (kind === 'pdf' ? post.pdf : post.thumbnail), 302);
  const blob = await store.get(file.key, {type:'arrayBuffer'});
  if (!blob) throw new HttpError(404, '첨부파일을 찾을 수 없습니다.');
  const responseHeaders = new Headers(headers);
  const base = 'SAELOGOCHIM_ISSUE_BRIEF_' + post.createdAt.slice(0,10).replaceAll('-','');
  responseHeaders.set('content-type', file.mime);
  responseHeaders.set('content-disposition', (attachment ? 'attachment' : 'inline') + '; filename="' +
    base + (kind === 'thumbnail' ? '_thumbnail' : '') + '.' + file.extension + '"');
  responseHeaders.set('content-security-policy', "default-src 'none'; frame-ancestors 'self'");
  return new Response(request.method === 'HEAD' ? null : blob, {headers:responseHeaders});
}

async function bodyFrom(request) {
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
    throw new HttpError(415, 'JSON 형식이 필요합니다.');
  }
  if (Number(request.headers.get('content-length')) > maxRequest) throw new HttpError(413,'요청이 너무 큽니다.');
  if (!request.body) throw new HttpError(400,'본문이 필요합니다.');
  let size = 0;
  const chunks = [];
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    if (size > maxRequest) throw new HttpError(413,'요청이 너무 큽니다.');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {}
  throw new HttpError(400,'JSON 본문을 확인하세요.');
}

async function saveFile(store, file) {
  const key = 'files/' + hash(file.bytes) + '.' + file.extension;
  await store.set(key, file.bytes, {onlyIfNew:true});
  return {key, mime:file.mime, extension:file.extension};
}

export function createHandler({store, verifyUser, secret, secretHash = secret ? hash(secret) : null, expectedOrigin = origin}) {
  return async function handle(request) {
    try {
      const url = new URL(request.url);
      const {method} = request;
      if (!['GET','HEAD','POST','PATCH','DELETE'].includes(method)) throw new HttpError(405,'지원하지 않는 요청입니다.');
      const reading = method === 'GET' || method === 'HEAD';
      let mode;
      let body;
      if (!reading) {
        if (url.origin !== expectedOrigin) throw new HttpError(403,'운영 도메인에서만 게시할 수 있습니다.');
        mode = await authorization(request, verifyUser, secretHash);
        if (mode === 'automation' && method !== 'POST') throw new HttpError(403,'자동 게시 권한은 새 글 등록에만 사용됩니다.');
        body = await bodyFrom(request);
      }
      if (reading && url.searchParams.has('admin')) {
        if (await authorization(request, verifyUser, secretHash) !== 'admin') throw new HttpError(403,'관리자 권한이 필요합니다.');
        return json({administrator:true});
      }
      const current = await store.getWithMetadata(registryKey, { type:'json' });
      const records = current?.data ?? [{...seed, revision:'initial'}];
      if (reading) {
        const id = url.searchParams.get('id');
        const kind = url.searchParams.get('asset');
        const post = records.find(entry => entry.id === id);
        if (id && !post) throw new HttpError(404,'게시물을 찾을 수 없습니다.');
        if (kind) {
          if (!post || !['pdf','thumbnail'].includes(kind)) throw new HttpError(404,'첨부파일을 찾을 수 없습니다.');
          return assetResponse(request,store,post,kind,url.searchParams.get('download') === '1');
        }
        if (method === 'HEAD') return new Response(null,{headers});
        return json(post ? recordUrls(post) : {posts:records.map(recordUrls)});
      }
      const old = records.find(post => post.id === body.id);
      if (method !== 'POST' && !old) throw new HttpError(404,'게시물을 찾을 수 없습니다.');
      if (old && method !== 'POST' && body.revision !== old.revision) throw new HttpError(409,'게시물이 변경되었습니다. 목록을 새로 고침하세요.');
      let next = records;
      let post;
      if (method === 'DELETE') {
        next = records.filter(entry => entry.id !== old.id);
      } else {
        const issueDate = date(body.date);
        const title = text(body.title,160,'제목');
        const volume = text(body.volume,60,'회차');
        const content = text(body.summary,3000,'요약');
        const category = text(body.category || '산업전망',40,'분류');
        const topicKey = topic(title);
        if (!topicKey) throw new HttpError(400,'제목에 주제를 입력하세요.');
        const duplicate = records.find(entry => (method === 'POST' || entry.id !== old.id) &&
          entry.createdAt.startsWith(issueDate) && topic(entry.title) === topicKey);
        if (duplicate) {
          if (method === 'POST' && mode === 'automation') return json({result:'already_published', post:recordUrls(duplicate)});
          throw new HttpError(409,'같은 날짜와 주제의 게시물이 이미 있습니다.');
        }
        const pdf = body.pdf ? decode(body.pdf,maxPDF,'PDF') : null;
        const thumbnail = body.thumbnail ? decode(body.thumbnail,maxImage,'썸네일') : null;
        if (method === 'POST' && (!pdf || !thumbnail)) throw new HttpError(400,'PDF와 대표 썸네일이 모두 필요합니다.');
        const [pdfAsset, thumbnailAsset] = await Promise.all([
          pdf ? saveFile(store,pdf) : old?.pdfAsset,
          thumbnail ? saveFile(store,thumbnail) : old?.thumbnailAsset
        ]);
        post = {...(method === 'PATCH' ? old : {}), title, volume, content, category,
          createdAt:issueDate+'T00:00:00+09:00', pdfAsset, thumbnailAsset,
          id:method === 'PATCH' ? old.id : 'issue-brief-'+issueDate+'-'+hash(topicKey).slice(0,16),
          revision:randomUUID()};
        next = records.filter(entry => entry.id !== post.id).concat(post);
      }
      const written = await store.setJSON(registryKey, next, current ? {onlyIfMatch:current.etag} : {onlyIfNew:true});
      if (!written.modified) throw new HttpError(409,'동시에 변경되었습니다. 새로 고침하고 다시 시도하세요.');
      return json(post ? {result:method === 'POST' ? 'published':'updated',post:recordUrls(post)} : {result:'deleted'},
        method === 'POST' ? 201 : 200);
    } catch (error) {
      if (error instanceof HttpError) return json({error:error.message},error.status);
      console.error('Issue Brief storage or identity request failed:', error.name);
      return json({error:'잠시 후 다시 시도하세요.'},503);
    }
  };
}

export default async function handle(request) {
  const requestedOrigin = new URL(request.url).origin;
  // The verified public custom domain must read the same published issue catalog.
  // Keep publication writes restricted to the existing canonical API origin.
  const useProduction = requestedOrigin === origin
    || (requestedOrigin === 'https://gotosaelo.com' && ['GET','HEAD'].includes(request.method));
  const store = getStore({name:useProduction ? 'issue-briefs-v1' : 'issue-briefs-preview-v1',consistency:'strong'});
  const config = useProduction && request.headers.has('authorization')
    ? await getStore({name:'issue-brief-config-v1',consistency:'strong'}).get('credentials',{type:'json'})
    : null;
  return createHandler({
    store,
    secret:process.env.ISSUE_BRIEF_PUBLISH_TOKEN,
    secretHash:config?.publisherHash,
    verifyUser:async token => {
      const email = process.env.ISSUE_BRIEF_ADMIN_EMAIL?.trim().toLowerCase();
      const emailHash = config?.adminEmailHash ?? (email ? hash(email) : null);
      if (!emailHash) return false;
      const response = await fetch(origin+'/.netlify/identity/user', {
        headers:{authorization:'Bearer '+token}, redirect:'error', signal:AbortSignal.timeout(6000)
      });
      if (!response.ok) return false;
      const user = await response.json();
      return Boolean(user.email_confirmed_at ?? user.confirmed_at) && sameHash(user.email?.toLowerCase(), emailHash);
    }
  })(request);
}
