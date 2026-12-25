(() => {
  const API_URL = '/api/admin';
  const PASS_KEY = 'gotosaelo_admin_pw';
  const MAX_PDF = 2_850_000;
  const MAX_IMAGE = 1_050_000;

  const SOURCES = [
    '대전일자리경제진흥원', '대전정보문화산업진흥원', '대전테크노파크', '대덕연구개발특구',
    'K-Startup', '기업마당', '중소벤처기업부', '중소벤처24', '중소벤처기업진흥공단',
    '소상공인24', 'SMTECH', 'IRIS', 'NTIS', '중소기업기술정보진흥원',
    '한국산업기술진흥원', '한국산업기술기획평가원', '정보통신산업진흥원', 'KOTRA',
    '수출지원기반활용사업', '창업진흥원', '한국발명진흥회', '한국데이터산업진흥원',
    '창조경제혁신센터', '판판대로', '한국보건산업진흥원', '한국디자인진흥원',
    '한국환경산업기술원', '스마트공장 사업관리시스템', '한국벤처투자', '산업통상부',
    '한국산업단지공단', '한국로봇산업진흥원', '문화체육관광부', '국민체육진흥공단'
  ];

  const byId = id => document.getElementById(id);
  let password = '';
  let editingIssue = null;
  let issueCache = [];
  let briefingCache = [];

  function todayKST() {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
  }

  function showStatus(message, type = 'info') {
    const el = byId('status');
    if (!message) {
      el.hidden = true;
      el.textContent = '';
      el.className = 'status';
      return;
    }
    el.hidden = false;
    el.textContent = message;
    el.className = 'status' + (type === 'ok' ? ' ok' : type === 'err' ? ' err' : '');
  }

  function bytesToBase64(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function utf8ToBase64(str) {
    return bytesToBase64(new TextEncoder().encode(str));
  }

  async function sha256Hex(buffer) {
    const hash = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  async function apiCall(payload) {
    const res = await fetch(API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${password}`
      },
      body: JSON.stringify(payload),
      cache: 'no-store'
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `요청 실패 (HTTP ${res.status})`);
    }
    return data;
  }

  async function fileToPngBytes(file) {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const isPng = bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47;
    if (isPng) {
      if (bytes.length > MAX_IMAGE) throw new Error('썸네일 파일이 1.05 MB를 초과합니다.');
      return bytes;
    }
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = () => reject(new Error('이미지 파일을 읽을 수 없습니다.'));
        i.src = url;
      });
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      canvas.getContext('2d').drawImage(img, 0, 0);
      const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
      const out = new Uint8Array(await blob.arrayBuffer());
      if (out.length > MAX_IMAGE) throw new Error('변환된 PNG 썸네일이 1.05 MB를 초과합니다. 이미지 크기를 줄여 주세요.');
      return out;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function renderIssues() {
    const listEl = byId('issue-list');
    listEl.replaceChildren();
    if (!issueCache.length) {
      listEl.innerHTML = '<li class="empty">등록된 IssueBrief 게시물이 없습니다.</li>';
      return;
    }
    for (const post of issueCache) {
      const li = document.createElement('li');
      li.className = 'item-row';
      li.innerHTML = `
        <div class="item-main">
          <div class="item-info">
            <div class="item-meta">${escapeHtml(post.date)} · ${escapeHtml(post.volume || '')} · ${escapeHtml(post.category || '')}</div>
            <div class="item-title">${escapeHtml(post.title || '')}</div>
          </div>
          <div class="item-btns"></div>
        </div>`;
      const btns = li.querySelector('.item-btns');
      btns.append(
        makeBtn('수정', 'btn-ghost', () => openIssueForm(post)),
        makeBtn('삭제', 'btn-danger', e => deleteIssue(post, e.currentTarget))
      );
      listEl.append(li);
    }
  }

  function renderBriefings() {
    const listEl = byId('briefing-list');
    listEl.replaceChildren();
    if (!briefingCache.length) {
      listEl.innerHTML = '<li class="empty">등록된 지원사업 브리핑이 없습니다.</li>';
      return;
    }
    for (const item of briefingCache) {
      const li = document.createElement('li');
      li.className = 'item-row';
      li.innerHTML = `
        <div class="item-main">
          <div class="item-info">
            <div class="item-meta">briefings/${escapeHtml(item.date)}.json</div>
            <div class="item-title">${escapeHtml(item.date)} 정부지원사업 브리핑</div>
          </div>
          <div class="item-btns"></div>
        </div>
        <ul class="sub-list" hidden></ul>`;
      const btns = li.querySelector('.item-btns');
      const subList = li.querySelector('.sub-list');
      btns.append(
        makeBtn('공고 보기 / 개별 삭제', 'btn-ghost', e => toggleBriefingNotices(item, subList, e.currentTarget)),
        makeBtn('날짜 전체 삭제', 'btn-danger', e => deleteBriefingDay(item, e.currentTarget))
      );
      listEl.append(li);
    }
  }

  async function loadAll() {
    byId('issue-list').innerHTML = '<li class="empty">불러오는 중...</li>';
    byId('briefing-list').innerHTML = '<li class="empty">불러오는 중...</li>';
    const data = await apiCall({ action: 'list' });
    issueCache = data.issues || [];
    briefingCache = data.briefings || [];
    renderIssues();
    renderBriefings();
  }

  function openIssueForm(post = null) {
    editingIssue = post;
    const form = byId('issue-form');
    form.reset();
    byId('issue-form-title').textContent = post ? `IssueBrief 수정 (${post.date})` : '새 IssueBrief 작성';
    form.elements.date.value = post?.date || todayKST();
    form.elements.date.readOnly = Boolean(post);
    form.elements.volume.value = post?.volume || '';
    form.elements.title.value = post?.title || '';
    form.elements.category.value = post?.category || '산업전망';
    form.elements.summary.value = post?.summary || '';
    form.elements.pdf.required = !post;
    form.elements.thumbnail.required = !post;
    byId('issue-file-hint').textContent = post
      ? '수정 시 PDF/썸네일을 선택하지 않으면 기존 파일이 유지됩니다.'
      : '새 게시물은 PDF와 대표 썸네일 파일이 모두 필요합니다.';
    form.hidden = false;
    form.elements.title.focus();
  }

  async function saveIssue(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const submitBtn = form.querySelector('[type=submit]');
    submitBtn.disabled = true;
    showStatus('IssueBrief 저장 및 자동 배포 준비 중...');
    try {
      const d = form.elements.date.value.trim();
      if (!/^20\d{2}-\d{2}-\d{2}$/.test(d)) throw new Error('발행일 형식은 YYYY-MM-DD입니다.');
      if (d <= '2026-12-11') throw new Error('2026-12-12 이후 날짜만 등록할 수 있습니다.');

      const changes = [];
      let pdfSha256 = editingIssue?.pdfSha256 || '';
      let thumbnailSha256 = editingIssue?.thumbnailSha256 || '';

      const pdfFile = form.elements.pdf.files[0];
      if (pdfFile) {
        const pdfBuf = await pdfFile.arrayBuffer();
        const pdfBytes = new Uint8Array(pdfBuf);
        if (pdfBytes.length > MAX_PDF) throw new Error('PDF 크기는 2.85 MB 이하여야 합니다.');
        if (!new TextDecoder().decode(pdfBytes.subarray(0, 5)).startsWith('%PDF-')) {
          throw new Error('유효한 PDF 파일이 아닙니다.');
        }
        pdfSha256 = await sha256Hex(pdfBuf);
        changes.push({ path: `public/issue-brief/files/${d}.pdf`, contentBase64: bytesToBase64(pdfBytes) });
      } else if (!editingIssue) {
        throw new Error('PDF 파일을 선택하세요.');
      }

      const thumbFile = form.elements.thumbnail.files[0];
      if (thumbFile) {
        const pngBytes = await fileToPngBytes(thumbFile);
        thumbnailSha256 = await sha256Hex(pngBytes.buffer);
        changes.push({ path: `public/issue-brief/files/${d}.png`, contentBase64: bytesToBase64(pngBytes) });
      } else if (!editingIssue) {
        throw new Error('대표 썸네일 파일을 선택하세요.');
      }

      const meta = {
        date: d,
        title: form.elements.title.value.trim(),
        volume: form.elements.volume.value.trim(),
        category: form.elements.category.value.trim(),
        summary: form.elements.summary.value.trim(),
        pdfSha256,
        thumbnailSha256
      };
      changes.push({
        path: `issue-briefs/${d}.json`,
        contentBase64: utf8ToBase64(JSON.stringify(meta, null, 2) + '\n')
      });

      await apiCall({
        action: 'commit',
        message: `admin: ${editingIssue ? 'update' : 'publish'} issue brief ${d}`,
        changes
      });
      form.hidden = true;
      editingIssue = null;
      await loadAll();
      showStatus(`「${meta.title}」 저장 완료! 약 30~60초 후 gotosaelo.com에 자동 배포됩니다.`, 'ok');
    } catch (err) {
      showStatus(err.message, 'err');
    } finally {
      submitBtn.disabled = false;
    }
  }

  async function deleteIssue(post, btn) {
    if (!confirm(`「${post.title}」 (${post.date}) IssueBrief를 삭제하시겠습니까?\n삭제 후 약 30~60초 뒤 홈페이지에서 제거됩니다.`)) return;
    btn.disabled = true;
    showStatus(`IssueBrief (${post.date}) 삭제 중...`);
    try {
      await apiCall({
        action: 'commit',
        message: `admin: delete issue brief ${post.date}`,
        changes: [
          { path: `issue-briefs/${post.date}.json`, delete: true },
          { path: `public/issue-brief/files/${post.date}.pdf`, delete: true },
          { path: `public/issue-brief/files/${post.date}.png`, delete: true }
        ]
      });
      byId('issue-form').hidden = true;
      await loadAll();
      showStatus(`「${post.title}」 삭제 완료! 약 30~60초 후 gotosaelo.com에 자동 반영됩니다.`, 'ok');
    } catch (err) {
      showStatus(err.message, 'err');
      btn.disabled = false;
    }
  }

  function parseBriefingText(raw) {
    let text = raw.trim();
    if (text.startsWith('JSON_START')) text = text.slice(10).trim();
    const arr = JSON.parse(text);
    if (!Array.isArray(arr)) throw new Error('브리핑 JSON은 배열 형식이어야 합니다.');
    return arr;
  }

  async function toggleBriefingNotices(item, subList, btn) {
    if (!subList.hidden) {
      subList.hidden = true;
      btn.textContent = '공고 보기 / 개별 삭제';
      return;
    }
    btn.disabled = true;
    try {
      const { raw } = await apiCall({ action: 'read_briefing', date: item.date });
      const notices = parseBriefingText(raw);
      subList.replaceChildren();
      if (!notices.length) {
        subList.innerHTML = '<li class="empty">등록된 공고가 없습니다.</li>';
      } else {
        notices.forEach((n, idx) => {
          const row = document.createElement('li');
          row.className = 'sub-item';
          const endText = n.rolling ? '상시' : (n.end || '-');
          row.innerHTML = `<div><strong>[${escapeHtml(n.source || '')}]</strong> <a href="${escapeHtml(n.url || '#')}" target="_blank" rel="noopener noreferrer">${escapeHtml(n.title || '')}</a> <span class="hint">(${escapeHtml(endText)})</span></div>`;
          row.append(makeBtn('삭제', 'btn-danger', e => deleteSingleNotice(item, notices, idx, e.currentTarget, subList, btn)));
          subList.append(row);
        });
      }
      subList.hidden = false;
      btn.textContent = `공고 닫기 (${notices.length}건)`;
    } catch (err) {
      showStatus(err.message, 'err');
    } finally {
      btn.disabled = false;
    }
  }

  async function deleteSingleNotice(item, notices, idx, delBtn, subList, toggleBtn) {
    const target = notices[idx];
    if (!confirm(`「${target.title}」 공고 1건을 삭제하시겠습니까?`)) return;
    delBtn.disabled = true;
    showStatus('개별 공고 삭제 중...');
    try {
      const next = notices.filter((_, i) => i !== idx);
      if (next.length === 0) {
        await apiCall({
          action: 'commit',
          message: `admin: delete empty briefing ${item.date}`,
          changes: [{ path: item.path, delete: true }]
        });
        await loadAll();
      } else {
        await apiCall({
          action: 'commit',
          message: `admin: remove notice from briefing ${item.date}`,
          changes: [{
            path: item.path,
            contentBase64: utf8ToBase64(JSON.stringify(next, null, 2) + '\n')
          }]
        });
        subList.hidden = true;
        await toggleBriefingNotices(item, subList, toggleBtn);
      }
      showStatus(`「${target.title}」 삭제 완료! 약 30~60초 후 gotosaelo.com에 자동 반영됩니다.`, 'ok');
    } catch (err) {
      showStatus(err.message, 'err');
      delBtn.disabled = false;
    }
  }

  async function deleteBriefingDay(item, btn) {
    if (!confirm(`${item.date} 정부지원사업 브리핑 전체를 삭제하시겠습니까?`)) return;
    btn.disabled = true;
    showStatus(`${item.date} 브리핑 삭제 중...`);
    try {
      await apiCall({
        action: 'commit',
        message: `admin: delete briefing ${item.date}`,
        changes: [{ path: item.path, delete: true }]
      });
      await loadAll();
      showStatus(`${item.date} 브리핑 삭제 완료! 약 30~60초 후 gotosaelo.com에 자동 반영됩니다.`, 'ok');
    } catch (err) {
      showStatus(err.message, 'err');
      btn.disabled = false;
    }
  }

  async function saveNotice(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const submitBtn = form.querySelector('[type=submit]');
    submitBtn.disabled = true;
    showStatus('지원사업 공고 게시 중...');
    try {
      const f = form.elements;
      const d = f.date.value.trim();
      const url = f.url.value.trim();
      if (!url.startsWith('https://')) throw new Error('공고 원문 URL은 https://로 시작해야 합니다.');
      const rolling = f.rolling.checked;
      const end = f.end.value.trim() || null;
      if (!rolling && !end) throw new Error('마감일을 입력하거나 상시 모집을 체크하세요.');

      const entry = {
        source: f.source.value,
        title: f.title.value.trim(),
        target: f.target.value.trim(),
        support: f.support.value.trim(),
        url,
        start: null,
        end,
        rolling
      };
      const { raw } = await apiCall({ action: 'read_briefing', date: d });
      const list = parseBriefingText(raw);
      if (list.some(item => item.url === entry.url)) {
        throw new Error('해당 날짜 브리핑에 동일한 공고 URL이 이미 등록되어 있습니다.');
      }
      list.unshift(entry);
      await apiCall({
        action: 'commit',
        message: `admin: add support notice (${d})`,
        changes: [{
          path: `briefings/${d}.json`,
          contentBase64: utf8ToBase64(JSON.stringify(list, null, 2) + '\n')
        }]
      });
      form.hidden = true;
      form.reset();
      await loadAll();
      showStatus(`「${entry.title}」 게시 완료! 약 30~60초 후 gotosaelo.com에 자동 배포됩니다.`, 'ok');
    } catch (err) {
      showStatus(err.message, 'err');
    } finally {
      submitBtn.disabled = false;
    }
  }

  async function saveJsonBriefing(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const submitBtn = form.querySelector('[type=submit]');
    submitBtn.disabled = true;
    showStatus('브리핑 JSON 게시 중...');
    try {
      const d = form.elements.date.value.trim();
      const arr = parseBriefingText(form.elements.payload.value);
      if (!arr.length) throw new Error('최소 1건 이상의 공고가 필요합니다.');
      await apiCall({
        action: 'commit',
        message: `admin: publish briefing ${d}`,
        changes: [{
          path: `briefings/${d}.json`,
          contentBase64: utf8ToBase64(JSON.stringify(arr, null, 2) + '\n')
        }]
      });
      form.hidden = true;
      form.reset();
      await loadAll();
      showStatus(`${d} 브리핑 (${arr.length}건) 게시 완료! 약 30~60초 후 gotosaelo.com에 자동 배포됩니다.`, 'ok');
    } catch (err) {
      showStatus(err.message, 'err');
    } finally {
      submitBtn.disabled = false;
    }
  }

  function makeBtn(text, cls, onclick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.textContent = text;
    b.onclick = onclick;
    return b;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  async function authenticate(candidatePassword, remember) {
    password = candidatePassword.trim();
    showStatus('관리자 비밀번호 확인 중...');
    try {
      const info = await apiCall({ action: 'login' });
      if (remember) {
        localStorage.setItem(PASS_KEY, password);
      } else {
        localStorage.removeItem(PASS_KEY);
        sessionStorage.setItem(PASS_KEY, password);
      }
      byId('user-badge').textContent = `관리자 (${info.login})`;
      byId('login-card').hidden = true;
      byId('user-bar').hidden = false;
      byId('workspace').hidden = false;
      showStatus('');
      await loadAll();
    } catch (err) {
      password = '';
      localStorage.removeItem(PASS_KEY);
      sessionStorage.removeItem(PASS_KEY);
      byId('login-card').hidden = false;
      byId('user-bar').hidden = true;
      byId('workspace').hidden = true;
      showStatus(err.message, 'err');
    }
  }

  function init() {
    const sel = byId('source-select');
    SOURCES.forEach(s => {
      const opt = document.createElement('option');
      opt.value = s;
      opt.textContent = s;
      sel.append(opt);
    });

    byId('login-form').addEventListener('submit', e => {
      e.preventDefault();
      authenticate(byId('password-input').value, byId('remember-login').checked);
    });

    byId('logout').onclick = () => {
      password = '';
      localStorage.removeItem(PASS_KEY);
      sessionStorage.removeItem(PASS_KEY);
      byId('password-input').value = '';
      byId('workspace').hidden = true;
      byId('user-bar').hidden = true;
      byId('login-card').hidden = false;
      showStatus('로그아웃되었습니다.');
    };

    byId('refresh-all').onclick = async () => {
      showStatus('목록을 새로 불러오는 중...');
      try {
        await loadAll();
        showStatus('최신 목록으로 갱신했습니다.', 'ok');
      } catch (err) {
        showStatus(err.message, 'err');
      }
    };

    document.querySelectorAll('.tab').forEach(tab => {
      tab.onclick = () => {
        const target = tab.dataset.tab;
        document.querySelectorAll('.tab').forEach(t => {
          const active = t.dataset.tab === target;
          t.classList.toggle('active', active);
          t.setAttribute('aria-selected', String(active));
        });
        byId('panel-issue').hidden = target !== 'issue';
        byId('panel-briefing').hidden = target !== 'briefing';
      };
    });

    byId('issue-create-btn').onclick = () => openIssueForm(null);
    byId('issue-cancel-btn').onclick = () => { byId('issue-form').hidden = true; editingIssue = null; };
    byId('issue-form').addEventListener('submit', saveIssue);

    byId('notice-create-btn').onclick = () => {
      byId('json-form').hidden = true;
      const f = byId('notice-form');
      f.reset();
      f.elements.date.value = todayKST();
      f.hidden = false;
      f.elements.title.focus();
    };
    byId('notice-cancel-btn').onclick = () => { byId('notice-form').hidden = true; };
    byId('notice-form').addEventListener('submit', saveNotice);

    byId('json-create-btn').onclick = () => {
      byId('notice-form').hidden = true;
      const f = byId('json-form');
      f.reset();
      f.elements.date.value = todayKST();
      f.hidden = false;
      f.elements.payload.focus();
    };
    byId('json-cancel-btn').onclick = () => { byId('json-form').hidden = true; };
    byId('json-form').addEventListener('submit', saveJsonBriefing);

    const saved = localStorage.getItem(PASS_KEY) || sessionStorage.getItem(PASS_KEY);
    if (saved) authenticate(saved, Boolean(localStorage.getItem(PASS_KEY)));
  }

  init();
})();
