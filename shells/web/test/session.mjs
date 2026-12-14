import { chromium } from 'playwright-core';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:4173/';
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const errors = [];
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

try {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.click('#landStart');
  await page.click('[data-mode="split"]');
  await page.evaluate(() => {
    window.mdStudioWeb.openDocument('# 文档 A\n\nAAA-A', 'A.md');
    window.mdStudioWeb.openDocument('# 文档 B\n\nBBB-B', 'B.md');
  });
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('\nBBB-EDITED');
  await page.waitForTimeout(900);

  const saved = await page.evaluate(async () => {
    const raw = await window.mdStudioWeb.host.readBackup('session:v2');
    const session = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return {
      kind: session?.kind,
      version: session?.version,
      mode: session?.mode,
      landingHidden: session?.landingHidden,
      tabs: (session?.tabs || []).map((t) => t.title),
      meta: JSON.parse(localStorage.getItem('mdstudio:session-meta') || 'null')
    };
  });
  if (saved.kind !== 'md-studio-session' || saved.version !== 2) throw new Error('会话记录缺少严格版本标识');
  if (!saved.tabs.some((t) => t.includes('文档 A')) || !saved.tabs.some((t) => t.includes('文档 B'))) throw new Error('会话未保存全部标签页：' + JSON.stringify(saved));
  if (saved.mode !== 'split' || saved.landingHidden !== true) throw new Error('模式或首页状态未写入会话');
  if (!saved.meta || saved.meta.version !== 2 || saved.meta.tabs < 2) throw new Error('会话迁移元信息缺失');

  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(600);
  if (!(await page.locator('#landing').isHidden())) throw new Error('刷新后又回到首页');
  const titles = await page.evaluate(() => [...document.querySelectorAll('.tab .name')].map((e) => e.textContent));
  if (!titles.some((t) => t.includes('文档 A')) || !titles.some((t) => t.includes('文档 B'))) throw new Error('刷新后标签页未恢复：' + JSON.stringify(titles));
  const activeTitle = await page.locator('.tab.active .name').innerText();
  if (!activeTitle.includes('文档 B')) throw new Error('刷新后激活标签页不对：' + activeTitle);
  const editor = await page.locator('.cm-content').innerText();
  if (!editor.includes('BBB-EDITED')) throw new Error('刷新后编辑内容丢失');
  if (!(await page.locator('[data-mode="split"]').evaluate((el) => el.classList.contains('active')))) {
    throw new Error('刷新后编辑模式未恢复');
  }
  if ((await page.locator('.sidebar-foot').count()) !== 0) throw new Error('侧栏脚注仍在展示');
  const metrics = await page.locator('.status-metrics').boundingBox();
  const footer = await page.locator('.statusbar').boundingBox();
  if (!metrics || !footer || metrics.x < footer.width * 0.5) throw new Error('状态信息未靠右展示');

  await page.screenshot({ path: '/tmp/md-studio-session-restore.png' });
  console.log(JSON.stringify({ ok: true, errors, saved, screenshot: '/tmp/md-studio-session-restore.png' }, null, 2));
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: err.message, errors }, null, 2));
  process.exitCode = 1;
} finally {
  await browser.close();
}
