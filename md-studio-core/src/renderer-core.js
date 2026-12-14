import { EditorView, basicSetup } from 'codemirror';
import { EditorState } from '@codemirror/state';
import { markdown } from '@codemirror/lang-markdown';
import { keymap } from '@codemirror/view';
import { indentWithTab } from '@codemirror/commands';
import { autocompletion } from '@codemirror/autocomplete';
import DOMPurify from 'dompurify';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import { TableKit } from '@tiptap/extension-table';
import { Markdown } from 'tiptap-markdown';
import { makeMd, splitChunks as splitMarkdown, extractOutline, CHUNK_LINES } from './parser/markdownEngine.js';
import { createWorkerClient, loadWorkerSource } from './parser/workerClient.js';
import { decorateChunk, escapeHtml, refreshMermaidTheme } from './render/enrich.js';
import { createCompletion } from './editor/hints.js';
import { normalizeHost } from './host/adapter.js';

const $ = (id) => document.getElementById(id);
// 宿外壳先安装适配器再调用 boot()，因此在这里延迟解析，避免 ESM 提升导致拿到 null。
let api = null;
const LARGE_LINES = 6000;
const TREE_ROW_H = 28;
const WORKSPACE_NODE = '__workspace__';
const ICON_DIR = '<svg viewBox="0 0 20 20"><path d="M2.5 5.5A1.5 1.5 0 0 1 4 4h4l1.6 2H16a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5z"/></svg>';
const ICON_MD = '<svg viewBox="0 0 20 20"><path d="M5 3h7l3 3v11H5z"/><path d="M12 3v3h3M7.5 11v3M10 9.5v4.5M12.5 11v3"/></svg>';
const ICON_FILE = '<svg viewBox="0 0 20 20"><path d="M5 3h7l3 3v11H5z"/><path d="M12 3v3h3"/></svg>';

let view = null;
let wysiwyg = null;
let wysiwygMode = false;
let wysiwygSyncing = false;
let wysiwygDirty = false;
let wysiwygLoaded = null;
let workers = [];
let workerCursor = 0;
let renderGen = 0;
let workerBusy = new Set();
let chunks = [];
let chunkTops = [];
let chunkActual = [];
let rendered = new Set();
let tabs = [];
let activeId = null;
let outlineItems = [];
let searchCache = [];
let roots = [];
let workspaceName = '工作区';
let workspaceManager = null;
let childrenCache = new Map();
let pathIndex = new Map();
let expanded = new Set();
let flat = [];
let treeFilter = '';
let activePath = null;
let revealHighlight = '';
let revealTimer = 0;
let treePanning = false;
let syncing = false;
let loadingTab = false;
let saveTimer = null;
let renderTimer = null;
let treeScrollTimer = 0;
let previewScrollTimer = 0;
let editorScrollTimer = 0;
let settings = { theme: 'light', fontSize: 15, lineHeight: 1.8, debounce: 120, autosave: true };
let lastRenderMs = 0;
let fps = 0;
let fpsFrame = 0;
let backupTimer = null;
const SESSION_KEY = 'session:v2';
const SESSION_VERSION = 2;
const SESSION_META_KEY = 'mdstudio:session-meta';
const VALID_MODES = new Set(['edit', 'split', 'preview', 'wysiwyg']);
let currentMode = 'preview';
let sessionRestored = false;
let booting = true;
let sessionTimer = 0;
let inputResolver = null;
let confirmResolver = null;

const DEFAULT_DOC = [
  '# 欢迎使用 MD Studio',
  '',
  '> 现在支持大文件分块渲染、多级文件夹、输入提示与工作区。',
  '',
  '## 试一试',
  '',
  '- 输入 `/` 打开斜杠命令面板',
  '- 行首输入 `#` / `>` / `-` 会有语法提示',
  '- 输入 `[[` 补全本文档标题',
  '- [x] 在预览里勾选任务会回写源码',
  '',
  '```js',
  'const greet = (name) => `你好，${name}！`;',
  'console.log(greet("世界"));',
  '```',
  '',
  '| 功能 | 状态 |',
  '| :--- | :---: |',
  '| 大文件渲染 | ✅ |',
  '| 多级文件夹 | ✅ |'
].join('\n');

