import { chromium } from 'playwright-core';
import { writeFile } from 'node:fs/promises';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:4173/';
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const tmp = '/tmp/md-studio-fallback-input.md';
await writeFile(tmp, '# 来自本地文件\n\n- [ ] 降级路径可编辑\n', 'utf8');

const errors = [];
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
// 模拟 Firefox / Safari：移除 File System Access API。
await page.addInitScript(() => {
  delete window.showOpenFilePicker;
  delete window.showSaveFilePicker;
  delete window.showDirectoryPicker;
});

try {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  if (await page.locator('#btnFolder').isVisible()) throw new Error('无 FSA 时文件夹按钮未隐藏');
  const chooserPromise = page.waitForEvent('filechooser');
  await page.click('#landOpen');
  const chooser = await chooserPromise;
  await chooser.setFiles(tmp);
  await page.waitForTimeout(700);
  if (!(await page.locator('#preview').innerText()).includes('来自本地文件')) throw new Error('上传的 md 未打开');

  await page.click('[data-mode="split"]');
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('\n补充一行内容\n');
  await page.waitForTimeout(2000);

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#btnSave')
  ]);
  if (!download.suggestedFilename().endsWith('.md')) throw new Error('降级保存未下载 md');

  const backup = await page.evaluate(async () => {
    const h = window.mdStudioWeb.host;
    await h.writeBackup('test', 'IndexedDB 备份内容');
    return { read: await h.readBackup('test'), doc: localStorage.getItem('mdstudio:doc') };
  });
  if (backup.read !== 'IndexedDB 备份内容') throw new Error('IndexedDB 备份失败');
  if (!backup.doc || !backup.doc.includes('补充一行内容')) throw new Error('本地草稿未写入');

  await page.reload({ waitUntil: 'networkidle' });
  if (!(await page.locator('.cm-content').innerText()).includes('补充一行内容')) throw new Error('刷新后草稿未恢复');

  console.log(JSON.stringify({ ok: true, errors, downloaded: download.suggestedFilename() }, null, 2));
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: err.message, errors }, null, 2));
  process.exitCode = 1;
} finally {
  await browser.close();
}
