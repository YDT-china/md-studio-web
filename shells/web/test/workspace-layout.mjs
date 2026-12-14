import { chromium } from 'playwright-core';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:4173/';
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const errors = [];
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

await page.addInitScript(() => {
  const permission = { queryPermission: async () => 'granted', requestPermission: async () => 'granted' };
  const file = (name, content = '# ' + name + '\n\n内容\n') => ({
    kind: 'file', name, ...permission,
    getFile: async () => ({ name, text: async () => content }),
    createWritable: async () => ({ write: async () => {}, close: async () => {} })
  });
  const dir = (name, children = {}) => ({
    kind: 'directory', name, ...permission,
    entries: async function* () { for (const [n, h] of Object.entries(children)) yield [n, h]; },
    getDirectoryHandle: async (n, opts) => {
      if (children[n]) return children[n];
      if (opts && opts.create) { children[n] = dir(n); return children[n]; }
      throw new Error('not found');
    },
    getFileHandle: async (n, opts) => {
      if (children[n]) return children[n];
      if (opts && opts.create) { children[n] = file(n); return children[n]; }
      throw new Error('not found');
    },
    removeEntry: async (n) => { delete children[n]; }
  });
  window.showDirectoryPicker = async () => dir('项目', { 'README.md': file('README.md') });
});

async function assertCentered(selector) {
  await page.waitForTimeout(80);
  const box = await page.locator(selector).boundingBox();
  if (!box) throw new Error(selector + ' 没有可见区域');
  const vp = page.viewportSize();
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  if (Math.abs(cx - vp.width / 2) > 6 || Math.abs(cy - vp.height / 2) > 6) {
    throw new Error(selector + ' 未居中: ' + JSON.stringify({ box, vp }));
  }
}

try {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.click('#landStart');

  if (!(await page.locator('#previewPane').isVisible())) throw new Error('默认未展示预览');
  if (await page.locator('#editor').isVisible()) throw new Error('默认仍展示源码编辑器');
  if (!(await page.locator('[data-mode="preview"]').evaluate((el) => el.classList.contains('active')))) {
    throw new Error('预览模式按钮未激活');
  }

  await page.evaluate(() => {
    const body = Array.from({ length: 40 }, (_, i) => `第 ${i + 1} 段：把目标标题推到首屏之外。`).join('\n\n');
    window.mdStudioWeb.openDocument(`# 顶部标题\n\n${body}\n\n## 跳转目标\n`, '大纲跳转测试.md');
  });
  await page.waitForTimeout(500);

  if (!(await page.locator('#outlinePopover').isHidden())) throw new Error('大纲默认未收起');
  await page.click('#btnOutline');
  if (!(await page.locator('#outlinePopover').isVisible())) throw new Error('右上角大纲未展开');
  await page.waitForTimeout(300);
  const drawer = await page.locator('#outlinePopover').boundingBox();
  const vp0 = page.viewportSize();
  if (!drawer || drawer.x < vp0.width * 0.6) throw new Error('大纲未从右侧抽屉展示');
  if (drawer.width > 320) throw new Error('大纲抽屉过宽');
  if (drawer.height < vp0.height * 0.5) throw new Error('大纲抽屉高度不足');
  await page.screenshot({ path: '/tmp/md-studio-outline-side-drawer.png' });
  const target = page.locator('#outline .outline-item', { hasText: '跳转目标' });
  if (!(await target.count())) throw new Error('大纲缺少跳转目标项');
  await target.click();
  await page.waitForTimeout(800);
  const jumped = await page.evaluate(() => document.getElementById('previewPane').scrollTop);
  if (jumped < 100) throw new Error('点击大纲后预览未跳转：' + jumped);
  if (!(await page.locator('#outlinePopover').isHidden())) throw new Error('大纲跳转后未自动收起');
  await page.screenshot({ path: '/tmp/md-studio-outline-jump.png' });

  const dialogs = [
    ['#btnSearch', '#searchDialog', '#btnCloseSearch'],
    ['#btnPerf', '#perfDialog', '#btnClosePerf'],
    ['#btnSettings', '#settingsDialog', null]
  ];
  for (const [openBtn, dialog, closeBtn] of dialogs) {
    await page.click(openBtn);
    await assertCentered(dialog);
    const bg = await page.locator(dialog).evaluate((el) => getComputedStyle(el).backgroundColor);
    const parts = (bg.match(/rgba?\(([^)]+)\)/)?.[1] || '').split(',').map((s) => parseFloat(s));
    if (parts.length === 4 && parts[3] < 1) throw new Error(dialog + ' 背景仍透明：' + bg);
    if (dialog === '#searchDialog') await page.screenshot({ path: '/tmp/md-studio-dialog-opaque.png' });
    if (closeBtn) await page.click(closeBtn);
    else await page.evaluate((id) => document.querySelector(id).close(), dialog);
  }

  await page.click('#btnNewWorkspace');
  await assertCentered('#workspaceDialog');
  await page.fill('#newWorkspaceName', '11-AI');
  await page.click('#btnCreateWorkspace');
  await page.waitForTimeout(300);
  await page.click('#btnCloseWorkspace');
  if ((await page.locator('#workspaceTitle').innerText()).trim() !== '11-AI') throw new Error('工作区命名未生效');
  if (!(await page.locator('.tree-row.is-workspace').innerText()).includes('11-AI')) throw new Error('树里未显示工作区名');

  await page.click('#btnAddDir');
  await page.waitForTimeout(500);
  const hasRoot = await page.evaluate(() =>
    [...document.querySelectorAll('.tree-row.is-root')].some((r) => r.textContent.includes('项目'))
  );
  if (!hasRoot) throw new Error('目录未关联到工作区');

  await page.click('#workspaceTitle');
  const activeRow = page.locator('.workspace-item.active');
  await activeRow.locator('.workspace-name').fill('重命名工作区');
  await activeRow.locator('button[data-act="rename"]').click();
  await page.waitForTimeout(300);
  if ((await page.locator('#workspaceTitle').innerText()).trim() !== '重命名工作区') throw new Error('工作区重命名未生效');
  await page.click('#btnCloseWorkspace');

  await page.click('#btnNewWorkspace');
  await page.fill('#newWorkspaceName', '第二个工作区');
  await page.click('#btnCreateWorkspace');
  await page.waitForTimeout(250);
  await page.evaluate(() => {
    const row = [...document.querySelectorAll('.workspace-item')]
      .find((r) => r.querySelector('.workspace-name').value === '重命名工作区');
    if (!row) throw new Error('待切换的工作区未找到');
    row.querySelector('button[data-act="switch"]').click();
  });
  await page.waitForTimeout(300);
  if ((await page.locator('#workspaceTitle').innerText()).trim() !== '重命名工作区') throw new Error('工作区切换失败');
  await page.click('#btnCloseWorkspace');

  await page.screenshot({ path: '/tmp/md-studio-workspace-layout.png' });
  console.log(JSON.stringify({ ok: true, errors, screenshot: '/tmp/md-studio-workspace-layout.png' }, null, 2));
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: err.message, errors }, null, 2));
  process.exitCode = 1;
} finally {
  await browser.close();
}