/* ---------- 通用 ---------- */
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.remove('show'), 1800);
}
function setStatus(text, ok) {
  $('saveState').textContent = text;
  $('saveDot').style.background = ok ? '#10b981' : '#f59e0b';
}
function resolveInput(value) {
  const r = inputResolver; inputResolver = null;
  const dlg = $('inputDialog');
  if (dlg && dlg.open) dlg.close();
  if (r) r(value);
}
function resolveConfirm(value) {
  const r = confirmResolver; confirmResolver = null;
  const dlg = $('confirmDialog');
  if (dlg && dlg.open) dlg.close();
  if (r) r(value);
}
/** 应用内居中输入弹窗，替代浏览器原生 prompt。 */
export function askText(title, label, value = '') {
  const dlg = $('inputDialog');
  if (!dlg || typeof dlg.showModal !== 'function') return Promise.resolve(typeof prompt === 'function' ? prompt(label, value) : null);
  return new Promise((resolve) => {
    inputResolver = resolve;
    $('inputTitle').textContent = title || '输入';
    $('inputLabel').textContent = label || '名称';
    $('inputValue').value = value || '';
    dlg.showModal();
    setTimeout(() => { try { $('inputValue').focus(); $('inputValue').select(); } catch (e) { /* noop */ } }, 0);
  });
}
/** 应用内居中确认弹窗，替代浏览器原生 confirm。 */
export function askConfirm(title, message) {
  const dlg = $('confirmDialog');
  if (!dlg || typeof dlg.showModal !== 'function') return Promise.resolve(typeof confirm === 'function' ? confirm(message) : false);
  return new Promise((resolve) => {
    confirmResolver = resolve;
    $('confirmTitle').textContent = title || '确认';
    $('confirmMessage').textContent = message || '';
    dlg.showModal();
    setTimeout(() => { try { $('btnConfirmCancel').focus(); } catch (e) { /* noop */ } }, 0);
  });
}
function slugify(s) {
  return String(s).toLowerCase().trim().replace(/\s+/g, '-').replace(/[^\w\u4e00-\u9fa5-]/g, '');
}
function isUnnamedTitle(title) { return /^未命名(?:\s\d+)?\.md$/.test(title || ''); }
function deriveTitle(content) {
  const m = String(content || '').match(/^\s*#\s+([^\n#]+?)\s*#*\s*$/m);
  if (!m) return null;
  const name = m[1].replace(/[*_`~\[\]]/g, '').replace(/[\\/:*?"<>|]/g, '').trim().slice(0, 60);
  return name ? name + '.md' : null;
}
/** 未绑定文件的标签始终跟随正文一级标题命名，避免「有内容却还叫未命名」。 */
function syncUnnamedTitle(content) {
  const tab = currentTab();
  if (!tab || tab.path || tab.autoTitle === false) return;
  const next = deriveTitle(typeof content === 'string' ? content : currentContent());
  if (!next || next === tab.title) return;
  tab.title = next;
  $('docName').textContent = next;
  renderTabs();
  scheduleSessionSave();
}
function sanitize(html) {
  const clean = DOMPurify.sanitize(html, { ADD_ATTR: ['data-line', 'id', 'class', 'target', 'rel'] });
  // target="_blank" 一律补 noopener，防止反向 tabnabbing。
  return clean.replace(/<a\b([^>]*\btarget\s*=\s*["']_blank["'][^>]*)>/gi, (tag, attrs) => {
    if (/\brel\s*=/.test(attrs)) {
      return tag.replace(/(\brel\s*=\s*["'])([^"']*)(["'])/i, (m, a, v, b) => (/\bnoopener\b/i.test(v) ? m : a + v + ' noopener' + b));
    }
    return '<a' + attrs + ' rel="noopener">';
  });
}
/* ---------- Markdown 解析器（主线程兜底 + Worker 主用） ---------- */
const mdFallback = makeMd();

function handleWorkerMessage({ id, html, flags }) {
  workerBusy.delete(id);
  const parts = String(id).split(':');
  const idx = +parts[0];
  const gen = +parts[1];
  if (gen !== renderGen) return;
  const el = $('preview').querySelector('.chunk[data-chunk="' + idx + '"]');
  if (!el) return;
  el.innerHTML = sanitize(html);
  decorateChunk(el, flags);
  rendered.add(idx);
  el.classList.add('ready');
  syncChunkHeight(idx);
}
/** 2–4 个 Worker 组成小池，按轮询分派块解析，首屏和滚动加载都更跟手。 */
function setupWorker(src) {
  if (!src) return;
  workers.forEach((w) => { try { w.terminate(); } catch (e) { /* noop */ } });
  workers = [];
  workerCursor = 0;
  const count = Math.max(2, Math.min(4, (navigator.hardwareConcurrency || 4) - 1));
  for (let i = 0; i < count; i++) {
    const client = createWorkerClient({
      source: src,
      onMessage: (msg) => { client._busy = false; handleWorkerMessage(msg); },
      onError: () => { client._busy = false; }
    });
    if (client) workers.push(client);
  }
}
function pickWorker() {
  if (!workers.length) return null;
  for (let n = 0; n < workers.length; n++) {
    const w = workers[(workerCursor + n) % workers.length];
    if (!w._busy) { workerCursor = (workerCursor + n + 1) % workers.length; return w; }
  }
  // 全忙时仍轮询分派：Worker 内部会串行排队，不会丢消息。
  const w = workers[workerCursor];
  workerCursor = (workerCursor + 1) % workers.length;
  return w;
}

function ensureChunk(i) {
  if (i < 0 || i >= chunks.length || rendered.has(i)) return;
  const id = i + ':' + renderGen;
  if (workerBusy.has(id)) return;
  workerBusy.add(id);
  const text = chunks[i].text;
  const target = pickWorker();
  if (target) {
    target._busy = true;
    target.postMessage({ id, text });
  } else {
    setTimeout(() => {
      const el = $('preview').querySelector('.chunk[data-chunk="' + i + '"]');
      if (el) {
        el.innerHTML = sanitize(mdFallback.render(text));
        decorateChunk(el);
        rendered.add(i);
        el.classList.add('ready');
        syncChunkHeight(i);
      }
      workerBusy.delete(id);
    }, 0);
  }
}

/* ---------- 分块与虚拟预览 ---------- */
function chunkForLine(line) {
  let lo = 0, hi = chunks.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (chunks[mid].end <= line) lo = mid + 1; else hi = mid; }
  return lo < chunks.length && chunks[lo].start <= line ? lo : -1;
}
/** 按块内容类型估算高度，减少首屏滚动条跳动；渲染后由 syncChunkHeight 校正。 */
function chunkHeight(i) {
  const c = chunks[i];
  if (!c) return 80;
  const lines = c.end - c.start;
  const text = c.text || '';
  let perLine = 20;
  if (/^\s*```/.test(text)) perLine = 18;            // 代码块：行高略紧，但整块有边框留白。
  else if (/^\s*\|.*\|\s*$/m.test(text)) perLine = 24; // 表格行偏高。
  else if (/!\[[^\]]*\]\([^)]+\)/.test(text)) perLine = 26; // 图片占位更高。
  return Math.max(80, lines * perLine);
}
/** 记录渲染后的真实高度，后续滚动不再逐块读布局。 */
function syncChunkHeight(i) {
  const el = $('preview').querySelector('.chunk[data-chunk="' + i + '"]');
  if (!el || !chunkTops.length) return;
  const h = el.offsetHeight;
  const delta = h - (chunkActual[i] || chunkHeight(i));
  chunkActual[i] = h;
  if (delta) for (let j = i + 1; j < chunkTops.length; j++) chunkTops[j] += delta;
}
function buildPlaceholders() {
  const total = chunks.length;
  chunkTops = [];
  chunkActual = [];
  let top = 0;
  const html = chunks.map((c, i) => {
    const est = chunkHeight(i);
    chunkTops[i] = top;
    top += est;
    return '<div class="chunk" data-chunk="' + i + '" data-start="' + c.start + '" style="min-height:' + est + 'px">' +
      '<div class="chunk-placeholder">第 ' + (c.start + 1) + '–' + c.end + ' 行 · 滚动到此处加载</div></div>';
  }).join('');
  $('preview').innerHTML = (total > 4 ? '<div class="progress" id="renderProgress">分块加载中…</div>' : '') + html;
  rendered.clear();
}
/** 视口外的块退回占位符，保留高度但释放 DOM，长文档滚动时节点数保持恒定。 */
function releaseChunk(i) {
  const el = $('preview').querySelector('.chunk[data-chunk="' + i + '"]');
  if (!el) return;
  const c = chunks[i];
  el.style.minHeight = (chunkActual[i] || chunkHeight(i)) + 'px';
  el.innerHTML = '<div class="chunk-placeholder">第 ' + (c.start + 1) + '–' + c.end + ' 行 · 滚动到此处加载</div>';
  el.classList.remove('ready');
  rendered.delete(i);
}
function refreshPlaceholder(i) {
  const c = chunks[i];
  const el = $('preview').querySelector('.chunk[data-chunk="' + i + '"]');
  if (!el) return;
  el.style.minHeight = chunkHeight(i) + 'px';
  el.innerHTML = '<div class="chunk-placeholder">第 ' + (c.start + 1) + '–' + c.end + ' 行 · 已修改，滚动加载</div>';
  chunkActual[i] = null;
}
/** 用二分查找可见块区间，避免上百次 offsetTop 读取造成布局抖动。 */
function renderVisibleChunks(budget = 8) {
  if (!chunks.length || !chunkTops.length) return;
  const pane = $('previewPane');
  const top = pane.scrollTop, bottom = top + pane.clientHeight, pad = pane.clientHeight;
  let lo = 0, hi = chunks.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (chunkTops[mid] < bottom + pad) lo = mid + 1; else hi = mid; }
  const end = Math.max(1, lo);
  lo = 0; hi = chunks.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (chunkTops[mid] + (chunkActual[mid] || chunkHeight(mid)) < top - pad) lo = mid + 1; else hi = mid;
  }
  const keepFrom = Math.max(0, lo - 2), keepTo = Math.min(chunks.length, end + 2);
  if (rendered.size > 12) {
    for (const i of Array.from(rendered)) if (i < keepFrom || i >= keepTo) releaseChunk(i);
  }
  for (let i = lo; i < end && budget > 0; i++) {
    if (rendered.has(i) || workerBusy.has(i + ':' + renderGen)) continue;
    ensureChunk(i);
    budget--;
  }
  const prog = $('renderProgress');
  if (prog) prog.textContent = '分块加载 ' + rendered.size + ' / ' + chunks.length;
}
/** 大文档的统计/大纲放到空闲帧；连续输入时取消上一个尚未执行的任务。 */
function scheduleIdleWork(fn) {
  if (scheduleIdleWork.cancel) {
    if (window.cancelIdleCallback) cancelIdleCallback(scheduleIdleWork.cancel);
    else clearTimeout(scheduleIdleWork.cancel);
    scheduleIdleWork.cancel = 0;
  }
  if (window.requestIdleCallback) {
    scheduleIdleWork.cancel = requestIdleCallback(() => { scheduleIdleWork.cancel = 0; fn(); }, { timeout: 300 });
  } else {
    scheduleIdleWork.cancel = setTimeout(() => { scheduleIdleWork.cancel = 0; fn(); }, 200);
  }
}
function renderDoc() {
  const t0 = performance.now();
  const src = currentContent();
  syncUnnamedTitle(src);
  const large = view && view.state.doc.lines > LARGE_LINES;
  const next = splitMarkdown(src, CHUNK_LINES);
  if (next.length !== chunks.length || next.some((c, i) => c.text !== chunks[i].text)) {
    const rebuild = next.length !== chunks.length;
    chunks = next;
    renderGen++;
    workerBusy.clear();
    if (rebuild) buildPlaceholders();
    else next.forEach((c, i) => { if (rendered.has(i)) { rendered.delete(i); refreshPlaceholder(i); } });
  }
  renderVisibleChunks();
  // 大文档下大纲与统计移到空闲帧，避免每次按键都扫十万行。
  if (large) {
    scheduleIdleWork(() => { updateOutline(); updateWordCount(); });
  } else {
    updateOutline();
    updateStats();
  }
  lastRenderMs = Math.round(performance.now() - t0);
}
function scheduleRender() {
  clearTimeout(renderTimer);
  const large = view && view.state.doc.lines > LARGE_LINES;
  renderTimer = setTimeout(renderDoc, large ? Math.max(300, (settings.debounce || 120) * 3) : (settings.debounce || 120));
}

