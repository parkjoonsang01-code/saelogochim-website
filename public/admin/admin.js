const api = '/.netlify/functions/issue-briefs';
const byId = id => document.getElementById(id);
const form = byId('form');
const list = byId('posts');
const identity = window.netlifyIdentity;
let editing;
let user;

function status(text) { byId('status').textContent = text; }

async function authorized(method, body) {
  const token = await user.jwt();
  const response = await fetch(api, {method, headers:{
    'content-type':'application/json', authorization:'Bearer '+token
  }, body:JSON.stringify(body)});
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '요청을 완료하지 못했습니다.');
  return result;
}

function action(text, callback) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = text;
  button.onclick = callback;
  return button;
}

async function reload() {
  const response = await fetch(api, {cache:'no-store'});
  if (!response.ok) throw new Error('게시물 목록을 불러오지 못했습니다.');
  const {posts} = await response.json();
  list.replaceChildren();
  for (const post of posts.sort((a,b)=>b.createdAt.localeCompare(a.createdAt))) {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.href = post.url;
    link.textContent = post.createdAt.slice(0,10)+' · '+post.title;
    item.append(link, action('수정',()=>showForm(post)), action('삭제',async event=>{
      if (!confirm('「'+post.title+'」 게시물을 목록에서 삭제하시겠습니까?')) return;
      event.currentTarget.disabled = true;
      try {
        await authorized('DELETE',{id:post.id,revision:post.revision});
        form.hidden = true;
        await reload();
        status('게시물을 삭제했습니다.');
      } catch (error) { status(error.message); await reload().catch(()=>{}); }
    }));
    list.append(item);
  }
}

function showForm(post) {
  form.reset();
  editing = post;
  byId('form-title').textContent = post ? '게시물 수정' : '게시물 작성';
  const fields = form.elements;
  fields.title.value = post?.title ?? '';
  fields.date.value = post?.createdAt.slice(0,10) ?? new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(new Date());
  fields.volume.value = post?.volume ?? '';
  fields.category.value = post?.category ?? '산업전망';
  fields.summary.value = post?.content ?? '';
  fields.pdf.required = !post;
  fields.thumbnail.required = !post;
  form.hidden = false;
  fields.title.focus();
}

function encodeFile(file, limit) {
  if (!file) return Promise.resolve(undefined);
  if (file.size > limit) return Promise.reject(new Error('첨부파일 크기 제한을 확인하세요.'));
  return new Promise((resolve,reject)=>{
    const reader = new FileReader();
    reader.onload = ()=>resolve(String(reader.result).split(',')[1]);
    reader.onerror = ()=>reject(new Error('첨부파일을 읽을 수 없습니다.'));
    reader.readAsDataURL(file);
  });
}

form.addEventListener('submit',async event=>{
  event.preventDefault();
  const submit = form.querySelector('[type=submit]');
  submit.disabled = true;
  try {
    const fields = form.elements;
    const [pdf,thumbnail] = await Promise.all([
      encodeFile(fields.pdf.files[0],2_850_000),encodeFile(fields.thumbnail.files[0],1_050_000)
    ]);
    await authorized(editing?'PATCH':'POST',{
      id:editing?.id, revision:editing?.revision, title:fields.title.value,
      date:fields.date.value, volume:fields.volume.value, category:fields.category.value,
      summary:fields.summary.value, pdf, thumbnail
    });
    form.hidden = true;
    await reload();
    status('공개 게시물을 저장했습니다.');
  } catch (error) { status(error.message); } finally { submit.disabled = false; }
});

async function setUser(account) {
  user = account;
  byId('workspace').hidden = true;
  byId('login').hidden = !!user;
  byId('logout').hidden = !user;
  form.hidden = true;
  status(user ? '' : '관리자 계정으로 로그인하세요.');
  if (user) {
    try {
      const response = await fetch(api+'?admin=1',{headers:{authorization:'Bearer '+await user.jwt()}});
      if (!response.ok) throw new Error('승인된 관리자 계정으로 로그인하세요.');
      await reload();
      byId('workspace').hidden = false;
    } catch (error) { status(error.message); }
  }
}

byId('create').onclick = ()=>showForm();
byId('cancel').onclick = ()=>{form.hidden = true;};
if (!identity) {
  status('로그인 구성 요소를 불러오지 못했습니다.');
  byId('login').disabled = true;
} else {
  byId('login').onclick = ()=>identity.open('login');
  byId('logout').onclick = ()=>identity.logout();
  identity.on('init',setUser);
  identity.on('login',account=>{identity.close();setUser(account);});
  identity.on('logout',()=>setUser(null));
  identity.on('error',()=>status('로그인 오류가 발생했습니다. 계정 상태를 확인하세요.'));
}
