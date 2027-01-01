// Keep every PDF page in normal document flow, including on mobile browsers
// that do not implement embedded PDF scrolling.
const container = document.getElementById('reader-pages');
const status = document.getElementById('reader-status');
const error = document.getElementById('reader-error');
const bases = [
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/',
  'https://unpkg.com/pdfjs-dist@4.10.38/'
];

async function openPDF(url) {
  let lastError;
  for (const base of bases) {
    let task;
    try {
      const pdfjs = await import(base + 'legacy/build/pdf.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc = base + 'legacy/build/pdf.worker.mjs';
      task = pdfjs.getDocument({
        url, isEvalSupported: false,
        cMapUrl: base + 'cmaps/', cMapPacked: true,
        standardFontDataUrl: base + 'standard_fonts/'
      });
      return await task.promise;
    } catch (err) {
      lastError = err;
      if (task) await task.destroy().catch(() => {});
    }
  }
  throw lastError || new Error('PDF load failed');
}

async function showPDF() {
  const documentPDF = await openPDF(container.dataset.pdf);
  // Reserve the correct dimensions for each page before rendering, so scrolling
  // remains stable as pages load; render in reading order / near the viewport.
  const pages = [];
  for (let number = 1; number <= documentPDF.numPages; number++) {
    const page = await documentPDF.getPage(number);
    const viewport = page.getViewport({scale: 1});
    const shell = document.createElement('figure');
    shell.className = 'reader-page';
    shell.setAttribute('aria-label', number + '페이지');
    const placeholder = document.createElement('div');
    placeholder.className = 'reader-placeholder';
    placeholder.style.aspectRatio = viewport.width + ' / ' + viewport.height;
    placeholder.textContent = number + '페이지 불러오는 중…';
    shell.append(placeholder);
    container.append(shell);
    pages.push({page, viewport, shell, placeholder, number, state: 'waiting'});
  }
  status.textContent = documentPDF.numPages + '페이지 · 아래로 스크롤하여 열람';
  const queue = [];
  let running = false;
  async function render(row) {
    row.state = 'rendering';
    // Render at useful high-DPI resolution, with a bounded memory footprint.
    const displayWidth = Math.max(320, Math.min(980, row.shell.clientWidth || container.clientWidth));
    const scale = Math.min(displayWidth * Math.min(2, window.devicePixelRatio || 1.5) / row.viewport.width,
      Math.sqrt(4000000 / (row.viewport.width * row.viewport.height)));
    const viewport = row.page.getViewport({scale});
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', '원문 ' + row.number + '페이지');
    await row.page.render({canvasContext: canvas.getContext('2d', {alpha: false}), viewport}).promise;
    row.placeholder.replaceWith(canvas);
    row.state = 'done';
  }
  async function drain() {
    if (running) return;
    running = true;
    while (queue.length) {
      const row = queue.shift();
      try { await render(row); }
      catch (err) {
        row.state = 'error';
        row.placeholder.textContent = row.number + '페이지 표시 오류 — 상단 PDF 다운로드로 확인하세요.';
        console.error('Issue brief page rendering failed', err);
      }
    }
    running = false;
  }
  function enqueue(row) {
    if (row.state !== 'waiting') return;
    row.state = 'queued';
    queue.push(row);
    void drain();
  }
  enqueue(pages[0]);
  if ('IntersectionObserver' in window) {
    const byShell = new Map(pages.map(row => [row.shell, row]));
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) {
        enqueue(byShell.get(entry.target));
        observer.unobserve(entry.target);
      }
    }, {rootMargin: '900px 0px'});
    pages.forEach(row => observer.observe(row.shell));
  } else {
    pages.forEach(enqueue);
  }
}
showPDF().catch(err => {
  status.hidden = true;
  error.hidden = false;
  console.error('Issue brief PDF loading failed', err);
});