/* ---------- 标签页 ---------- */
function currentTab() { return tabs.find((t) => t.id === activeId) || null; }
function currentContent() {
  if (wysiwygMode && wysiwyg) return wysiwyg.storage.markdown.getMarkdown();
  return view ? view.state.doc.toString() : '';
}
function uid() { return 't' + Date.now() + Math.random().toString(36).slice(2, 6); }
/** 每个标签一个稳定的小色标，避免多标签时靠标题猜是哪一份文档。 */
function tabColor(id) {
  const colors = ['#5b5bd6', '#ec4899', '#0ea5e9', '#f59e0b', '#10b981', '#a855f7', '#ef4444'];
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return colors[h % colors.length];
}
function captureScroll() {
  const tab = currentTab();
  if (!tab) return;
  if (view) tab.scrollTop = view.scrollDOM.scrollTop;
  tab.previewScroll = $('previewPane').scrollTop;
}
/** 统一以当前激活模式取内容：WYSIWYG 下不能再从旧 CodeMirror 文档覆盖。 */
function syncCurrent() {
  const tab = currentTab();
  if (!tab) return;
  tab.content = currentContent();
  captureScroll();
}
function openTab(path, content, title) {
  syncCurrent();
  const existing = path ? tabs.find((t) => t.path && t.path === path) : null;
  if (existing) { activeId = existing.id; loadActiveIntoEditor(); scheduleSessionSave(); return existing; }
  // 首个空白标签直接复用，避免打开真实文档后还留一个「未命名」占位页。
  const blank = tabs.find((t) => !t.path && t.autoTitle !== false && !t.dirty && (t.content === DEFAULT_DOC || t.content === ''));
  if (blank) {
    blank.content = content || '';
    blank.title = title || '未命名.md';
    blank.path = path || null;
    blank.autoTitle = !path;
    blank.dirty = false;
    blank.scrollTop = 0;
    blank.previewScroll = 0;
    activeId = blank.id;
    loadActiveIntoEditor();
    scheduleSessionSave();
    return blank;
  }
  let name = title || '未命名.md';
  if (!path && /^未命名(?:\s\d+)?\.md$/.test(name)) {
    const n = tabs.filter((t) => /^未命名(?:\s\d+)?\.md$/.test(t.title)).length + 1;
    name = n === 1 ? '未命名.md' : '未命名 ' + n + '.md';
  }
  const tab = { id: uid(), path: path || null, title: name, content: content || '', dirty: false, scrollTop: 0, previewScroll: 0, autoTitle: !path };
  tabs.push(tab);
  activeId = tab.id;
  loadActiveIntoEditor();
  scheduleSessionSave();
  return tab;
}
function loadActiveIntoEditor() {
  const tab = currentTab();
  if (!tab || !view) return;
  loadingTab = true;
  try {
    if (view.state.doc.toString() !== tab.content) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: tab.content }, selection: { anchor: 0 } });
    }
    // 沉浸模式未激活时不向隐藏的 Tiptap 写入内容，否则十万行会生成十万个 DOM 节点。
    if (wysiwyg && wysiwygMode) {
      wysiwygSyncing = true;
      wysiwyg.commands.setContent(tab.content || '');
      wysiwygSyncing = false;
      wysiwygLoaded = { id: tab.id, content: tab.content || '' };
      wysiwygDirty = false;
    }
    $('docName').textContent = tab.title;
    syncUnnamedTitle(tab.content);
    activePath = tab.path;
    if (tab.scrollTop != null) view.scrollDOM.scrollTop = tab.scrollTop;
    if (tab.previewScroll != null) $('previewPane').scrollTop = tab.previewScroll;
  } finally {
    loadingTab = false;
  }
  renderDoc();
  renderTabs();
  updateSaveButton();
}
/** 未绑定文件的草稿点「保存」实际走下载，按钮文案要明确区分。 */
function updateSaveButton() {
  const btn = $('btnSave');
  if (!btn) return;
  const tab = currentTab();
  const bound = !!(tab && tab.path);
  const text = bound ? '保存' : '下载';
  const label = btn.querySelector('.label');
  if (label) label.textContent = text; else btn.textContent = text;
  btn.title = bound ? '保存 (⌘S)' : '下载为 Markdown 文件 (⌘S)';
}
function renderTabs() {
  $('tabbar').innerHTML = tabs.map((t) => {
    const active = t.id === activeId ? ' active' : '';
    return '<div class="tab' + active + '" data-id="' + t.id + '" title="' + escapeHtml(t.path || t.title) + '">' +
      '<span class="tab-dot" style="background:' + tabColor(t.id) + '"></span>' +
      '<span class="name">' + escapeHtml(t.title) + '</span>' +
      (t.dirty ? '<span class="dirty" title="未保存">●</span>' : '') +
      '<button class="close" data-close="' + t.id + '" title="关闭">×</button></div>';
  }).join('') + '<button class="tab-add" data-new="1" title="新建标签">+</button>';
}
async function closeTab(id) {
  const tab = tabs.find((t) => t.id === id);
  if (!tab) return;
  if (tab.dirty && !(await askConfirm('关闭标签页', '「' + tab.title + '」有未保存改动，确定关闭？'))) return;
  // 必须在切换 activeId 之前保存当前标签，否则内容会写到下一个标签。
  if (id === activeId) syncCurrent();
  tabs = tabs.filter((t) => t.id !== id);
  if (activeId === id) activeId = tabs.length ? tabs[tabs.length - 1].id : null;
  if (!tabs.length) openTab(null, DEFAULT_DOC, '未命名.md');
  else loadActiveIntoEditor();
  renderTabs();
  scheduleSessionSave();
}

/* ---------- 大纲 ---------- */
function updateOutline() {
  outlineItems = extractOutline(currentContent());
  $('outline').innerHTML = outlineItems.length
    ? outlineItems.map((h) => '<button class="outline-item" data-line="' + h.line + '" style="padding-left:' + (8 + (h.level - 1) * 12) + 'px">' + escapeHtml(h.title) + '</button>').join('')
    : '<div class="outline-empty">写出标题后自动生成大纲。</div>';
}
/** 大纲跳转：以预览为准，预览模式下隐藏的 CodeMirror 不能接管焦点。 */
function scrollPreviewToLine(line) {
  const pane = $('previewPane');
  const preview = $('preview');
  if (!pane || !preview) return;
  const jump = () => {
    const el = preview.querySelector('[data-line="' + line + '"]');
    if (!el) return false;
    const top = pane.scrollTop + el.getBoundingClientRect().top - pane.getBoundingClientRect().top - 20;
    pane.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    el.classList.add('outline-flash');
    setTimeout(() => el.classList.remove('outline-flash'), 1200);
    return true;
  };
  if (jump()) return;
  // 大文件里目标块可能还是占位符，先渲染再跳。
  const ci = chunkForLine(line);
  if (ci < 0) return;
  ensureChunk(ci);
  let tries = 0;
  const retry = () => { if (jump() || tries++ > 40) return; setTimeout(retry, 50); };
  setTimeout(retry, 50);
}
function jumpToLine(line) {
  if (!Number.isFinite(line)) return;
  if (view) {
    const pos = view.state.doc.line(Math.min(line + 1, view.state.doc.lines)).from;
    view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'start' }) });
    const ws = $('workspace');
    if (ws && (ws.classList.contains('mode-edit') || ws.classList.contains('mode-split'))) view.focus();
  }
  scrollPreviewToLine(line);
  // 跳到目标后收起抽屉，避免右侧遮挡正文。
  const pop = $('outlinePopover');
  if (pop && !pop.hidden) {
    pop.hidden = true;
    const btn = $('btnOutline');
    if (btn) { btn.classList.remove('open'); btn.setAttribute('aria-expanded', 'false'); }
  }
}

/* ---------- 统计 ---------- */
function updateCursorInfo() {
  if (!view) return;
  const pos = view.state.selection.main.head;
  const line = view.state.doc.lineAt(pos);
  $('cursorInfo').textContent = '行 ' + line.number + '，列 ' + (pos - line.from + 1);
}
function updateWordCount() {
  const src = currentContent();
  const large = view && view.state.doc.lines > LARGE_LINES;
  const limit = large ? 20000 : 120000;
  const sample = src.length > limit ? src.slice(0, limit) : src;
  const cn = (sample.match(/[\u4e00-\u9fa5]/g) || []).length;
  const en = (sample.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g) || []).length;
  const prefix = large ? '大文件模式 · 约 ' : '';
  $('wordCount').textContent = prefix + cn + ' 汉字 · ' + en + ' 词 · ' + src.length + ' 字符';
}
/** 光标位置每帧更新，字数统计防抖，避免打字时反复全量扫描。 */
function updateStats() {
  updateCursorInfo();
  clearTimeout(updateStats.t);
  updateStats.t = setTimeout(updateWordCount, 140);
}

/* ---------- 输入提示 ---------- */
const mdCompletion = createCompletion({
  getOutline: () => outlineItems,
  getFiles: () => {
    const files = [];
    childrenCache.forEach((arr) => arr.forEach((n) => { if (n.type === 'file') files.push(n); }));
    return files;
  }
});

function applyFormat(fmt) {
  const sel = view.state.selection.main;
  const text = view.state.sliceDoc(sel.from, sel.to) || '文字';
  const map = {
    bold: ['**', '**'], italic: ['*', '*'], code: ['`', '`'],
    link: ['[', '](https://)'], highlight: ['==', '==']
  };
  const pair = map[fmt] || ['', ''];
  const insert = pair[0] + text + pair[1];
  view.dispatch({ changes: { from: sel.from, to: sel.to, insert }, selection: { anchor: sel.from + pair[0].length, head: sel.from + pair[0].length + text.length } });
  view.focus();
  $('floatbar').classList.remove('show');
}

