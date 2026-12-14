export const slashOptions = [
  { label: '/h1', detail: '一级标题', apply: '# 标题\n' },
  { label: '/h2', detail: '二级标题', apply: '## 标题\n' },
  { label: '/table', detail: '插入表格', apply: '| 列 A | 列 B |\n| :--- | :---: |\n| 内容 | 内容 |\n' },
  { label: '/code', detail: '代码块', apply: '```js\n\n```\n' },
  { label: '/mermaid', detail: 'Mermaid 图', apply: '```mermaid\ngraph TD\n  A[开始] --> B[结束]\n```\n' },
  { label: '/math', detail: '数学公式', apply: '$$ E = mc^2 $$\n' },
  { label: '/task', detail: '任务列表', apply: '- [ ] 待办事项\n' },
  { label: '/footnote', detail: '脚注', apply: '文字[^1]\n\n[^1]: 脚注内容\n' },
  { label: '/hr', detail: '分隔线', apply: '\n---\n' },
  { label: '/details', detail: '折叠块', apply: '<details>\n<summary>标题</summary>\n\n内容\n\n</details>\n' }
];

/** 输入提示工厂：由 core 注入大纲与文件列表，避免模块持有全局状态。 */
export function createCompletion({ getOutline, getFiles }) {
  return function mdCompletion(ctx) {
    const line = ctx.state.doc.lineAt(ctx.pos);
    const before = line.text.slice(0, ctx.pos - line.from);
    let m;
    if ((m = before.match(/(?:^|\s)\/([\w]*)$/))) {
      return { from: ctx.pos - m[1].length - 1, options: slashOptions, validFor: /^\/[\w]*/ };
    }
    if ((m = before.match(/^(#{1,6})\s*$/))) {
      return { from: line.from, options: [1, 2, 3, 4, 5, 6].map((n) => ({ label: '#'.repeat(n) + ' 标题', apply: '#'.repeat(n) + ' ' })) };
    }
    if (/^>\s*$/.test(before)) return { from: line.from, options: [{ label: '> 引用', apply: '> ' }] };
    if ((m = before.match(/^(\s*)([-*+]|\d+\.)\s*$/))) {
      return { from: line.from, options: [{ label: '- [ ] 任务', apply: '- [ ] ' }, { label: '- 列表', apply: '- ' }, { label: '1. 有序列表', apply: '1. ' }] };
    }
    if ((m = before.match(/^```(\w*)$/))) {
      return { from: ctx.pos - m[1].length, options: ['js', 'ts', 'python', 'json', 'html', 'css', 'bash', 'mermaid', 'markdown'].map((lang) => ({ label: lang, apply: lang })) };
    }
    if ((m = before.match(/\[\[([^\]]*)$/))) {
      const opts = getOutline().map((h) => ({ label: h.title, detail: '第 ' + (h.line + 1) + ' 行', apply: '[[' + h.title + ']]' }));
      return { from: ctx.pos - m[1].length - 2, options: opts };
    }
    if ((m = before.match(/\]\(([^)]*)$/))) {
      const opts = getFiles().slice(0, 60).map((f) => ({ label: f.name, detail: f.path, apply: '](' + f.path.replace(/\\/g, '/') + ')' }));
      return { from: ctx.pos - m[1].length - 2, options: opts };
    }
    return null;
  };
}
