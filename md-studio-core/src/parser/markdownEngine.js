import MarkdownIt from 'markdown-it';
import taskLists from 'markdown-it-task-lists';
import anchor from 'markdown-it-anchor';

export const CHUNK_LINES = 400;

export function slugify(s) {
  return String(s).toLowerCase().trim().replace(/\s+/g, '-').replace(/[^\w\u4e00-\u9fa5-]/g, '');
}

/** markdown-it 配置：输出带 data-line 的 HTML，供源码↔预览定位。 */
export function makeMd() {
  const md = new MarkdownIt({ html: false, linkify: true, breaks: false });
  md.use(taskLists, { enabled: true, label: true });
  md.use(anchor, { slugify, permalink: false });
  const orig = md.renderer.renderToken.bind(md.renderer);
  md.renderer.renderToken = function (tokens, idx, options) {
    const token = tokens[idx];
    if (token.block && token.map && !token.attrGet('data-line')) token.attrSet('data-line', String(token.map[0]));
    return orig(tokens, idx, options);
  };
  return md;
}

/** 按空行切块，尊重代码围栏；大文件分块虚拟渲染的基础。 */
export function splitChunks(src, chunkLines = CHUNK_LINES) {
  const lines = String(src).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let start = 0, inFence = false, fenceChar = '', fenceLen = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fm = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (fm) {
      if (!inFence) { inFence = true; fenceChar = fm[1][0]; fenceLen = fm[1].length; }
      else if (fm[1][0] === fenceChar && fm[1].length >= fenceLen) { inFence = false; }
    }
    if (!inFence && /^\s*$/.test(line) && i - start + 1 >= chunkLines) {
      out.push({ start, end: i + 1, text: lines.slice(start, i + 1).join('\n') });
      start = i + 1;
    }
  }
  if (start < lines.length) out.push({ start, end: lines.length, text: lines.slice(start).join('\n') });
  return out;
}

/** 轻量大纲提取，不依赖 DOM，Worker / Web / Electron 通用。 */
export function extractOutline(src) {
  const items = [];
  String(src).split('\n').forEach((line, i) => {
    const m = line.match(/^ {0,3}(#{1,4})\s+(.*)$/);
    if (m) items.push({ line: i, level: m[1].length, title: m[2].replace(/\s+#+\s*$/, '') });
  });
  return items;
}