/* ---------- 文件树 ---------- */
function indexChildren(path, arr, name) {
  pathIndex.set(path, { path, name: name || path.split(/[\\/]/).pop(), type: 'dir' });
  (arr || []).forEach((n) => pathIndex.set(n.path, n));
}
function nodeInfo(p) {
  const hit = pathIndex.get(p);
  if (hit) return hit;
  return { path: p, name: p.split(/[\\/]/).pop(), type: p === activePath ? 'file' : 'dir' };
}
function supportsWorkspaces() { return !!(api && typeof api.listWorkspaces === 'function'); }
function rebuildFlat() {
  flat = [];
  const filter = treeFilter.trim().toLowerCase();
  const wsMode = supportsWorkspaces();
  const baseDepth = wsMode ? 1 : 0;
  // 工作区作为树里的虚拟根节点，下面挂任意多个目录，视觉上对应截图里的「11-AI」。
  if (wsMode && !filter) {
    flat.push({ path: WORKSPACE_NODE, depth: 0, info: { path: WORKSPACE_NODE, name: workspaceName, type: 'dir', virtual: true } });
  }
  roots.forEach((root) => {
    const stack = [{ path: root, depth: baseDepth }];
    while (stack.length) {
      const cur = stack.pop();
      const info = nodeInfo(cur.path);
      const visible = !filter || info.name.toLowerCase().includes(filter) || info.type === 'dir';
      if (visible) flat.push({ path: cur.path, depth: cur.depth, info });
      if (expanded.has(cur.path) && info.type === 'dir') {
        const kids = childrenCache.get(cur.path) || [];
        for (let i = kids.length - 1; i >= 0; i--) stack.push({ path: kids[i].path, depth: cur.depth + 1 });
      }
    }
  });
}
function renderTree() {
  rebuildFlat();
  const scroll = $('treeScroll');
  const start = Math.max(0, Math.floor(scroll.scrollTop / TREE_ROW_H) - 4);
  const end = Math.min(flat.length, start + Math.ceil(scroll.clientHeight / TREE_ROW_H) + 10);
  let html = '<div style="height:' + (start * TREE_ROW_H) + 'px"></div>';
  for (let i = start; i < end; i++) {
    const n = flat[i];
    const isDir = n.info.type === 'dir';
    const isWorkspace = n.path === WORKSPACE_NODE;
    const isRoot = supportsWorkspaces() && n.depth === 1;
    const name = n.info.name || '';
    const open = isWorkspace || expanded.has(n.path);
    const guides = Array.from({ length: n.depth }, () => '<span class="tree-guide"></span>').join('');
    const caret = isWorkspace
      ? '<span class="tree-caret open">▸</span>'
      : isDir
        ? '<span class="tree-caret' + (open ? ' open' : '') + '">▸</span>'
        : '<span class="tree-caret leaf"></span>';
    const icon = isWorkspace || isDir ? ICON_DIR : (/\.(md|markdown|txt)$/i.test(name) ? ICON_MD : ICON_FILE);
    const badge = isWorkspace
      ? '<span class="tree-badge">' + roots.length + '</span>'
      : (isDir && childrenCache.has(n.path) ? '<span class="tree-badge">' + (childrenCache.get(n.path) || []).length + '</span>' : '');
    const cls = 'tree-row ' + (isDir ? 'is-dir' : 'is-file') + (isWorkspace ? ' is-workspace' : '') + (isRoot ? ' is-root' : '') + (n.path === activePath ? ' active' : '') + (n.path === revealHighlight ? ' revealed' : '');
    html += '<div class="' + cls + '" data-path="' + escapeHtml(n.path) + '" data-virtual="' + (isWorkspace ? 'workspace' : '') + '" draggable="' + (isWorkspace ? 'false' : 'true') + '" style="padding-left:6px" title="' + escapeHtml(isWorkspace ? workspaceName : n.path) + '">' +
      guides + caret + '<span class="tree-icon">' + icon + '</span>' +
      '<span class="tree-name">' + escapeHtml(name) + '</span>' + badge + '</div>';
  }
  html += '<div style="height:' + ((flat.length - end) * TREE_ROW_H) + 'px"></div>';
  $('treeList').innerHTML = html;
  $('treeList').style.height = Math.max(flat.length * TREE_ROW_H, 1) + 'px';
}
async function describePath(p) {
  if (api && api.describePath) { try { return await api.describePath(p); } catch (e) { /* fall through */ } }
  return String(p).split(/[\\/]/).pop() || p;
}
async function renderRoots() {
  const el = $('treeRoots');
  if (!el) return;
  if (supportsWorkspaces()) {
    // 工作区名与目录已经作为虚拟根节点展示在树里，这里不再重复一遍。
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const names = await Promise.all(roots.map(describePath));
  el.innerHTML = roots.length
    ? roots.map((r, i) => '<div title="' + escapeHtml(r) + '"><span class="root-name">' + escapeHtml(names[i]) + '</span> <button data-remove="' + escapeHtml(r) + '" title="移除工作区">×</button></div>').join('') + '<button id="addRoot">+ 添加根目录</button>'
    : '<button id="addRoot">+ 打开文件夹作为工作区</button>';
}
/** 并行刷新已知目录，避免打开大工作区时逐个 await 卡住界面。 */
async function refreshTreeData() {
  const paths = [...new Set([...roots, ...expanded])];
  const [lists, names] = await Promise.all([
    Promise.all(paths.map((p) => api.listDir(p).catch(() => []))),
    Promise.all(paths.map(describePath))
  ]);
  paths.forEach((p, i) => { childrenCache.set(p, lists[i]); indexChildren(p, lists[i], names[i]); });
  renderTree();
}
async function refreshWorkspaceMeta() {
  if (!supportsWorkspaces()) return;
  try {
    const ws = await api.getActiveWorkspace();
    workspaceName = (ws && ws.name) || '工作区';
  } catch (e) { workspaceName = '工作区'; }
  const title = $('workspaceTitle');
  if (title) title.textContent = workspaceName;
}
/** 工作区切换 / 重命名 / 关联目录后统一刷新树。 */
export async function reloadTree() {
  if (!api) return;
  await refreshWorkspaceMeta();
  roots = (await api.roots()) || [];
  childrenCache.clear();
  pathIndex.clear();
  expanded.clear();
  activePath = null;
  await renderRoots();
  await refreshTreeData();
  // 工作区切换后，当前打开的文件若属于新工作区，重新展开定位。
  const tab = currentTab();
  if (tab && tab.path) { activePath = tab.path; await revealPathInTree(tab.path); }
}
/** Web 壳注册自己的居中工作区弹窗；桌面壳不注册就不会出现入口。 */
export function registerWorkspaceManager(fn) { workspaceManager = typeof fn === 'function' ? fn : null; }
function openWorkspaceManager(action = 'manage') { if (workspaceManager) workspaceManager(action); }

async function initTree() {
  if (!api) return;
  await refreshWorkspaceMeta();
  roots = await api.roots() || [];
  await renderRoots();
  await refreshTreeData();
  // 会话恢复可能早于树初始化完成，这里补一次定位。
  const tab = currentTab();
  if (tab && tab.path) { activePath = tab.path; await revealPathInTree(tab.path); }
  api.onTreeChanged(refreshTreeData);
  await api.watchTree();
}
async function toggleDir(path) {
  if (expanded.has(path)) { expanded.delete(path); renderTree(); return; }
  if (!childrenCache.has(path)) {
    const arr = await api.listDir(path).catch(() => []);
    childrenCache.set(path, arr);
    indexChildren(path, arr);
  }
  expanded.add(path);
  renderTree();
}
/** 把已打开的文件/目录在左侧树里逐级展开、滚动到可见位置并短暂高亮。 */
async function revealPathInTree(path) {
  if (!path || !api) return;
  const p = String(path);
  const fsa = p.match(/^fsa:\/\/(file|dir):([^/]+)(?:\/(.*))?$/);
  // showOpenFilePicker 直接选中的单文件不属于目录树，没有可定位的节点。
  if (fsa && !fsa[3]) return;
  let root = null;
  let segments = [];
  let isDir = false;
  let sep = '/';
  if (fsa) {
    const prefix = 'fsa://dir:' + fsa[2];
    root = roots.find((r) => r === prefix || r.startsWith(prefix + '/'));
    const rootRel = root && root !== prefix ? root.slice(prefix.length).replace(/^\//, '') : '';
    const rel = fsa[3] || '';
    segments = rootRel && rel.startsWith(rootRel + '/') ? rel.slice(rootRel.length + 1).split('/') : rel.split('/').filter(Boolean);
    isDir = fsa[1] === 'dir';
  } else {
    root = roots.find((r) => p === r || p.startsWith(r.endsWith('/') || r.endsWith('\\') ? r : r + '/'));
    if (!root) return;
    const rel = p.slice(root.length).replace(/^[\\/]/, '');
    segments = rel ? rel.split(/[\\/]/) : [];
    sep = root.includes('\\') ? '\\' : '/';
  }
  if (!root || !segments.length) return;
  // 过滤状态下目标行会被隐藏，先恢复完整树。
  if (treeFilter) {
    treeFilter = '';
    const input = $('treeFilter');
    if (input) input.value = '';
  }
  // 逐级加载祖先目录，目标行才会出现在扁平列表里。
  const chain = [root];
  let cur = root;
  const levels = isDir ? segments.length - 1 : segments.length;
  for (let i = 0; i < levels; i++) {
    cur = cur + sep + segments[i];
    chain.push(cur);
  }
  for (const dirPath of chain) {
    if (!childrenCache.has(dirPath)) {
      const arr = await api.listDir(dirPath).catch(() => []);
      childrenCache.set(dirPath, arr);
      indexChildren(dirPath, arr);
    }
    expanded.add(dirPath);
  }
  renderTree();
  // 虚拟滚动只渲染视口附近，先算行索引再把容器滚过去。
  const idx = flat.findIndex((n) => n.path === p);
  if (idx < 0) return;
  const scroll = $('treeScroll');
  const top = idx * TREE_ROW_H;
  const viewH = scroll.clientHeight || 400;
  if (top < scroll.scrollTop || top + TREE_ROW_H > scroll.scrollTop + viewH) {
    scroll.scrollTop = Math.max(0, top - viewH / 2 + TREE_ROW_H / 2);
  }
  revealHighlight = p;
  clearTimeout(revealTimer);
  renderTree();
  revealTimer = setTimeout(() => { revealHighlight = ''; renderTree(); }, 1600);
}
async function openDoc(path) {
  if (!api) return;
  try {
    // Electron 返回 { path, content }，Web FSA 适配器返回字符串，两种都要兼容。
    const raw = await api.readFile(path);
    const content = typeof raw === 'string' ? raw : (raw && raw.content);
    if (typeof content !== 'string') throw new Error('文件内容读取失败');
    const name = path.split(/[\\/]/).pop();
    openTab(path, content, name);
    activePath = path;
    renderTree();
    await revealPathInTree(path);
    toast('已打开 ' + name);
  } catch (e) { toast('打开失败：' + e.message); }
}
function showContextMenu(x, y, path) {
  const menu = $('ctxmenu');
  const items = [
    '<button data-act="newfile">新建文件</button>',
    '<button data-act="newdir">新建文件夹</button>',
    '<button data-act="rename">重命名…</button>',
    '<div class="ctxmenu-sep"></div>',
    '<button data-act="delete">删除…</button>'
  ];
  // Web 端没有系统 Finder，隐藏这个无效的菜单项。
  if (!(api && api.kind === 'web')) items.push('<div class="ctxmenu-sep"></div><button data-act="reveal">在 Finder 中显示</button>');
  menu.innerHTML = items.join('');
  menu.dataset.path = path;
  menu.style.left = Math.min(x, window.innerWidth - 190) + 'px';
  menu.style.top = Math.min(y, window.innerHeight - 180) + 'px';
  menu.classList.add('show');
}
async function treeAction(act, path) {
  const extra = {};
  const name = path.split(/[\\/]/).pop();
  if (act === 'newfile') { extra.type = 'file'; extra.name = await askText('新建文件', '文件名', '未命名.md'); }
  if (act === 'newdir') { extra.type = 'dir'; extra.name = await askText('新建文件夹', '文件夹名', '新建文件夹'); }
  if (act === 'rename') extra.name = await askText('重命名', '新名称', name);
  if (act === 'delete' && !(await askConfirm('删除', '确定删除「' + name + '」吗？此操作不可撤销。'))) return;
  if ((act === 'newfile' || act === 'newdir' || act === 'rename') && !extra.name) return;
  // 主进程与 Web 适配器统一使用 create 操作，extra.type 区分文件/目录。
  const op = (act === 'newfile' || act === 'newdir') ? 'create' : act;
  const r = await api.treeAction(op, path, extra);
  if (r && r.ok) {
    toast('操作完成');
    await refreshTreeData();
  } else if (r && !r.canceled) toast('失败：' + r.error);
}

/* ---------- 保存 / 导出 / 菜单 ---------- */
async function save(forceAs) {
  const tab = currentTab();
  if (!tab) return;
  syncCurrent();
  const target = await api.save(tab.content, forceAs ? null : tab.path);
  if (target) {
    tab.path = target; tab.title = target.split(/[\\/]/).pop(); tab.dirty = false; tab.autoTitle = false;
    activePath = target;
    renderTabs(); renderTree(); renderRoots();
    updateSaveButton();
    revealPathInTree(target);
    setStatus('已保存', true); toast('已保存 ' + tab.title);
  }
  scheduleSessionSave();
}
function buildExportHtml(printMode) {
  const src = currentContent();
  let css = 'body{max-width:760px;margin:48px auto;padding:0 24px;font:15px/1.8 -apple-system,"PingFang SC",sans-serif;color:#24292f}' +
    'h1,h2{border-bottom:1px solid #e3e5e8;padding-bottom:8px}blockquote{border-left:3px solid #4f46e5;background:#eef2ff;padding:8px 14px}' +
    'code{background:#f6f8fa;border:1px solid #e3e5e8;border-radius:4px;padding:1px 5px}pre{background:#f6f8fa;border:1px solid #e3e5e8;border-radius:8px;padding:14px;overflow:auto}' +
    'table{border-collapse:collapse;width:100%}th,td{border:1px solid #e3e5e8;padding:8px 12px}img{max-width:100%}';
  if (printMode) css += '@page{size:A4;margin:18mm 15mm}body{margin:0;max-width:none}pre,table{break-inside:avoid}h1,h2,h3{break-after:avoid}';
  return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><title>' + escapeHtml(currentTab().title) + '</title><style>' + css + '</style></head><body>' + mdFallback.render(src) + '</body></html>';
}
function exportHtml() {
  if (!api) return;
  api.exportHtml(buildExportHtml(false), currentTab().title.replace(/\.md$/i, '') + '.html').then((p) => { if (p) toast('已导出 HTML'); });
}
function exportPdf() {
  if (!api) return;
  if (api.capabilities && !api.capabilities.pdf) {
    // 浏览器端兜底：用打印样式新开窗口，用户可直接「另存为 PDF」。
    const w = window.open('', '_blank');
    if (!w) { toast('请允许弹出窗口后重试'); return; }
    w.document.write(buildExportHtml(true));
    w.document.close();
    w.focus();
    setTimeout(() => { try { w.print(); } catch (e) { toast('请在弹出窗口中按 ⌘P 打印'); } }, 350);
    toast('已打开打印窗口，可另存为 PDF');
    return;
  }
  api.exportPdf(buildExportHtml(true), currentTab().title.replace(/\.md$/i, '') + '.pdf').then((p) => { if (p) toast('已导出 PDF'); });
}
function exportDocx() {
  if (!api) return;
  if (api.capabilities && !api.capabilities.docx) { toast('当前环境暂不支持 DOCX 导出，请先导出 HTML'); return; }
  api.exportDocx(buildExportHtml(false), currentTab().title.replace(/\.md$/i, '') + '.docx').then((p) => { if (p) toast('已导出 DOCX'); });
}
async function openFileDialog() {
  if (api && typeof api.openFile === 'function') {
    const file = await api.openFile();
    if (file) openTab(file.path, file.content, (file.path || '未命名.md').split(/[\\/]/).pop());
    return;
  }
  if (api) { await api.open(); return; }
  const input = document.createElement('input');
  input.type = 'file'; input.accept = '.md,.markdown,.txt';
  input.onchange = async () => { const f = input.files[0]; if (f) openTab(null, await f.text(), f.name); };
  input.click();
}
function createWysiwyg() {
  wysiwyg = new Editor({
    element: $('wysiwyg'),
    extensions: [
      StarterKit.configure({ codeBlock: { HTMLAttributes: { class: 'code-block' } }, link: { openOnClick: false } }),
      TaskList,
      TaskItem.configure({ nested: true }),
      TableKit.configure({ table: { resizable: true, HTMLAttributes: { class: 'wysiwyg-table' } } }),
      Markdown.configure({ html: true, breaks: true, tightLists: true, bulletListMarker: '-' })
    ],
    content: '',
    onUpdate: () => {
      if (wysiwygSyncing || loadingTab) return;
      wysiwygDirty = true;
      const tab = currentTab();
      if (tab) { tab.content = wysiwyg.storage.markdown.getMarkdown(); tab.dirty = true; renderTabs(); }
      setStatus('有未保存的更改', false);
      scheduleBackup();
      scheduleSessionSave();
      scheduleRender();
      updateStats();
    }
  });
}

function setMode(mode) {
  if (mode === 'wysiwyg' && !wysiwygMode) {
    syncCurrent();
    const tab = currentTab();
    const content = tab ? tab.content : '';
    wysiwygMode = true;
    wysiwygDirty = false;
    // 内容未变时不重建 Tiptap DOM；大文档才需要全量 setContent。
    if (!wysiwygLoaded || wysiwygLoaded.id !== (tab && tab.id) || wysiwygLoaded.content !== content) {
      wysiwygSyncing = true;
      wysiwyg.commands.setContent(content || '');
      wysiwygSyncing = false;
      wysiwygLoaded = { id: tab && tab.id, content };
    }
    if (view && view.state.doc.lines > LARGE_LINES) toast('超大文档：沉浸模式首次加载可能稍慢');
  } else if (wysiwygMode && mode !== 'wysiwyg') {
    const tab = currentTab();
    // 没有编辑过就不回写，避免 getMarkdown 重排格式或做无谓的全量扫描。
    const md = wysiwygDirty ? wysiwyg.storage.markdown.getMarkdown() : (tab ? tab.content : '');
    if (tab && wysiwygDirty) tab.content = md;
    wysiwygMode = false;
    wysiwygLoaded = null;
    loadingTab = true;
    try {
      if (view && view.state.doc.toString() !== md) {
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: md }, selection: { anchor: 0 } });
      }
    } finally { loadingTab = false; }
    scheduleRender();
  }
  $('workspace').classList.toggle('mode-edit', mode === 'edit');
  $('workspace').classList.toggle('mode-preview', mode === 'preview');
  $('workspace').classList.toggle('mode-wysiwyg', mode === 'wysiwyg');
  document.querySelectorAll('#modeGroup button').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  currentMode = mode;
  scheduleSessionSave();
  if (mode === 'wysiwyg' && wysiwyg) wysiwyg.commands.focus();
}

