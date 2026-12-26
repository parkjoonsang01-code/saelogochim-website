// Website consultation intake; only a successfully verified, one-use ticket can trigger mail.
const MAIL_ENDPOINT = "https://script.google.com/macros/s/AKfycbzaCZH7CSKY_DcoPXnneEI0ukZ5K-UbJinWjf9ergfzsH3gdVrWFikDBWPwmMauT5OGVg/exec";
const ACCEPTED_ORIGINS = new Set(['https://gotosaelo.com','https://www.gotosaelo.com']);
const SERVICES = new Set(['MPTI 기업맞춤형 기술사업화 지원','GLOV 현지특화형 글로벌진출 지원','1STEP 역량강화형 전주기교육 지원','상담 후 결정']);
const REPLIES = new Set(['전화','이메일','편한 방법']);
const MAX_BODY = 32 * 1024;
const TTL = 2 * 60 * 1000;
const hex = bytes => Array.from(bytes, x => x.toString(16).padStart(2,'0')).join('');
const randomHex = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const sha = async value => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))));
function json(obj, status=200) {
  return new Response(JSON.stringify(obj), {status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
}
async function boundedText(request) {
  const len=Number(request.headers.get('content-length')||0);
  if (len>MAX_BODY || !request.body) throw Error('size');
  const reader=request.body.getReader(), decoder=new TextDecoder();
  let n=0, out='';
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if (done) break;
      n+=value.byteLength;
      if(n>MAX_BODY) {await reader.cancel();throw Error('size');}
      out+=decoder.decode(value,{stream:true});
    }
    return out+decoder.decode();
  } finally {reader.releaseLock();}
}
function parsedInput(raw) {
  const form=new URLSearchParams(raw);
  const field=(key,max,required=false)=>{
    const value=(form.get(key)||'').trim();
    if((required&&!value)||value.length>max) throw Error('invalid');
    return value;
  };
  if (field('bot-field',100) || form.get('consent')!=='yes') throw Error('invalid');
  const service=field('service',120,true), reply=field('reply_method',20,true);
  if(!SERVICES.has(service)||!REPLIES.has(reply)) throw Error('invalid');
  const fields=[
    {label:'상담 분야',value:service},
    {label:'기업·기관명',value:field('organization',120,true)},
    {label:'담당자명',value:field('contact_name',80,true)},
    {label:'연락처',value:field('phone',160,true)},
    {label:'희망 회신 방법',value:reply},
    {label:'문의 내용',value:field('message',3000,true)},
    {label:'개인정보 수집·이용 동의',value:'동의'}
  ];
  const receivedAt=new Date().toISOString();
  return {id:'SAE-'+crypto.randomUUID().slice(0,12),receivedAt,fields};
}
function queue(env) {
  if(!env.CONSULT_GATE) throw Error('missing binding');
  return env.CONSULT_GATE.get(env.CONSULT_GATE.idFromName('consultation-gate'));
}
async function gate(env, path, data) {
  const r=await queue(env).fetch('https://consultation-gate.internal/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  return {status:r.status,data:await r.json()};
}
export async function handleConsultation(request, env) {
  const path=new URL(request.url).pathname;
  if (request.method!=='POST') return json({ok:false},405);
  if(path==='/api/consultation/verify') {
    try {
      if(!request.headers.get('content-type')?.startsWith('application/json')) return json({ok:false},415);
      const data=JSON.parse(await boundedText(request));
      if(typeof data.ticket!=='string'||!/^[0-9a-f]{64}$/.test(data.ticket)||typeof data.payload!=='string'||data.payload.length>16000) return json({ok:false},400);
      const r=await gate(env,'verify',{ticket:data.ticket,digest:await sha(data.payload)});
      return json(r.data,r.status);
    } catch {return json({ok:false},400);}
  }
  if(path!=='/api/consultation') return json({ok:false},404);
  if(!ACCEPTED_ORIGINS.has(request.headers.get('origin'))||!request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')) return json({ok:false,error:'invalid-request'},403);
  let data;
  try {data=parsedInput(await boundedText(request));} catch {return json({ok:false,error:'invalid-form'},400);}
  try {
    const payload=JSON.stringify(data);
    const r=await gate(env,'issue',{digest:await sha(payload),ip:request.headers.get('CF-Connecting-IP')||'unknown'});
    if(r.status!==200||!r.data.ticket) return json({ok:false,error:'try-later'},r.status===429?429:503);
    const response=await fetch(MAIL_ENDPOINT,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticket:r.data.ticket,payload}),redirect:'follow'});
    const result=await response.json();
    if(!response.ok||result.ok!==true||result.id!==data.id) return json({ok:false,error:'mail-not-confirmed'},502);
    return json({ok:true,id:data.id});
  } catch {return json({ok:false,error:'mail-not-confirmed'},503);}
}
// Stores only salted IP hashes, counts and short-lived ticket hashes; never stores inquiry content.
export class ConsultationGate {
  constructor(ctx,env) {
    this.ctx=ctx;
    this.sql=ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS tickets (ticket TEXT PRIMARY KEY, digest TEXT NOT NULL, expires INTEGER NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS counts (day TEXT NOT NULL, bucket TEXT NOT NULL, amount INTEGER NOT NULL, PRIMARY KEY(day,bucket))');
    this.sql.exec('CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL)');
    this.sql.exec("INSERT OR IGNORE INTO settings VALUES ('salt',?)",randomHex());
  }
  async fetch(request) {
    const p=new URL(request.url).pathname;
    if(request.method!=='POST') return json({ok:false},405);
    const v=await request.json(), now=Date.now();
    if(!/^[0-9a-f]{64}$/.test(v.digest||'')) return json({ok:false},400);
    if(p==='/verify') {
      if(!/^[0-9a-f]{64}$/.test(v.ticket||'')) return json({ok:false},400);
      const key=await sha(v.ticket);
      const removed=this.sql.exec('DELETE FROM tickets WHERE ticket=? AND digest=? AND expires>? RETURNING ticket',key,v.digest,now).toArray();
      return removed.length===1?json({ok:true}):json({ok:false},403);
    }
    if(p!=='/issue'||typeof v.ip!=='string'||v.ip.length>128) return json({ok:false},400);
    const day=new Date(now+9*3600000).toISOString().slice(0,10);
    const salt=this.sql.exec("SELECT value FROM settings WHERE name='salt'").one().value;
    const bucket=await sha(salt+day+v.ip), ticket=randomHex(), key=await sha(ticket);
    return this.ctx.storage.transactionSync(()=>{
      this.sql.exec('DELETE FROM tickets WHERE expires<=?',now);
      this.sql.exec('DELETE FROM counts WHERE day<>?',day);
      for(const [b,limit] of [['global',40],[bucket,5]]) {
        const n=this.sql.exec('SELECT amount FROM counts WHERE day=? AND bucket=?',day,b).toArray()[0]?.amount||0;
        if(n>=limit) return json({ok:false},429);
      }
      for(const b of ['global',bucket]) this.sql.exec('INSERT INTO counts VALUES (?,?,1) ON CONFLICT(day,bucket) DO UPDATE SET amount=amount+1',day,b);
      this.sql.exec('INSERT INTO tickets VALUES (?,?,?)',key,v.digest,now+TTL);
      return json({ok:true,ticket});
    });
  }
}
