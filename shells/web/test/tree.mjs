import { chromium } from 'playwright-core';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:4173/';
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const errors = [];
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', (e) => errors.push(e.message));
page.on('dialog', (d) => { errors.push('native dialog: ' + d.message()); d.dismiss(); });

await page.addInitScript(() => {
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
    'README.md': file('README.md'),
    docs: dir('docs', {
      'guide.md': file('guide.md'),
      api: dir('api', { 'reference.md': file('reference.md') }),
      templates: dir('templates', {
        '资产交付物规范v0.1.md': file('资产交付物规范v0.1.md', '# 资产交付物规范 v0.1\n\n使用用户：`admin`\n')
      })
    }),
    src: dir('src', { 'index.md': file('index.md') })
  });
});

try {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.click('#landFolder');
  // 工作区虚拟节点会先出现，需要等真正的目录行加载完成。
  await page.waitForFunction(
    () => [...document.querySelectorAll('.tree-row')].some((r) => r.textContent.includes('项目')),
    null,
    { timeout: 10000 }
  );
  const clickRow = async (name) => {
    await page.evaluate((n) => {
      const row = [...document.querySelectorAll('.tree-row')].find((r) => r.textContent.includes(n));
      if (!row) throw new Error('tree row not found: ' + n);
      row.click();
    }, name);
    await page.waitForTimeout(250);
  };

  await clickRow('项目');
  await clickRow('docs');
  await clickRow('api');
  const guide = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.tree-row')];
    const deep = rows.find((r) => r.textContent.includes('reference.md'));
    return {
      rows: rows.length,
      hasDeepNode: !!deep,
      guides: deep ? deep.querySelectorAll('.tree-guide').length : 0,
      icons: document.querySelectorAll('.tree-icon svg').length,
      guideLines: getComputedStyle(document.querySelector('.tree-guide')).borderLeftWidth
    };
  });
  if (!guide.hasDeepNode) throw new Error('多级目录未展开');
  if (guide.guides < 2) throw new Error('层级指示线缺失');
  if (guide.icons < 5) throw new Error('树图标缺失');

  // 中文文件名 + 多级目录下的 md 必须能点开并加载内容。
  await clickRow('templates');
  await clickRow('资产交付物规范v0.1.md');
  await page.waitForTimeout(400);
  const opened = await page.evaluate(() => ({
    editor: document.querySelector('.cm-content').textContent,
    title: document.querySelector('.tab.active .name')?.textContent || ''
  }));
  if (!opened.editor.includes('资产交付物规范')) throw new Error('中文 md 文档内容未加载：' + JSON.stringify(opened));
  if (!opened.title.includes('资产交付物规范v0.1.md')) throw new Error('打开的文件名不对：' + opened.title);

  const openContext = async (name) => {
    await page.evaluate((n) => {
      const row = [...document.querySelectorAll('.tree-row')].find((r) => r.textContent.includes(n));
      if (!row) throw new Error('context row not found: ' + n);
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 220, clientY: 220 }));
    }, name);
  };
  const hasRow = (name) => page.evaluate((n) => [...document.querySelectorAll('.tree-row')].some((r) => r.textContent.includes(n)), name);

  await openContext('项目');
  await page.waitForTimeout(250);
  await page.screenshot({ path: '/tmp/md-studio-context-menu.png' });
  if (await page.locator('#ctxmenu button[data-act="reveal"]').count()) throw new Error('Web 端不应显示 Finder 菜单项');
  await page.click('#ctxmenu button[data-act="newdir"]');
  await page.waitForSelector('#inputDialog[open]');
  await page.waitForTimeout(250);
  await page.screenshot({ path: '/tmp/md-studio-input-dialog.png' });
  await page.fill('#inputValue', '新目录');
  await page.click('#btnInputConfirm');
  await page.waitForTimeout(400);
  if (!(await hasRow('新目录'))) throw new Error('右键新建文件夹失败');
  const duplicate = await page.evaluate(async () => {
    const root = document.querySelector('.tree-row.is-root');
    return window.mdStudioWeb.host.treeAction('create', root.dataset.path, { type: 'dir', name: '新目录' });
  });
  if (duplicate.ok) throw new Error('同名目录未被阻止');

  await openContext('新目录');
  await page.click('#ctxmenu button[data-act="rename"]');
  await page.waitForSelector('#inputDialog[open]');
  await page.fill('#inputValue', '改名目录');
  await page.click('#btnInputConfirm');
  await page.waitForTimeout(400);
  if (!(await hasRow('改名目录'))) throw new Error('右键重命名失败');

  await openContext('改名目录');
  await page.click('#ctxmenu button[data-act="delete"]');
  await page.waitForSelector('#confirmDialog[open]');
  await page.click('#btnConfirmCancel');
  await page.waitForTimeout(250);
  if (!(await hasRow('改名目录'))) throw new Error('取消删除后目录不应消失');

  await openContext('改名目录');
  await page.click('#ctxmenu button[data-act="delete"]');
  await page.waitForSelector('#confirmDialog[open]');
  await page.click('#btnConfirmOk');
  await page.waitForTimeout(400);
  if (await hasRow('改名目录')) throw new Error('确认删除失败');

  await page.screenshot({ path: '/tmp/md-tree-new.png' });
  console.log(JSON.stringify({ ok: true, tree: guide, opened, errors }, null, 2));
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: err.message, errors }, null, 2));
  process.exitCode = 1;
} finally {
  await browser.close();
}