/* ---------- 设置 / 搜索 / 性能 / 恢复 ---------- */
function applySettings() {
  document.documentElement.dataset.theme = settings.theme || 'light';
  $('preview').style.fontSize = (settings.fontSize || 15) + 'px';
  $('preview').style.lineHeight = settings.lineHeight || 1.8;
  $('wysiwyg').style.fontSize = (settings.fontSize || 15) + 'px';
  $('wysiwyg').style.lineHeight = settings.lineHeight || 1.8;
}
async function loadSettings() {
  if (api) settings = await api.getSettings();
  applySettings();
}
function openSettings() {
  $('setTheme').value = settings.theme || 'light';
  $('setFontSize').value = settings.fontSize || 15;
  $('setLineHeight').value = settings.lineHeight || 1.8;
  $('setDebounce').value = settings.debounce || 120;
  $('setAutosave').checked = settings.autosave !== false;
  if ($('setTypos')) $('setTypos').value = settings.typos || DEFAULT_TYPOS;
  $('settingsDialog').showModal();
}
async function saveSettings() {
  const patch = {
    theme: $('setTheme').value,
    fontSize: +$('setFontSize').value,
    lineHeight: +$('setLineHeight').value,
    debounce: +$('setDebounce').value,
    autosave: $('setAutosave').checked,
    typos: $('setTypos') ? $('setTypos').value : (settings.typos || DEFAULT_TYPOS)
  };
  if (api) settings = await api.setSettings(patch);
  else settings = patch;
  applySettings();
  $('settingsDialog').close();
  toast('设置已保存');
}
function openSearch() {
  $('searchDialog').showModal();
  $('searchInput').focus();
  $('searchResults').innerHTML = '<div class="outline-empty">输入关键词开始搜索整个工作区。</div>';
  searchCache = [];
  if ($('searchFilterInput')) $('searchFilterInput').hidden = true;
}
function renderSearchResults() {
  const input = $('searchFilterInput');
  const f = (input && input.value || '').trim().toLowerCase();
  const list = f ? searchCache.filter((r) => (r.path + ' ' + r.text).toLowerCase().includes(f)) : searchCache;
  const hint = searchCache.length >= 100
    ? '<div class="search-hint">已显示前 100 条' + (f ? '，当前筛出 ' + list.length + ' 条' : '，可在下方结果中二次过滤') + '</div>'
    : '';
  $('searchResults').innerHTML = hint + (list.length
    ? list.map((r) => '<button class="search-result" data-path="' + escapeHtml(r.path) + '" data-line="' + r.line + '">' + escapeHtml(r.text) + '<small>' + escapeHtml(r.path) + ' · 第 ' + (r.line + 1) + ' 行</small></button>').join('')
    : '<div class="outline-empty">没有找到匹配内容。</div>');
}
async function runSearch() {
  const q = $('searchInput').value.trim();
  if (!q || !api) return;
  searchCache = (await api.searchWorkspace(q, 100)) || [];
  const filter = $('searchFilterInput');
  if (filter) { filter.hidden = false; filter.value = ''; }
  renderSearchResults();
}
const DEFAULT_TYPOS = [
  '帐号=账号', '登陆=登录', '做为=作为', '按装=安装', '既使=即使',
  '按步就班=按部就班', '不径而走=不胫而走', '再接再励=再接再厉',
  '迫不急待=迫不及待', '甘败下风=甘拜下风', '一愁莫展=一筹莫展',
  '穿流不息=川流不息', '谈笑风声=谈笑风生', '委屈求全=委曲求全',
  '直接了当=直截了当'
].join('\n');
function typoPairs() {
  return String((settings && settings.typos) || DEFAULT_TYPOS).split(/\r?\n/)
    .map((l) => l.trim()).filter(Boolean)
    .map((l) => { const i = l.indexOf('='); return i > 0 ? [l.slice(0, i).trim(), l.slice(i + 1).trim()] : null; })
    .filter((p) => p && p[0] && p[1]);
}
function chineseCheck() {
  const text = currentContent();
  const dup = new Set(text.match(/([\u4e00-\u9fa5])\1/g) || []);
  const typos = typoPairs().filter((p) => text.indexOf(p[0]) >= 0).map((p) => p[0] + '→' + p[1]);
  return { dup: dup.size, typos: typos.join('、') || '无' };
}
function openPerf() {
  const cc = chineseCheck();
  $('perfGrid').innerHTML = [
    ['DOM 节点', document.querySelectorAll('*').length],
    ['文档块数', chunks.length],
    ['已渲染块', rendered.size],
    ['上次渲染耗时', lastRenderMs + ' ms'],
    ['帧率', fps + ' FPS'],
    ['当前文档行数', view ? view.state.doc.lines : 0],
    ['中文重复字', cc.dup],
    ['常见错词', cc.typos]
  ].map((x) => '<div class="perf-item"><div class="label">' + x[0] + '</div><div class="value">' + x[1] + '</div></div>').join('');
  measureFps(true);
  $('perfDialog').showModal();
}
/** 只在性能面板打开时采样帧率，关闭后立刻停掉 rAF，避免空载常驻耗电。 */
function measureFps(start) {
  if (!start) {
    if (fpsFrame) cancelAnimationFrame(fpsFrame);
    fpsFrame = 0;
    return;
  }
  if (fpsFrame) return;
  let frames = 0, last = performance.now();
  const loop = (t) => {
    frames++;
    if (t - last >= 1000) { fps = Math.round(frames * 1000 / (t - last)); frames = 0; last = t; }
    fpsFrame = requestAnimationFrame(loop);
  };
  fpsFrame = requestAnimationFrame(loop);
}
function scheduleBackup() {
  if (!api || !api.writeBackup || settings.autosave === false) return;
  clearTimeout(scheduleBackup.t);
  scheduleBackup.t = setTimeout(() => { const tab = currentTab(); if (tab) api.writeBackup('session', currentContent()); }, 1500);
}

