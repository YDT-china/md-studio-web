import { chromium } from 'playwright-core';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:4173/';
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const errors = [];
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', (e) => errors.push(e.message));
page.on('dialog', (d) => { errors.push('native dialog: ' + d.message()); d.dismiss(); });
await page.addInitScript(() => {
  delete window.showOpenFilePicker;
  delete window.showDirectoryPicker;
});

try {
  await page.goto(BASE, { waitUntil: 'networkidle' });

  // 1) 降级态提示与打印兜底
  const compat = await page.locator('#compatMode').isVisible();
  if (!compat) throw new Error('无 FSA 时未显示兼容模式标记');
  const pdfText = (await page.locator('#btnPdf').textContent()).trim();
  if (pdfText !== '打印') throw new Error('Web 端未显示打印兜底按钮：' + pdfText);
  const offlineHref = await page.locator('#desktopLink').getAttribute('href');
  if (!offlineHref || !offlineHref.includes('md-studio-web-offline.zip')) throw new Error('落地页未挂离线包下载：' + offlineHref);

  // 2) 保存按钮区分草稿下载
  await page.click('#landDemo');
  await page.waitForTimeout(250);
  const saveText = (await page.locator('#btnSave').textContent()).trim();
  if (saveText !== '下载') throw new Error('未绑定文件的保存按钮应显示下载：' + saveText);

  // 3) 错词表可配置，并在性能面板生效
  await page.click('#btnSettings');
  await page.fill('#setTypos', '测试词=正确词');
  await page.click('#btnSaveSettings');
  await page.waitForTimeout(200);
  await page.evaluate(() => window.mdStudioWeb.openDocument('# 标题\n\n测试词\n'));
  await page.click('#btnPerf');
  await page.waitForTimeout(250);
  const perfText = await page.locator('#perfGrid').textContent();
  if (!perfText.includes('测试词→正确词')) throw new Error('自定义错词表未生效：' + perfText);
  await page.click('#btnClosePerf');

  // 4) 搜索 100 条上限提示 + 二次过滤
  await page.evaluate(() => {
    window.mdStudioWeb.host.searchWorkspace = async () => Array.from({ length: 100 }, (_, i) => ({
      path: '/示例.md', line: i, text: '关键词 ' + i
    }));
  });
  await page.click('#btnSearch');
  await page.fill('#searchInput', '关键词');
  await page.waitForTimeout(600);
  const hint = await page.locator('.search-hint').textContent();
  if (!hint.includes('已显示前 100 条')) throw new Error('搜索截断未提示：' + hint);
  const all = await page.locator('.search-result').count();
  await page.fill('#searchFilterInput', '关键词 9');
  await page.waitForTimeout(200);
  const filtered = await page.locator('.search-result').count();
  if (!(all === 100 && filtered > 0 && filtered < all)) throw new Error('二次过滤无效：' + JSON.stringify({ all, filtered }));
  await page.click('#btnCloseSearch');

  // 5) 工作区备份导出 / 导入
  const backup = await page.evaluate(() => window.mdStudioWeb.host.exportWorkspace());
  if (backup.kind !== 'mdstudio:workspace-backup' || backup.version !== 1 || !Array.isArray(backup.workspaces)) {
    throw new Error('导出备份结构不正确：' + JSON.stringify(backup).slice(0, 200));
  }
  await page.evaluate(() => window.mdStudioWeb.host.createWorkspace('临时工作区'));
  const before = await page.evaluate(() => window.mdStudioWeb.host.listWorkspaces());
  if (!before.some((w) => w.name === '临时工作区')) throw new Error('创建临时工作区失败');
  await page.evaluate((data) => window.mdStudioWeb.host.importWorkspace(data), backup);
  const after = await page.evaluate(() => window.mdStudioWeb.host.listWorkspaces());
  if (after.some((w) => w.name === '临时工作区')) throw new Error('导入备份后未恢复工作区列表');

  await page.screenshot({ path: '/tmp/md-studio-improvements.png' });
  console.log(JSON.stringify({ ok: true, compat, pdfText, offlineHref, hint: hint.trim(), filtered, backup: { kind: backup.kind, version: backup.version, workspaces: backup.workspaces.length }, errors }, null, 2));
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: err.message, errors }, null, 2));
  process.exitCode = 1;
} finally {
  await browser.close();
}
