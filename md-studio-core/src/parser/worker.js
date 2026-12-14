import MarkdownIt from 'markdown-it';
import taskLists from 'markdown-it-task-lists';
import anchor from 'markdown-it-anchor';

function slugify(s) {
  return String(s).toLowerCase().trim().replace(/\s+/g, '-').replace(/[^\w\u4e00-\u9fa5-]/g, '');
}

const md = new MarkdownIt({ html: false, linkify: true, breaks: false });
md.use(taskLists, { enabled: true, label: true });
md.use(anchor, { slugify, permalink: false });

const origRenderToken = md.renderer.renderToken.bind(md.renderer);
md.renderer.renderToken = function (tokens, idx, options) {
  const token = tokens[idx];
  if (token.block && token.map && !token.attrGet('data-line')) {
    token.attrSet('data-line', String(token.map[0]));
  }
  return origRenderToken(tokens, idx, options);
};

self.onmessage = function (e) {
  const { id, text } = e.data || {};
  try {
    const html = md.render(text || '');
    // 在解析阶段一次性打标记，主线程渲染时直接读取，省掉每次 innerHTML 字符串扫描。
    self.postMessage({
      id,
      html,
      flags: {
        mermaid: html.indexOf('language-mermaid') >= 0 || html.indexOf('class="mermaid"') >= 0,
        math: html.indexOf('$') >= 0,
        table: html.indexOf('<table') >= 0
      }
    });
  } catch (err) {
    self.postMessage({ id, html: '<p style="color:#dc2626">渲染失败：' + String(err && err.message || err) + '</p>' });
  }
};