/* ---------- 会话快照：带版本号的严格本地记录，便于迁移 ---------- */
function normalizeSession(raw) {
  if (!raw || typeof raw !== 'object' || raw.kind !== 'md-studio-session' || raw.version !== SESSION_VERSION) return null;
  if (!Array.isArray(raw.tabs) || !raw.tabs.length) return null;
  const tabs = raw.tabs.slice(0, 50).map((t) => {
    if (!t || typeof t !== 'object' || typeof t.id !== 'string' || typeof t.content !== 'string') return null;
    const scrollTop = Number(t.scrollTop);
    const previewScroll = Number(t.previewScroll);
    return {
      id: t.id,
      path: typeof t.path === 'string' && t.path ? t.path : null,
      title: typeof t.title === 'string' && t.title ? t.title : '未命名.md',
      content: t.content,
      dirty: t.dirty === true,
      autoTitle: (typeof t.path === 'string' && t.path) ? false : t.autoTitle !== false,
      scrollTop: Number.isFinite(scrollTop) && scrollTop >= 0 ? scrollTop : 0,
      previewScroll: Number.isFinite(previewScroll) && previewScroll >= 0 ? previewScroll : 0
    };
  }).filter(Boolean);
  if (!tabs.length) return null;
  const activeId = tabs.some((t) => t.id === raw.activeId) ? raw.activeId : tabs[0].id;
  const mode = VALID_MODES.has(raw.mode) ? raw.mode : 'preview';
  return {
    kind: 'md-studio-session',
    version: SESSION_VERSION,
    savedAt: Number.isFinite(raw.savedAt) ? raw.savedAt : Date.now(),
    activeId,
    mode,
    landingHidden: raw.landingHidden !== false,
    tabs
  };
}
function buildSession() {
  if (!loadingTab) syncCurrent();
  return normalizeSession({
    kind: 'md-studio-session',
    version: SESSION_VERSION,
    savedAt: Date.now(),
    activeId,
    mode: currentMode,
    landingHidden: $('landing') ? $('landing').hidden === true : true,
    tabs: tabs.map((t) => ({ ...t }))
  });
}
async function writeSessionNow() {
  if (!api || !api.writeBackup) return;
  const session = buildSession();
  if (!session) return;
  try {
    await api.writeBackup(SESSION_KEY, JSON.stringify(session));
    try {
      localStorage.setItem(SESSION_META_KEY, JSON.stringify({
        kind: 'md-studio-session-meta', version: SESSION_VERSION, savedAt: session.savedAt, tabs: session.tabs.length
      }));
    } catch (e) { /* localStorage 不可用不影响 IndexedDB 主记录 */ }
  } catch (e) { /* 配额不足时忽略，旧草稿仍可用 */ }
}
export function scheduleSessionSave(delay = 350) {
  if (booting || !api || !api.writeBackup) return;
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(() => { writeSessionNow(); }, delay);
}
async function restoreSession() {
  if (!api || !api.readBackup) return false;
  let raw = null;
  try { raw = await api.readBackup(SESSION_KEY); } catch (e) { /* noop */ }
  if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch (e) { raw = null; } }
  let session = normalizeSession(raw);
  if (!session) {
    // 迁移旧版单文档草稿：旧记录只有正文，没有标签页结构。
    let legacy = null;
    try { legacy = await api.readBackup('session'); } catch (e) { /* noop */ }
    if (typeof legacy !== 'string' || !legacy) {
      try { legacy = localStorage.getItem('mdstudio:doc'); } catch (e) { /* noop */ }
    }
    if (typeof legacy === 'string' && legacy) {
      session = normalizeSession({
        kind: 'md-studio-session', version: SESSION_VERSION, savedAt: Date.now(),
        activeId: 'legacy', mode: 'preview', landingHidden: true,
        tabs: [{ id: 'legacy', path: null, title: '未命名.md', content: legacy, dirty: true, scrollTop: 0, previewScroll: 0 }]
      });
      if (session) { try { await api.writeBackup(SESSION_KEY, JSON.stringify(session)); } catch (e) { /* noop */ } }
    }
  }
  if (!session) return false;
  tabs = session.tabs;
  activeId = session.activeId;
  sessionRestored = true;
  const landing = $('landing');
  if (landing) landing.hidden = session.landingHidden;
  loadActiveIntoEditor();
  renderTabs();
  setMode(session.mode);
  renderDoc();
  if (activePath) await revealPathInTree(activePath);
  return true;
}
function startBackup() {
  if (!api) return;
  backupTimer = setInterval(() => {
    if (settings.autosave === false) return;
    const tab = currentTab();
    if (tab) api.writeBackup('session', currentContent());
    writeSessionNow();
  }, 30000);
}
async function checkRecovery() {
  if (!api || sessionRestored) return;
  const content = await api.readBackup('session');
  if (!content) return;
  const tab = currentTab();
  if (!tab || content === tab.content) return;
  if (await askConfirm('恢复草稿', '发现上次的草稿备份，是否恢复？')) {
    loadingTab = true;
    try {
      if (view) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: content }, selection: { anchor: 0 } });
    } finally { loadingTab = false; }
    tab.content = content; tab.dirty = true; renderTabs(); renderDoc();
    scheduleSessionSave();
    toast('已恢复草稿');
  }
  api.clearBackup('session');
}

