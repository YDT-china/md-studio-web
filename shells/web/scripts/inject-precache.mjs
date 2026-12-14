import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

const dist = new URL('../dist/', import.meta.url).pathname;

async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await walk(full));
    else out.push(full);
  }
  return out;
}

const files = (await walk(dist))
  .filter((f) => !f.endsWith('/sw.js') && !f.endsWith('.map'))
  .map((f) => '/' + relative(dist, f).split(sep).join('/'));

const swPath = join(dist, 'sw.js');
const sw = await readFile(swPath, 'utf8');
const next = sw.replace(/const CORE = \[[\s\S]*?\];/, 'const CORE = ' + JSON.stringify(files, null, 2) + ';');
if (next === sw) throw new Error('未找到 sw.js 中的 CORE 占位数组');
await writeFile(swPath, next);
console.log(`precache: ${files.length} files`);
