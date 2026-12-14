import katex from 'katex';

let mermaidLib = null;
let mermaidLoading = null;

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function mermaidTheme() {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'neutral';
}

export function loadMermaid() {
  if (mermaidLib) return Promise.resolve(mermaidLib);
  if (mermaidLoading) return mermaidLoading;
  mermaidLoading = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'mermaid.min.js';
    s.onload = () => {
      mermaidLib = window.mermaid || null;
      if (mermaidLib && mermaidLib.initialize) {
        mermaidLib.initialize({ startOnLoad: false, theme: mermaidTheme(), securityLevel: 'strict', fontFamily: 'inherit' });
      }
      resolve(mermaidLib);
    };
    s.onerror = () => reject(new Error('Mermaid 脚本加载失败'));
    document.head.appendChild(s);
  });
  return mermaidLoading;
}

/** 主题切换后重新初始化 Mermaid，并按保存的源码重绘已渲染的图表。 */
export function refreshMermaidTheme() {
  if (!mermaidLib || !mermaidLib.initialize || !mermaidLib.render) return;
  mermaidLib.initialize({ startOnLoad: false, theme: mermaidTheme(), securityLevel: 'strict', fontFamily: 'inherit' });
  document.querySelectorAll('.mermaid-rendered[data-source]').forEach((box) => {
    const src = box.dataset.source;
    mermaidLib.render('m' + Date.now() + Math.random().toString(36).slice(2, 7), src)
      .then((res) => { box.innerHTML = res.svg; })
      .catch(() => { /* 源码有问题时保留上一次渲染结果 */ });
  });
}

export function renderMathIn(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const p = node.parentElement;
      if (!p || p.closest('pre,code,.katex')) return NodeFilter.FILTER_REJECT;
      return node.nodeValue.indexOf('$') >= 0 ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    }
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  nodes.forEach((node) => {
    const text = node.nodeValue;
    const frag = document.createDocumentFragment();
    const re = /\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g;
    let m, last = 0;
    while ((m = re.exec(text))) {
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
      const span = document.createElement('span');
      try {
        span.innerHTML = katex.renderToString(m[1] || m[2], { displayMode: !!m[1], throwOnError: false, strict: false });
      } catch (e) { span.textContent = m[0]; }
      frag.appendChild(span);
      last = m.index + m[0].length;
    }
    if (last > 0) {
      if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
      node.parentNode.replaceChild(frag, node);
    }
  });
}

export function renderMermaidIn(root) {
  root.querySelectorAll('pre code.language-mermaid, pre code.mermaid, code.language-mermaid').forEach((code) => {
    const pre = code.closest('pre') || code;
    if (pre.dataset.mermaidDone) return;
    pre.dataset.mermaidDone = '1';
    const src = code.textContent;
    const box = document.createElement('div');
    box.className = 'mermaid-rendered';
    box.style.cssText = 'background:var(--code);border:1px solid var(--border);border-radius:8px;padding:16px;text-align:center;overflow:auto';
    box.textContent = '图表渲染中…';
    box.dataset.source = src;
    pre.replaceWith(box);
    loadMermaid()
      .then((m) => m.render('m' + Date.now() + Math.random().toString(36).slice(2, 7), src))
      .then((res) => { box.innerHTML = res.svg; })
      .catch((err) => {
        box.innerHTML = '<pre style="color:#dc2626;white-space:pre-wrap">' + escapeHtml(src) + '\n\n图表渲染失败：' + escapeHtml(err.message || String(err)) + '</pre>';
      });
  });
}

export function virtualizeTables(root) {
  root.querySelectorAll('table').forEach((tbl) => {
    const tbody = tbl.querySelector('tbody');
    if (!tbody || tbody.rows.length <= 200) return;
    const rows = Array.from(tbody.rows).map((r) => r.outerHTML);
    const head = tbl.querySelector('thead');
    const rowH = 36;
    const height = Math.min(520, rows.length * rowH);
    const wrap = document.createElement('div');
    wrap.className = 'table-virtual';
    wrap.style.cssText = 'max-width:100%;border:1px solid var(--border);border-radius:8px;overflow:hidden;margin:14px 0';
    if (head) {
      const headTable = document.createElement('table');
      headTable.className = 'virtual-head';
      headTable.style.cssText = 'width:100%;border-collapse:collapse;background:var(--panel)';
      headTable.innerHTML = head.outerHTML;
      wrap.appendChild(headTable);
    }
    const scroll = document.createElement('div');
    scroll.className = 'table-virtual-scroll';
    scroll.style.cssText = 'height:' + height + 'px;overflow:auto;position:relative';
    const spacer = document.createElement('div');
    spacer.style.height = (rows.length * rowH) + 'px';
    const viewport = document.createElement('div');
    viewport.style.cssText = 'position:absolute;top:0;left:0;right:0';
    scroll.appendChild(spacer);
    scroll.appendChild(viewport);
    wrap.appendChild(scroll);
    tbl.replaceWith(wrap);
    const draw = () => {
      const top = scroll.scrollTop;
      const start = Math.max(0, Math.floor(top / rowH) - 3);
      const end = Math.min(rows.length, start + Math.ceil(scroll.clientHeight / rowH) + 6);
      viewport.innerHTML = '<table style="width:100%;border-collapse:collapse">' + rows.slice(start, end).join('') + '</table>';
      viewport.style.transform = 'translateY(' + (start * rowH) + 'px)';
    };
    scroll.onscroll = draw;
    draw();
  });
}

export function decorateChunk(el, flags) {
  // Worker 已在解析阶段打好标记，渲染时直接读取；仅主线程兜底路径才扫字符串。
  if (flags) {
    if (flags.mermaid) renderMermaidIn(el);
    if (flags.math) renderMathIn(el);
    if (flags.table) virtualizeTables(el);
    return;
  }
  const html = el.innerHTML;
  if (html.includes('language-mermaid') || html.includes('class="mermaid"')) renderMermaidIn(el);
  if (html.includes('$')) renderMathIn(el);
  if (html.includes('<table')) virtualizeTables(el);
}