/* ---------- 初始化 ---------- */
function createEditor(initial) {
  view = new EditorView({
    state: EditorState.create({
      doc: initial,
      extensions: [
        basicSetup,
        markdown(),
        autocompletion({ override: [mdCompletion], activateOnTyping: true }),
        keymap.of([
          indentWithTab,
          { key: 'Mod-s', run: () => { save(false); return true; } },
          { key: 'Mod-o', run: () => { openFileDialog(); return true; } }
        ]),
        EditorView.updateListener.of((u) => {
          // 切换标签 / 恢复草稿时的程序化 dispatch 不应把目标标签标脏。
          if (loadingTab) return;
          if (u.docChanged) {
            const tab = currentTab();
            if (tab) { tab.dirty = true; renderTabs(); }
            setStatus('有未保存的更改', false);
            clearTimeout(saveTimer);
            saveTimer = setTimeout(() => setStatus('草稿已自动保存 · 文件未保存', false), 600);
            scheduleBackup();
            scheduleSessionSave();
            scheduleRender();
          }
          if (u.docChanged || u.selectionSet) {
            updateStats();
            const sel = view.state.selection.main;
            const bar = $('floatbar');
            if (sel.from !== sel.to) {
              try {
                const c = view.coordsAtPos(sel.head);
                bar.style.left = Math.min(c.left, window.innerWidth - 180) + 'px';
                bar.style.top = Math.max(4, c.top - 36) + 'px';
                bar.classList.add('show');
              } catch (e) { bar.classList.remove('show'); }
            } else bar.classList.remove('show');
          }
        })
      ]
    }),
    parent: $('editor')
  });
}

function bindUI() {
  // 侧栏宽度：拖拽调整并记住偏好（180–480px）。
  const sidebar = $('sidebar');
  const resizer = $('sidebarResizer');
  if (sidebar && resizer) {
    try {
      const saved = parseInt(localStorage.getItem('mdstudio:sidebar-width'), 10);
      if (saved >= 180 && saved <= 480) sidebar.style.width = saved + 'px';
    } catch (e) { /* 隐私模式下忽略 */ }
    resizer.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const left = $('workspace').getBoundingClientRect().left;
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      resizer.style.background = 'var(--accent)';
      const move = (ev) => {
        const w = Math.max(180, Math.min(480, ev.clientX - left));
        sidebar.style.width = w + 'px';
      };
      const up = () => {
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        resizer.style.background = '';
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
        const w = parseInt(sidebar.style.width, 10);
        if (w) { try { localStorage.setItem('mdstudio:sidebar-width', String(w)); } catch (err) { /* noop */ } }
        renderTree();
      };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
  }
  // Markdown 正文宽度：拖右侧手柄调整，双击恢复默认，宽度持久化。
  const mdWrap = $('mdWrap');
  const mdResizer = $('mdWidthResizer');
  if (mdWrap && mdResizer) {
    const preview = $('previewPane');
    const applyWidth = (w) => preview.style.setProperty('--md-width', Math.round(w) + 'px');
    const clamp = (w) => Math.max(480, Math.min(Math.max(520, preview.clientWidth - 48), w));
    let saved = 760;
    try { saved = parseInt(localStorage.getItem('mdstudio:md-width'), 10) || 760; } catch (e) { /* noop */ }
    // 此刻还在分栏初始化阶段，preview 宽度暂准，不 clamp；父容器会自然限制 max-width。
    applyWidth(saved);
    mdResizer.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const rect = mdWrap.getBoundingClientRect();
      const center = rect.left + rect.width / 2;
      mdResizer.classList.add('dragging');
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      const move = (ev) => applyWidth(clamp((ev.clientX - center) * 2));
      const up = () => {
        mdResizer.classList.remove('dragging');
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
        try { localStorage.setItem('mdstudio:md-width', preview.style.getPropertyValue('--md-width')); } catch (err) { /* noop */ }
      };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
    mdResizer.addEventListener('dblclick', (e) => {
      e.preventDefault();
      applyWidth(clamp(760));
      try { localStorage.setItem('mdstudio:md-width', preview.style.getPropertyValue('--md-width')); } catch (err) { /* noop */ }
    });
  }
  $('btnOpen').onclick = openFileDialog;
  $('btnFolder').onclick = async () => {
    if (!api) return;
    try { await api.addRoot(); await reloadTree(); } catch (e) { toast('打开文件夹失败：' + e.message); }
  };
  if ($('workspaceTitle')) $('workspaceTitle').onclick = () => openWorkspaceManager();
  if ($('btnNewWorkspace')) $('btnNewWorkspace').onclick = () => openWorkspaceManager('create');
  if ($('btnWorkspaceSettings')) $('btnWorkspaceSettings').onclick = () => openWorkspaceManager();
  if ($('btnSideSearch')) $('btnSideSearch').onclick = openSearch;
  if ($('btnAddDir')) $('btnAddDir').onclick = async () => {
    if (!api) return;
    try { await api.addRoot(); await reloadTree(); toast('已关联目录到当前工作区'); } catch (e) { toast('关联目录失败：' + e.message); }
  };
  const treeScrollEl = $('treeScroll');
  treeScrollEl.onscroll = () => {
    if (treeScrollTimer) return;
    treeScrollTimer = requestAnimationFrame(() => { treeScrollTimer = 0; renderTree(); });
  };
  // 文件树横向平移：空白处拖拽、Shift + 拖拽或中键拖拽都能左右拉动目录区域。
  treeScrollEl.addEventListener('mousedown', (e) => {
    const onRow = !!e.target.closest('.tree-row');
    if (!(e.button === 1 || e.shiftKey || !onRow)) return;
    e.preventDefault();
    treePanning = true;
    const startX = e.clientX;
    const startLeft = treeScrollEl.scrollLeft;
    treeScrollEl.classList.add('panning');
    const move = (ev) => { treeScrollEl.scrollLeft = Math.max(0, startLeft - (ev.clientX - startX)); };
    const up = () => {
      treePanning = false;
      treeScrollEl.classList.remove('panning');
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });
  $('btnSave').onclick = () => save(false);
  $('btnExport').onclick = exportHtml;
  $('btnPdf').onclick = exportPdf;
  $('btnDocx').onclick = exportDocx;
  $('btnSearch').onclick = openSearch;
  $('btnCloseSearch').onclick = () => $('searchDialog').close();
  $('searchInput').oninput = (e) => { clearTimeout(runSearch.t); runSearch.t = setTimeout(runSearch, 220); };
  if ($('searchFilterInput')) $('searchFilterInput').oninput = renderSearchResults;
  $('searchResults').onclick = (e) => {
    const b = e.target.closest('.search-result'); if (!b || !api) return;
    openDoc(b.dataset.path);
    $('searchDialog').close();
    setTimeout(() => jumpToLine(+b.dataset.line), 300);
  };
  $('btnSettings').onclick = openSettings;
  $('btnSaveSettings').onclick = saveSettings;
  $('btnPerf').onclick = openPerf;
  $('btnClosePerf').onclick = () => $('perfDialog').close();
  if ($('perfDialog')) $('perfDialog').onclose = () => measureFps(false);
  $('btnTheme').onclick = () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    if (api) api.setTheme(next);
    refreshMermaidTheme();
  };
  $('btnSidebar').onclick = () => $('app').classList.toggle('hide-sidebar');
  $('btnHelp').onclick = () => $('helpDialog').showModal();
  $('btnCloseHelp').onclick = () => $('helpDialog').close();
  if ($('inputDialog')) {
    $('btnInputCancel').onclick = () => resolveInput(null);
    $('btnInputConfirm').onclick = () => resolveInput($('inputValue').value);
    $('inputValue').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); resolveInput($('inputValue').value); } };
    $('inputDialog').onclose = () => { if (inputResolver) resolveInput(null); };
  }
  if ($('confirmDialog')) {
    $('btnConfirmCancel').onclick = () => resolveConfirm(false);
    $('btnConfirmOk').onclick = () => resolveConfirm(true);
    $('confirmDialog').onclose = () => { if (confirmResolver) resolveConfirm(false); };
  }
  $('modeGroup').onclick = (e) => { const b = e.target.closest('button'); if (b) setMode(b.dataset.mode); };
  $('treeFilter').oninput = (e) => { treeFilter = e.target.value; renderTree(); };
  $('treeRoots').onclick = async (e) => {
    const rm = e.target.closest('[data-remove]');
    if (rm) { roots = await api.removeRoot(rm.dataset.remove); childrenCache.delete(rm.dataset.remove); pathIndex.delete(rm.dataset.remove); await renderRoots(); renderTree(); return; }
    if (e.target.id === 'addRoot') $('btnFolder').click();
  };
  $('treeList').onclick = (e) => {
    const row = e.target.closest('.tree-row'); if (!row) return;
    if (row.dataset.virtual === 'workspace') { openWorkspaceManager(); return; }
    const p = row.dataset.path;
    const info = nodeInfo(p);
    if (info.type === 'dir') toggleDir(p); else openDoc(p);
  };
  $('treeList').ondblclick = (e) => { const row = e.target.closest('.tree-row'); if (row && row.dataset.virtual !== 'workspace' && nodeInfo(row.dataset.path).type === 'file') openDoc(row.dataset.path); };
  $('treeList').oncontextmenu = (e) => {
    const row = e.target.closest('.tree-row'); if (!row || row.dataset.virtual === 'workspace') return;
    e.preventDefault(); showContextMenu(e.clientX, e.clientY, row.dataset.path);
  };
  $('treeList').ondragstart = (e) => {
    const row = e.target.closest('.tree-row');
    if (!row || row.dataset.virtual === 'workspace' || treePanning || e.shiftKey) { e.preventDefault(); return; }
    e.dataTransfer.setData('text/plain', row.dataset.path);
    e.dataTransfer.effectAllowed = 'move';
  };
  $('treeList').ondragover = (e) => {
    const row = e.target.closest('.tree-row');
    if (row && nodeInfo(row.dataset.path).type === 'dir' && row.dataset.virtual !== 'workspace') {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
    }
  };
  $('treeList').ondrop = async (e) => {
    const row = e.target.closest('.tree-row'); if (!row) return;
    e.preventDefault();
    const from = e.dataTransfer.getData('text/plain');
    const to = row.dataset.path;
    if (!from || from === to || row.dataset.virtual === 'workspace' || nodeInfo(to).type !== 'dir') return;
    const r = await api.treeAction('move', from, { toDir: to });
    if (r && r.ok) {
      // 移动当前打开的文件后，标签路径与树定位都要跟着更新。
      if (r.path && activePath === from) {
        activePath = r.path;
        const tab = currentTab();
        if (tab && tab.path === from) tab.path = r.path;
      }
      toast('已移动');
      await refreshTreeData();
      if (activePath) await revealPathInTree(activePath);
    } else if (r && !r.canceled) toast('移动失败：' + (r.error || '未知错误'));
  };
  $('ctxmenu').onclick = async (e) => { const b = e.target.closest('button'); if (!b) return; $('ctxmenu').classList.remove('show'); await treeAction(b.dataset.act, $('ctxmenu').dataset.path); };
  document.addEventListener('click', (e) => { if (!e.target.closest('#ctxmenu')) $('ctxmenu').classList.remove('show'); });
  document.addEventListener('scroll', () => $('ctxmenu').classList.remove('show'), true);
  window.addEventListener('resize', () => $('ctxmenu').classList.remove('show'));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('ctxmenu').classList.remove('show'); });
  $('floatbar').onclick = (e) => { const b = e.target.closest('[data-fmt]'); if (b) applyFormat(b.dataset.fmt); };
  $('tabbar').onclick = (e) => {
    if (e.target.closest('[data-new]')) { openTab(null, '', '未命名.md'); return; }
    const close = e.target.closest('[data-close]');
    if (close) { closeTab(close.dataset.close); return; }
    const tab = e.target.closest('.tab');
    if (tab && tab.dataset.id !== activeId) { syncCurrent(); activeId = tab.dataset.id; loadActiveIntoEditor(); renderTabs(); scheduleSessionSave(); }
  };
  $('outline').onclick = (e) => {
    const b = e.target.closest('.outline-item'); if (!b) return;
    jumpToLine(+b.dataset.line);
  };
  $('preview').onclick = (e) => {
    const cb = e.target.closest('input[type="checkbox"]');
    if (!cb) return;
    const host = cb.closest('[data-line]');
    if (!host || !view) return;
    const line = +host.dataset.line + 1;
    if (line < 1 || line > view.state.doc.lines) return;
    const l = view.state.doc.line(line);
    const m = l.text.match(/^(\s*([-*+]|\d+\.)\s+)\[([ xX])\]/);
    if (!m) return;
    const replacement = m[1] + '[' + (cb.checked ? 'x' : ' ') + ']';
    view.dispatch({ changes: { from: l.from, to: l.from + m[0].length, insert: replacement } });
  };
  $('previewPane').onscroll = () => {
    // 快速滚动时每帧只渲染少量块，停下后再补齐，避免主线程被批量解析占满。
    renderVisibleChunks(2);
    clearTimeout(renderVisibleChunks.idle);
    renderVisibleChunks.idle = setTimeout(() => renderVisibleChunks(10), 140);
    captureScroll();
    scheduleSessionSave(800);
    if (previewScrollTimer) return;
    previewScrollTimer = requestAnimationFrame(() => {
      previewScrollTimer = 0;
      if (syncing) return;
      syncing = true;
      const top = $('previewPane').scrollTop + 10;
      let lo = 0, hi = chunks.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (chunkTops[mid] <= top) lo = mid + 1; else hi = mid; }
      const ci = Math.max(0, lo - 1);
      let bestLine = chunks[ci] ? chunks[ci].start : 0;
      // 只在当前块附近找带行号的元素，避免全量遍历造成滚动卡顿。
      for (let i = Math.max(0, ci - 1); i <= Math.min(chunks.length - 1, ci + 1); i++) {
        const chunk = $('preview').querySelector('.chunk[data-chunk="' + i + '"]');
        if (!chunk) continue;
        chunk.querySelectorAll('[data-line]').forEach((el) => {
          if (el.offsetTop <= top && +el.dataset.line > bestLine) bestLine = +el.dataset.line;
        });
      }
      if (bestLine && view) {
        const pos = view.state.doc.line(Math.min(bestLine + 1, view.state.doc.lines)).from;
        view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'start' }) });
      }
      setTimeout(() => { syncing = false; }, 80);
    });
  };
  view.scrollDOM.addEventListener('scroll', () => {
    captureScroll();
    scheduleSessionSave(800);
    if (editorScrollTimer) return;
    editorScrollTimer = requestAnimationFrame(() => {
      editorScrollTimer = 0;
      if (syncing) return;
      syncing = true;
      const line = view.state.doc.lineAt(view.viewport.from).number;
      const ci = chunkForLine(line - 1);
      if (ci >= 0) {
        ensureChunk(ci);
        $('previewPane').scrollTop = Math.max(0, (chunkTops[ci] || 0) - 8);
      }
      setTimeout(() => { syncing = false; }, 80);
    });
  });

  const divider = $('divider');
  divider.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const move = (ev) => {
      const r = $('main').getBoundingClientRect();
      let pct = (ev.clientX - r.left) / r.width;
      pct = Math.max(0.2, Math.min(0.8, pct));
      $('editor').parentElement.style.flex = pct + ' 1 0';
      $('previewPane').style.flex = (1 - pct) + ' 1 0';
    };
    const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); };
    document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
  });
}

