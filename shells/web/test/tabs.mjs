import { chromium } from 'playwright-core';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:4173/';
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const errors = [];
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', (e) => errors.push(e.message));
page.on('dialog', (d) => d.accept());
const editorText = () => page.locator('.cm-content').innerText();
const clickTab = (name) => page.evaluate((n) => {
  const el = [...document.querySelectorAll('.tab')].find((t) => t.textContent.includes(n));
  if (!el) throw new Error('tab not found: ' + n);
  el.click();
}, name);

try {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.click('#landStart');
  await page.click('[data-mode="split"]');
  await page.evaluate(() => window.mdStudioWeb.openDocument('# 文档 A\n\nAAA-A', 'A.md'));
  await page.evaluate(() => window.mdStudioWeb.openDocument('# 文档 B\n\nBBB-B', 'B.md'));
  await page.waitForTimeout(300);

  await clickTab('A.md');
  if (!(await editorText()).includes('AAA-A')) throw new Error('切回 A 后源码丢失');

  // WYSIWYG 编辑后切换标签，内容不能被旧源码覆盖。
  await page.click('[data-mode="wysiwyg"]');
  await page.locator('.ProseMirror').click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('\n\nWYSIWYG-ONLY-A');
  await page.waitForTimeout(300);
  await clickTab('B.md');
  if (!(await editorText()).includes('BBB-B')) throw new Error('B 标签内容被 A 覆盖');
  await clickTab('A.md');
  await page.click('[data-mode="split"]');
  if (!(await editorText()).includes('WYSIWYG-ONLY-A')) throw new Error('WYSIWYG 编辑内容在切回后丢失');

  // 关闭当前标签不能把它的内容写进另一个标签。
  await page.evaluate(() => {
    const tab = [...document.querySelectorAll('.tab')].find((t) => t.textContent.includes('A.md'));
    tab.querySelector('.close').click();
  });
  await page.waitForSelector('#confirmDialog[open]');
  await page.click('#btnConfirmOk');
  await page.waitForTimeout(300);
  if ((await editorText()).includes('WYSIWYG-ONLY-A')) throw new Error('关闭 A 后内容串进了 B');
  if (!(await editorText()).includes('BBB-B')) throw new Error('关闭 A 后 B 内容损坏');

  // 切换不应把目标标签误标脏。
  await page.evaluate(() => window.mdStudioWeb.openDocument('# 文档 C\n\nCCC-C', 'C.md'));
  await clickTab('B.md');
  const dirty = await page.evaluate(() => {
    const tab = [...document.querySelectorAll('.tab')].find((t) => t.textContent.includes('B.md'));
    return !!tab.querySelector('.dirty');
  });
  if (dirty) throw new Error('仅切换标签就把 B 标脏');

  await page.click('[data-new]');
  await page.waitForTimeout(200);
  const hasBlank = await page.evaluate(() =>
    [...document.querySelectorAll('.tab .name')].some((e) => e.textContent.trim() === '未命名.md')
  );
  if (!hasBlank) throw new Error('新建标签按钮无效');

  console.log(JSON.stringify({ ok: true, errors }, null, 2));
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: err.message, errors }, null, 2));
  process.exitCode = 1;
} finally {
  await browser.close();
}
