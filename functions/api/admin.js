const OWNER = 'parkjoonsang01-code';
const REPO = 'saelogochim-website';
const BRANCH = 'main';
const API_BASE = `https://api.github.com/repos/${OWNER}/${REPO}`;

const ALLOWED_PATH = /^(?:issue-briefs\/20\d{2}-\d{2}-\d{2}\.json|public\/issue-brief\/files\/20\d{2}-\d{2}-\d{2}\.(?:pdf|png)|briefings\/20\d{2}-\d{2}-\d{2}\.json)$/;

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff'
};

function respond(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

async function sha256Bytes(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return new Uint8Array(buf);
}

async function constantTimeEqual(a, b) {
  const ha = await sha256Bytes(String(a || ''));
  const hb = await sha256Bytes(String(b || ''));
  let diff = 0;
  for (let i = 0; i < ha.length; i++) diff |= ha[i] ^ hb[i];
  return diff === 0;
}

function base64ToUtf8(b64) {
  const clean = String(b64 || '').replace(/\s+/g, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}

async function gh(token, path, options = {}) {
  const url = path.startsWith('https://') ? path : `${API_BASE}${path}`;
  const res = await fetch(url, {
    ...options,
    headers: {
      'Accept': 'application/vnd.github+json',
      'Authorization': `Bearer ${token}`,
      'User-Agent': 'gotosaelo-admin-pages-function',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    }
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.message || `GitHub API 오류 (HTTP ${res.status})`);
  }
  return data;
}

async function readTextFile(token, path) {
  const file = await gh(token, `/contents/${encodeURIComponent(path).replace(/%2F/g, '/')}?ref=${BRANCH}`);
  if (file.content) return base64ToUtf8(file.content);
  const blob = await gh(token, `/git/blobs/${file.sha}`);
  return base64ToUtf8(blob.content);
}

async function fileExists(token, path) {
  try {
    await gh(token, `/contents/${encodeURIComponent(path).replace(/%2F/g, '/')}?ref=${BRANCH}`);
    return true;
  } catch {
    return false;
  }
}

async function atomicCommit(token, message, changes) {
  if (!Array.isArray(changes) || !changes.length) {
    throw new Error('변경할 파일이 없습니다.');
  }
  for (const ch of changes) {
    if (!ch || typeof ch.path !== 'string' || !ALLOWED_PATH.test(ch.path)) {
      throw new Error(`허용되지 않은 파일 경로입니다: ${ch?.path}`);
    }
  }
  const ref = await gh(token, `/git/ref/heads/${BRANCH}`);
  const headSha = ref.object.sha;
  const headCommit = await gh(token, `/git/commits/${headSha}`);
  const baseTreeSha = headCommit.tree.sha;

  const treeItems = [];
  for (const ch of changes) {
    if (ch.delete) {
      if (await fileExists(token, ch.path)) {
        treeItems.push({ path: ch.path, mode: '100644', type: 'blob', sha: null });
      }
    } else {
      const blob = await gh(token, '/git/blobs', {
        method: 'POST',
        body: JSON.stringify({ content: ch.contentBase64, encoding: 'base64' })
      });
      treeItems.push({ path: ch.path, mode: '100644', type: 'blob', sha: blob.sha });
    }
  }
  if (!treeItems.length) throw new Error('삭제하거나 변경할 대상 파일이 없습니다.');

  const newTree = await gh(token, '/git/trees', {
    method: 'POST',
    body: JSON.stringify({ base_tree: baseTreeSha, tree: treeItems })
  });
  const newCommit = await gh(token, '/git/commits', {
    method: 'POST',
    body: JSON.stringify({ message: String(message || 'admin update').slice(0, 120), tree: newTree.sha, parents: [headSha] })
  });
  await gh(token, `/git/refs/heads/${BRANCH}`, {
    method: 'PATCH',
    body: JSON.stringify({ sha: newCommit.sha, force: false })
  });
  return newCommit.sha;
}

export async function onRequestPost(context) {
  try {
    const adminPassword = (context.env.ADMIN_PASSWORD || '').trim();
    const ghToken = (context.env.GITHUB_TOKEN || '').trim();
    if (!adminPassword || !ghToken) {
      return respond({ error: 'Cloudflare Pages 환경변수(ADMIN_PASSWORD, GITHUB_TOKEN)를 먼저 설정해 주세요.' }, 503);
    }

    const auth = context.request.headers.get('authorization') || '';
    const candidate = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (!candidate || !(await constantTimeEqual(candidate, adminPassword))) {
      return respond({ error: '관리자 비밀번호가 일치하지 않습니다.' }, 401);
    }

    const body = await context.request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return respond({ error: '잘못된 요청 형식입니다.' }, 400);
    }

    const { action } = body;

    if (action === 'login') {
      const [me, repo] = await Promise.all([
        gh(ghToken, 'https://api.github.com/user'),
        gh(ghToken, '')
      ]);
      if (!repo.permissions || !repo.permissions.push) {
        return respond({ error: 'Cloudflare에 등록된 GITHUB_TOKEN에 repo 쓰기 권한이 없습니다.' }, 403);
      }
      return respond({ ok: true, login: me.login });
    }

    if (action === 'list') {
      const [issueDir, briefingDir] = await Promise.all([
        gh(ghToken, `/contents/issue-briefs?ref=${BRANCH}`).catch(() => []),
        gh(ghToken, `/contents/briefings?ref=${BRANCH}`).catch(() => [])
      ]);

      const issueFiles = (Array.isArray(issueDir) ? issueDir : [])
        .filter(f => f.type === 'file' && /^20\d{2}-\d{2}-\d{2}\.json$/.test(f.name) && f.size > 0)
        .sort((a, b) => b.name.localeCompare(a.name));

      const issues = [];
      for (const f of issueFiles) {
        try {
          const parsed = JSON.parse(await readTextFile(ghToken, f.path));
          issues.push({ ...parsed, _path: f.path });
        } catch {}
      }

      const briefings = (Array.isArray(briefingDir) ? briefingDir : [])
        .filter(f => f.type === 'file' && /^20\d{2}-\d{2}-\d{2}\.json$/.test(f.name) && f.size > 0)
        .sort((a, b) => b.name.localeCompare(a.name))
        .map(f => ({ date: f.name.replace(/\.json$/, ''), path: f.path, size: f.size }));

      return respond({ issues, briefings });
    }

    if (action === 'read_briefing') {
      const path = `briefings/${body.date}.json`;
      if (!ALLOWED_PATH.test(path)) return respond({ error: '잘못된 날짜 형식입니다.' }, 400);
      if (!(await fileExists(ghToken, path))) return respond({ raw: '[]' });
      const raw = await readTextFile(ghToken, path);
      return respond({ raw });
    }

    if (action === 'commit') {
      const sha = await atomicCommit(ghToken, body.message, body.changes);
      return respond({ ok: true, sha });
    }

    return respond({ error: '지원하지 않는 작업입니다.' }, 400);
  } catch (err) {
    return respond({ error: err?.message || '처리 중 오류가 발생했습니다.' }, 500);
  }
}