// 供 Web 适配器的当前文档搜索使用。
export function getCurrentContent() { return currentContent(); }

// 供 Web 落地页「示例文档」调用：源码为唯一真相源。
export function openDocument(content, title = '未命名.md', path = null) {
  openTab(path, content, title);
  if (path) { activePath = path; revealPathInTree(path); }
  renderDoc();
  view.focus();
  return currentTab();
}

export function boot() {
  api = normalizeHost(window.mdHost || window.mdApi || null);
  try { document.documentElement.dataset.theme = localStorage.getItem('mdstudio:theme') || 'light'; } catch (e) { }
  const initial = (() => { try { return localStorage.getItem('mdstudio:doc'); } catch (e) { return null; } })() || DEFAULT_DOC;
  createEditor(initial);
  createWysiwyg();
  openTab(null, initial, '未命名.md');
  bindUI();
  // 默认优先展示预览；若存在带版本的会话快照，随后恢复为上次的标签页与模式。
  setMode('preview');
  renderDoc();
  setStatus('就绪', true);
  loadSettings();
  startBackup();
  restoreSession().then((ok) => {
    booting = false;
    if (!ok) setTimeout(checkRecovery, 600);
    scheduleSessionSave(0);
  }).catch(() => {
    booting = false;
    setTimeout(checkRecovery, 600);
  });

  if (api) {
    if (api.onTheme) api.onTheme((t) => { document.documentElement.dataset.theme = t; refreshMermaidTheme(); });
    if (api.onFileOpened) api.onFileOpened((p, content) => { openTab(p, content, p.split(/[\\/]/).pop()); activePath = p; renderTree(); revealPathInTree(p); toast('已打开 ' + p.split(/[\\/]/).pop()); });
    if (api.onMenuAction) api.onMenuAction((a) => {
      if (a === 'open') openFileDialog();
      else if (a === 'openFolder') $('btnFolder').click();
      else if (a === 'save') save(false);
      else if (a === 'saveAs') save(true);
      else if (a === 'export') exportHtml();
      else if (a === 'pdf') exportPdf();
      else if (a === 'docx') exportDocx();
      else if (a === 'search') openSearch();
      else if (a === 'settings') openSettings();
      else if (a === 'edit' || a === 'split' || a === 'preview') setMode(a);
      else if (a === 'theme') $('btnTheme').click();
      else if (a === 'help') $('btnHelp').click();
    });
    loadWorkerSource(api).then((src) => { if (src) setupWorker(src); });
    if (api.roots) initTree();
  } else {
    loadWorkerSource(null).then((src) => { if (src) setupWorker(src); });
    renderTree();
  }
  view.focus();
}
