export const SAMPLE_DOC = `# MD Studio Web 示例文档

> 这是一份完全在浏览器里渲染的 Markdown：没有服务端，没有安装步骤。

## 快速上手

- 在左侧输入 \`/\` 打开斜杠命令面板
- 行首输入 \`#\` / \`>\` / \`-\` 会触发语法提示
- 输入 \`[[\` 可以补全本文档标题
- 在预览里勾选任务，会自动回写源码

- [x] 分块虚拟渲染
- [ ] 试着勾上我

## 行内公式与块级公式

质能方程 $E = mc^2$，高斯积分 $\\int_{-\\infty}^{\\infty} e^{-x^2} dx = \\sqrt{\\pi}$。

$$
\\begin{aligned}
f(x) &= \\sum_{n=0}^{\\infty} \\frac{f^{(n)}(0)}{n!}x^n \\\\
&= f(0) + f'(0)x + \\frac{f''(0)}{2}x^2 + \\cdots
\\end{aligned}
$$

## Mermaid 图表

\`\`\`mermaid
graph LR
  A[Markdown 源码] --> B[Worker 解析]
  B --> C[分块虚拟预览]
  C --> D[导出 HTML]
\`\`\`

## 代码与大表格

\`\`\`js
const greet = (name) => \`你好，\${name}！\`;
console.log(greet('世界'));
\`\`\`

| 能力 | Web | 桌面 |
| :--- | :---: | :---: |
| 实时预览 | ✅ | ✅ |
| 离线缓存 | ✅ | ✅ |
| 文件夹访问 | 浏览器授权 | 原生 |
| PDF / DOCX | 后续支持 | ✅ |

> 小提示：点击「开始写作」后，所有内容都保存在你的浏览器本机。`;

export function makeLargeDoc(lines = 100000) {
  const parts = ['# 十万行压力测试\n', '> 正文按需分块解析，DOM 节点受控。\n'];
  for (let i = 1; i <= lines; i++) {
    if (i % 5000 === 0) parts.push(`\n## 第 ${i / 5000} 节\n`);
    parts.push(`第 ${i} 行：这是一段用于测试滚动、分块渲染与大纲跳转的中文 Markdown 文本。\n`);
  }
  return parts.join('');
}
