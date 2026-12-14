import { chromium } from 'playwright-core';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:4173/';
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const errors = [];
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', (e) => errors.push(e.message));

try {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  const t0 = Date.now();
  await page.click('.feature-card[data-action="large"]');
  await page.waitForFunction(() => document.getElementById('docName').textContent.includes('十万行'));
  await page.waitForSelector('.chunk.ready', { timeout: 15000 });
  const openMs = Date.now() - t0;
  await page.click('[data-mode="split"]');

  const t1 = Date.now();
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('\n\n性能回归测试：输入应当流畅响应。');
  await page.waitForTimeout(1200);
  const typeMs = Date.now() - t1 - 1200;

  const scrollMs = await page.evaluate(async () => {
    const pane = document.getElementById('previewPane');
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) {
      pane.scrollTop += 1200;
      await new Promise((r) => requestAnimationFrame(r));
    }
    return Math.round(performance.now() - t0);
  });
  const chunksReady = await page.locator('.chunk.ready').count();
  const domNodes = await page.evaluate(() => document.querySelectorAll('*').length);

  console.log(JSON.stringify({ openMs, typeMs, scrollMs, chunksReady, domNodes }));
  if (openMs > 15000) throw new Error('十万行打开过慢：' + openMs + 'ms');
  if (typeMs > 4000) throw new Error('输入响应过慢：' + typeMs + 'ms');
  if (scrollMs > 3000) throw new Error('滚动过慢：' + scrollMs + 'ms');
  if (domNodes > 20000) throw new Error('DOM 节点失控：' + domNodes);

  console.log(JSON.stringify({ ok: true, openMs, typeMs, scrollMs, chunksReady, domNodes, errors }, null, 2));
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: err.message, errors }, null, 2));
  process.exitCode = 1;
} finally {
  await browser.close();
}
