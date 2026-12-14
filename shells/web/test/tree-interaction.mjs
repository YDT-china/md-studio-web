import { chromium } from 'playwright-core';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:4173/';
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const LONG_NAME = '这是一个特别特别特别特别特别特别特别特别特别特别特别特别特别长的文件名用于触发横向滚动.md';
const errors = [];
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
page.on('pageerror', (e) => errors.push(e.message));
page.on('dialog', (d) => { errors.push('native dialog: ' + d.message()); d.dismiss(); });

await page.addInitScript((longName) => {
  const permission = {
    queryPermission: async () => 'granted',
    requestPermission: async () => 'granted'
  };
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
  window.showDirectoryPicker = async () => dir('项目', {
    docs: dir('docs', {
      '深层目录': dir('深层目录', {
        '目标文档.md': file('目标文档.md', '# 目标文档\n\n正文'),
        [longName]: file(longName)
      })
    }),
    src: dir('src', { 'index.md': file('index.md') })
  });
}, LONG_NAME);

const clickRow = async (name) => {
  // 虚拟滚动会回收视口外的行，先回到顶部再按名字点击。
  await page.evaluate(() => { document.getElementById('treeScroll').scrollTop = 0; });
  await page.waitForTimeout(140);
  const clicked = await page.evaluate((n) => {
    const el = [...document.querySelectorAll('.tree-row')].find((r) => r.textContent.includes(n));
    if (!el) return false;
    el.click();
    return true;
  }, name);
  if (!clicked) {
    const visible = await page.evaluate(() => [...document.querySelectorAll('.tree-row')].map((r) => r.textContent.trim()).join(' | '));
    throw new Error('row not found: ' + name + ' | visible: ' + visible);
  }
  await page.waitForTimeout(260);
};
const hasRow = (name) => page.evaluate((n) => [...document.querySelectorAll('.tree-row')].some((r) => r.textContent.includes(n)), name);

try {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.click('#landFolder');
  await page.waitForFunction(
    () => [...document.querySelectorAll('.tree-row')].some((r) => r.textContent.includes('项目')),
    null,
    { timeout: 10000 }
  );

  await clickRow('项目');
  await clickRow('docs');
  await clickRow('深层目录');
  await clickRow('目标文档.md');
  await page.waitForTimeout(450);

  // 1) 打开文件时定位到左侧树：目标行同时具备 revealed 与 active 状态。
  const targetPath = await page.evaluate(() => {
    const el = document.querySelector('.tree-row.revealed');
    return el ? el.dataset.path : null;
  });
  if (!targetPath || !targetPath.includes('目标文档.md')) throw new Error('打开文件未定位到树节点：' + targetPath);
  const revealed = await page.evaluate(() => {
    const el = document.querySelector('.tree-row.revealed');
    return { text: el.textContent, active: el.classList.contains('active') };
  });
  if (!revealed.active) throw new Error('定位节点未同时标记为当前文件');

  // 折叠祖先后再用 openDocument 打开同一路径，验证自动逐级展开。
  await clickRow('项目');
  await page.waitForTimeout(200);
  if (await hasRow('目标文档.md')) throw new Error('折叠后目标行仍可见，测试前提不成立');
  await page.evaluate((path) => {
    window.mdStudioWeb.openDocument(window.mdStudioWeb.getCurrentContent(), '目标文档.md', path);
  }, targetPath);
  await page.waitForFunction(() => !!document.querySelector('.tree-row.revealed'), null, { timeout: 5000 });
  if (!(await hasRow('目标文档.md'))) throw new Error('重新打开后未自动展开祖先目录');

  // 2) 侧栏宽度可拖拽并持久化。
  const before = await page.locator('#sidebar').boundingBox();
  const resizer = await page.locator('#sidebarResizer').boundingBox();
  if (!resizer) throw new Error('侧栏拖拽条不存在');
  await page.mouse.move(resizer.x + resizer.width / 2, resizer.y + 140);
  await page.mouse.down();
  await page.mouse.move(resizer.x + resizer.width / 2 + 90, resizer.y + 140, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(220);
  const after = await page.locator('#sidebar').boundingBox();
  if (!(after.width - before.width > 60)) throw new Error('侧栏宽度未随拖拽变化：' + JSON.stringify({ before: before.width, after: after.width }));
  const savedWidth = await page.evaluate(() => localStorage.getItem('mdstudio:sidebar-width'));
  if (!savedWidth || Math.abs(Number(savedWidth) - after.width) > 2) throw new Error('侧栏宽度未持久化：' + savedWidth);

  // 3) 文件树横向平移（Shift + 拖拽行）。
  if (!(await hasRow('深层目录'))) { await clickRow('项目'); await clickRow('docs'); await clickRow('深层目录'); }
  const overflow = await page.evaluate(() => {
    const s = document.getElementById('treeScroll');
    return { scrollWidth: s.scrollWidth, clientWidth: s.clientWidth };
  });
  if (!(overflow.scrollWidth > overflow.clientWidth + 10)) throw new Error('长文件名未产生横向溢出：' + JSON.stringify(overflow));
  const longRow = await page.locator('.tree-row', { hasText: '特别特别特别' }).boundingBox();
  await page.keyboard.down('Shift');
  await page.mouse.move(longRow.x + 70, longRow.y + 14);
  await page.mouse.down();
  await page.mouse.move(longRow.x + 20, longRow.y + 14, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await page.waitForTimeout(180);
  const scrollLeft = await page.evaluate(() => document.getElementById('treeScroll').scrollLeft);
  if (!(scrollLeft > 10)) throw new Error('横向拖拽未改变 scrollLeft：' + scrollLeft);

  // 4) 目录节点拖放到另一个目录中（FSA 端用复制 + 删除模拟）。
  const moved = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.tree-row')];
    const from = rows.find((r) => r.textContent.includes('深层目录'));
    const to = rows.find((r) => r.textContent.includes('src'));
    if (!from || !to) return { error: '拖放节点未找到' };
    const dt = new DataTransfer();
    from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    to.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    return { ok: true };
  });
  if (moved.error) throw new Error(moved.error);
  await page.waitForTimeout(700);
  const inSrc = await page.evaluate(async () => {
    const row = [...document.querySelectorAll('.tree-row')].find((r) => r.textContent.trim().endsWith('src'));
    if (!row) return null;
    const items = await window.mdStudioWeb.host.listDir(row.dataset.path);
    return items.some((i) => i.name === '深层目录');
  });
  if (!inSrc) throw new Error('目录拖放移动失败，src 下未出现「深层目录」');

  await page.screenshot({ path: '/tmp/md-studio-tree-interaction.png' });
  console.log(JSON.stringify({
    ok: true,
    revealed,
    sidebar: { before: before.width, after: after.width, savedWidth },
    overflow,
    scrollLeft,
    directoryMoved: inSrc,
    errors
  }, null, 2));
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: err.message, errors }, null, 2));
  process.exitCode = 1;
} finally {
  await browser.close();
}
