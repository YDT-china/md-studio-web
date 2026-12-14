import { chromium } from 'playwright-core';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:4173/';
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const errors = [];
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', (e) => errors.push(e.message));
page.on('dialog', (d) => { errors.push('native dialog: ' + d.message()); d.dismiss(); });

const width = () => page.evaluate(() => document.getElementById('mdWrap').getBoundingClientRect().width);

try {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.click('#landDemo');
  await page.waitForTimeout(400);
  const initial = await width();
  if (Math.abs(initial - 760) > 3) {
    const diag = await page.evaluate(() => {
      const p = document.getElementById('previewPane');
      const w = document.getElementById('mdWrap');
      return {
        previewClientWidth: p.clientWidth,
        cssVar: p.style.getPropertyValue('--md-width'),
        saved: localStorage.getItem('mdstudio:md-width'),
        appClass: document.getElementById('app').className
      };
    });
    throw new Error('正文默认宽度不是 760px：' + initial + ' ' + JSON.stringify(diag));
  }

  const box = await page.locator('#mdWidthResizer').boundingBox();
  if (!box) throw new Error('正文宽度手柄不存在');
  await page.mouse.move(box.x + box.width / 2, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 100, box.y + 20, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(220);
  const widened = await width();
  const stored = await page.evaluate(() => localStorage.getItem('mdstudio:md-width'));
  if (!(widened > initial + 40)) throw new Error('拖拽后正文未变宽：' + JSON.stringify({ initial, widened }));
  if (!stored || Math.abs(parseInt(stored, 10) - widened) > 2) throw new Error('宽度未持久化：' + stored);

  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(450);
  const restored = await width();
  if (Math.abs(restored - widened) > 3) throw new Error('刷新后宽度未恢复：' + JSON.stringify({ widened, restored }));

  await page.dblclick('#mdWidthResizer');
  await page.waitForTimeout(220);
  const reset = await width();
  if (Math.abs(reset - 760) > 3) throw new Error('双击未恢复默认宽度：' + reset);

  await page.screenshot({ path: '/tmp/md-studio-render-width.png' });
  console.log(JSON.stringify({ ok: true, initial, widened, stored, restored, reset, errors }, null, 2));
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: err.message, errors }, null, 2));
  process.exitCode = 1;
} finally {
  await browser.close();
}
