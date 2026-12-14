import { chromium } from 'playwright-core';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:4173/';
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const errors = [];
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('pageerror', (e) => errors.push(e.message));
await page.addInitScript(() => {
  window.__rafCount = 0;
  const original = window.requestAnimationFrame;
  window.requestAnimationFrame = function (cb) { window.__rafCount++; return original.call(this, cb); };
});

const delta = async () => {
  const a = await page.evaluate(() => window.__rafCount);
  await page.waitForTimeout(1200);
  const b = await page.evaluate(() => window.__rafCount);
  return b - a;
};

try {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.click('#landStart');
  await page.waitForTimeout(300);
  const idle = await delta();

  await page.click('#btnPerf');
  await page.waitForTimeout(300);
  const active = await delta();
  if (!(active > idle + 40)) throw new Error('性能面板打开后未启动帧率采样：' + JSON.stringify({ idle, active }));

  await page.click('#btnClosePerf');
  await page.waitForTimeout(300);
  const afterClose = await delta();
  if (!(afterClose < active / 2)) throw new Error('关闭性能面板后 rAF 仍在常驻：' + JSON.stringify({ idle, active, afterClose }));

  console.log(JSON.stringify({ ok: true, idle, active, afterClose, errors }, null, 2));
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: err.message, errors }, null, 2));
  process.exitCode = 1;
} finally {
  await browser.close();
}
