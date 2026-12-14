import { chromium } from 'playwright-core';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:4173/';
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const errors = [];

const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

try {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.click('#landStart');
  if (!(await page.locator('#landing').isHidden())) throw new Error('落地页未关闭');
  // 默认预览优先，打字前切回分栏。
  await page.click('[data-mode="split"]');
  await page.waitForSelector('.cm-content');

  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('# 浏览器测试标题\n\n行内公式 $E=mc^2$\n');
  await page.waitForTimeout(900);
  const tabTitle = await page.locator('.tab.active .name').innerText();
  if (!tabTitle.includes('浏览器测试标题')) throw new Error('未命名文档未根据正文标题自动命名：' + tabTitle);
  const preview = await page.locator('#preview').innerText();
  if (!preview.includes('浏览器测试标题')) throw new Error('预览未渲染标题');
  if ((await page.locator('#preview .katex').count()) < 1) throw new Error('KaTeX 未渲染');

  if (!(await page.locator('#outlinePopover').isHidden())) throw new Error('大纲默认应收起');
  await page.click('#btnOutline');
  await page.waitForTimeout(200);
  if (!(await page.locator('#outlinePopover').isVisible())) throw new Error('右侧大纲未展开');
  if (!(await page.locator('#outline').innerText()).includes('浏览器测试标题')) throw new Error('大纲未更新');
  await page.click('#btnOutlineClose');
  if (!(await page.locator('#outlinePopover').isHidden())) throw new Error('大纲关闭按钮无效');

  await page.click('[data-mode="wysiwyg"]');
  await page.waitForSelector('.ProseMirror');
  await page.click('[data-mode="split"]');

  await page.locator('.brand').click();
  await page.click('#landDemo');
  await page.waitForTimeout(2500);
  if ((await page.locator('.mermaid-rendered svg').count()) < 1) throw new Error('Mermaid 未渲染');
  if (!(await page.locator('#preview').innerText()).includes('MD Studio Web 示例文档')) throw new Error('示例文档未加载');

  await page.screenshot({ path: '/tmp/md-studio-web-smoke.png', fullPage: false });
  console.log(JSON.stringify({ ok: true, errors, screenshot: '/tmp/md-studio-web-smoke.png' }, null, 2));
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: err.message, errors }, null, 2));
  process.exitCode = 1;
} finally {
  await browser.close();
}
