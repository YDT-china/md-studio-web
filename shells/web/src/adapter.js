import { normalizeHost, detectWebCapabilities } from '../../../md-studio-core/src/host/adapter.js';

const DB_NAME = 'md-studio-web';
const DB_VERSION = 1;
const STORES = ['handles', 'backups', 'settings', 'tree'];
const WORKSPACE_STATE_VERSION = 1;

let dbPromise = null;
function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('IndexedDB 不可用'));
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      STORES.forEach((s) => { if (!db.objectStoreNames.contains(s)) db.createObjectStore(s); });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}
async function idbGet(store, key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readonly').objectStore(store).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbSet(store, key, value) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readwrite').objectStore(store).put(value, key);
    req.onsuccess = () => resolve(true);
    req.onerror = () => reject(req.error);
  });
}
async function idbDel(store, key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readwrite').objectStore(store).delete(key);
    req.onsuccess = () => resolve(true);
    req.onerror = () => reject(req.error);
  });
}

/* 工作区：一个命名工作区可以关联任意多个目录。
   roots 仍保留当前工作区的目录列表，兼容旧版内核与已有本地数据。 */
function newWorkspaceId() {
  return 'w' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}
function activeWorkspace(state) {
  return state.workspaces.find((w) => w.id === state.activeId) || state.workspaces[0];
}
async function writeWorkspaceState(state) {
  state.version = WORKSPACE_STATE_VERSION;
  await idbSet('tree', 'workspaceState', state);
  const active = activeWorkspace(state);
  await idbSet('tree', 'roots', active ? active.roots : []);
}
async function readWorkspaceState() {
  let state = await idbGet('tree', 'workspaceState');
  // 旧版工作区记录没有版本号，但结构有效：补齐字段后写回，避免丢失已命名工作区。
  if (state && state.version !== WORKSPACE_STATE_VERSION && Array.isArray(state.workspaces) && state.workspaces.length) {
    state.version = WORKSPACE_STATE_VERSION;
    state.workspaces.forEach((w) => {
      if (!w.id) w.id = newWorkspaceId();
      if (typeof w.name !== 'string' || !w.name) w.name = '未命名工作区';
      if (!Array.isArray(w.roots)) w.roots = [];
    });
    if (!state.workspaces.some((w) => w.id === state.activeId)) state.activeId = state.workspaces[0].id;
    await writeWorkspaceState(state);
    return state;
  }
  if (!state || state.version !== WORKSPACE_STATE_VERSION || !Array.isArray(state.workspaces) || !state.workspaces.length) {
    const legacy = await idbGet('tree', 'roots');
    state = {
      version: WORKSPACE_STATE_VERSION,
      activeId: 'default',
      workspaces: [{ id: 'default', name: '我的工作区', roots: Array.isArray(legacy) ? legacy : [] }]
    };
    await writeWorkspaceState(state);
    return state;
  }
  state.workspaces.forEach((w) => { if (!Array.isArray(w.roots)) w.roots = []; });
  if (!state.workspaces.some((w) => w.id === state.activeId)) state.activeId = state.workspaces[0].id;
  return state;
}

let handleSeq = 0;
const handleIds = new Map();
function newHandleId(handle) {
  const id = 'h' + Date.now().toString(36) + (handleSeq++).toString(36);
  handleIds.set(id, handle);
  idbSet('handles', id, handle).catch(() => {});
  return id;
}
async function getHandle(id) {
  if (handleIds.has(id)) return handleIds.get(id);
  const handle = await idbGet('handles', id);
  if (!handle) throw new Error('目录授权已失效，请重新打开');
  handleIds.set(id, handle);
  return handle;
}
// 权限状态在一次会话内稳定，缓存查询结果避免每次展开目录都跨进程问一遍。
const grantedRead = new WeakSet();
const grantedWrite = new WeakSet();
async function ensurePermission(handle, mode = 'readwrite') {
  if (!handle.queryPermission) return true;
  const cache = mode === 'read' ? grantedRead : grantedWrite;
  if (cache.has(handle)) return true;
  if (await handle.queryPermission({ mode }) === 'granted') { cache.add(handle); return true; }
  if (handle.requestPermission) {
    const ok = await handle.requestPermission({ mode }) === 'granted';
    if (ok) cache.add(handle);
    return ok;
  }
  return false;
}
// 目录内容短时缓存，展开/收起和搜索不会反复遍历同一个目录。
const listCache = new Map();
function invalidateList(prefix) {
  if (!prefix) { listCache.clear(); return; }
  for (const key of listCache.keys()) if (key === prefix || key.startsWith(prefix + '/')) listCache.delete(key);
}
/** FSA 没有原生 rename，目录改名用「新建 + 递归复制 + 删除旧目录」模拟。 */
async function copyDirContents(src, dst) {
  for await (const [name, handle] of src.entries()) {
    if (handle.kind === 'directory') {
      const child = await dst.getDirectoryHandle(name, { create: true });
      await copyDirContents(handle, child);
    } else {
      const file = await handle.getFile();
      const out = await dst.getFileHandle(name, { create: true });
      const writable = await out.createWritable();
      await writable.write(file);
      await writable.close();
    }
  }
}
async function handleExists(dir, name, kind) {
  try {
    const h = kind === 'directory' ? await dir.getDirectoryHandle(name) : await dir.getFileHandle(name);
    return !!h;
  } catch (e) { return false; }
}

const PATH_RE = /^fsa:\/\/(file|dir):([^/]+)(\/.*)?$/;
function makePath(kind, id, rel = '') {
  return 'fsa://' + kind + ':' + id + (rel ? '/' + rel.replace(/^\/+/, '') : '');
}
function parsePath(path) {
  const m = String(path || '').match(PATH_RE);
  if (!m) return null;
  const rel = (m[3] || '').replace(/^\//, '');
  return { kind: m[1], id: m[2], rel, parts: rel ? rel.split('/') : [] };
}
async function dirHandleForPath(path) {
  const p = parsePath(path);
  if (!p || p.kind !== 'dir') throw new Error('路径不是目录');
  let dir = await getHandle(p.id);
  if (!(await ensurePermission(dir, 'read'))) throw new Error('需要重新授权文件夹');
  for (const seg of p.parts) dir = await dir.getDirectoryHandle(seg);
  return dir;
}
async function fileHandleForPath(path) {
  const p = parsePath(path);
  if (!p) throw new Error('不支持的路径');
  // fsa://file:<id>/<name> 是 showOpenFilePicker 直接选的文件：id 就是文件 handle。
  // fsa://file:<dirId>/<相对路径> 是目录树里的文件：id 是目录 handle，需要逐层走进去。
  if (p.kind === 'file' && !p.rel) {
    const handle = await getHandle(p.id);
    if (!(await ensurePermission(handle))) throw new Error('需要重新授权文件');
    return handle;
  }
  const parent = await dirHandleForPath(makePath('dir', p.id, p.parts.slice(0, -1).join('/')));
  const handle = await parent.getFileHandle(p.parts[p.parts.length - 1]);
  if (!(await ensurePermission(handle))) throw new Error('需要重新授权文件');
  return handle;
}

function download(content, name, mime = 'text/markdown;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name || '未命名.md';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** Web 宿主：File System Access + IndexedDB + Blob 下载，能力缺失时显式降级。 */
export function createWebAdapter() {
  const canFs = typeof window.showOpenFilePicker === 'function';
  const canDir = typeof window.showDirectoryPicker === 'function';
  const host = {
    kind: 'web',
    capabilities: detectWebCapabilities(),

    async openFile() {
      if (canFs) {
        try {
          const [handle] = await window.showOpenFilePicker({
            multiple: false,
            types: [{ description: 'Markdown 文档', accept: { 'text/markdown': ['.md', '.markdown'], 'text/plain': ['.txt'] } }]
          });
          if (!(await ensurePermission(handle, 'read'))) throw new Error('文件授权被拒绝');
          const file = await handle.getFile();
          const id = newHandleId(handle);
          return { path: makePath('file', id, file.name), content: await file.text() };
        } catch (err) {
          if (err && err.name === 'AbortError') return null;
          throw err;
        }
      }
      return await new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.md,.markdown,.txt';
        input.onchange = async () => {
          const f = input.files && input.files[0];
          resolve(f ? { path: f.name, content: await f.text() } : null);
        };
        input.oncancel = () => resolve(null);
        input.click();
      });
    },

    async save(content, path) {
      try {
        if (path && path.startsWith('fsa://')) {
          const handle = await fileHandleForPath(path);
          if (!(await ensurePermission(handle))) throw new Error('需要重新授权文件');
          const writable = await handle.createWritable();
          await writable.write(content);
          await writable.close();
          return path;
        }
        if (canFs) {
          const handle = await window.showSaveFilePicker({
            suggestedName: (path || '未命名.md').split(/[\\/]/).pop(),
            types: [{ description: 'Markdown 文档', accept: { 'text/markdown': ['.md'] } }]
          });
          const writable = await handle.createWritable();
          await writable.write(content);
          await writable.close();
          const id = newHandleId(handle);
          return makePath('file', id, handle.name);
        }
        const name = (path || '未命名.md').split(/[\\/]/).pop();
        download(content, name);
        return 'download:' + name;
      } catch (err) {
        if (err && err.name === 'AbortError') return null;
        throw err;
      }
    },

    exportHtml(html, name) { download(html, name, 'text/html;charset=utf-8'); return Promise.resolve(true); },

    async getSettings() {
      const defaults = { theme: 'light', fontSize: 15, lineHeight: 1.8, debounce: 120, autosave: true };
      try { return { ...defaults, ...(JSON.parse(localStorage.getItem('mdstudio:settings') || '{}') || {}) }; } catch (e) { return defaults; }
    },
    async setSettings(patch) {
      const next = { theme: 'light', fontSize: 15, lineHeight: 1.8, debounce: 120, autosave: true, ...(await this.getSettings()), ...patch };
      localStorage.setItem('mdstudio:settings', JSON.stringify(next));
      return next;
    },

    async searchWorkspace(query, limit = 100) {
      const results = [];
      const q = String(query || '').toLowerCase();
      if (!q) return results;
      const roots = await this.roots();
      if (roots.length) {
        for (const root of roots) {
          const stack = [root];
          while (stack.length && results.length < limit && stack.length < 5000) {
            const dir = stack.pop();
            let kids = [];
            try { kids = await this.listDir(dir); } catch (e) { continue; }
            for (const n of kids) {
              if (n.type === 'dir') stack.push(n.path);
              else if (/\.(md|markdown|txt)$/i.test(n.name) && results.length < limit) {
                try {
                  const text = await this.readFile(n.path);
                  text.split('\n').forEach((line, i) => {
                    if (results.length < limit && line.toLowerCase().includes(q)) results.push({ path: n.path, line: i, text: line.trim() });
                  });
                } catch (e) { /* skip unreadable */ }
              }
            }
          }
        }
      }
      if (!results.length && typeof window.mdStudioWeb?.getCurrentContent === 'function') {
        const text = window.mdStudioWeb.getCurrentContent();
        text.split('\n').forEach((line, i) => {
          if (results.length < limit && line.toLowerCase().includes(q)) results.push({ path: '当前文档', line: i, text: line.trim() });
        });
      }
      return results;
    },

    writeBackup(key, content) {
      // 只有会话草稿参与首屏恢复；其他备份键不覆盖草稿。
      if (key === 'session') { try { localStorage.setItem('mdstudio:doc', content); } catch (e) { /* quota */ } }
      return idbSet('backups', key, content);
    },
    readBackup: (key) => idbGet('backups', key),
    clearBackup: (key) => idbDel('backups', key),

    setTheme(t) { localStorage.setItem('mdstudio:theme', t); },
    onTheme(cb) { try { cb(localStorage.getItem('mdstudio:theme') || 'light'); } catch (e) { cb('light'); } },

    getWorkerSource() {
      return fetch(new URL('worker.js', document.baseURI)).then((r) => r.ok ? r.text() : null).catch(() => null);
    },

    onFileOpened() {},
    onMenuAction() {},
    onTreeChanged() {},

    async describePath(path) {
      const p = parsePath(path);
      if (!p) return String(path).split(/[\\/]/).pop() || path;
      try { const h = await getHandle(p.id); return h.name || path; } catch (e) { return path; }
    },
    async roots() {
      const state = await readWorkspaceState();
      const active = activeWorkspace(state);
      return active ? [...active.roots] : [];
    },
    async addRoot() {
      if (!canDir) { throw new Error('当前浏览器不支持文件夹访问，已降级为单文件模式'); }
      try {
        const handle = await window.showDirectoryPicker();
        if (!(await ensurePermission(handle, 'read'))) return await this.roots();
        const id = newHandleId(handle);
        const path = makePath('dir', id);
        const state = await readWorkspaceState();
        const active = activeWorkspace(state);
        if (!active.roots.includes(path)) active.roots.push(path);
        await writeWorkspaceState(state);
        return [...active.roots];
      } catch (err) {
        if (err && err.name === 'AbortError') return await this.roots();
        throw err;
      }
    },
    async removeRoot(p) {
      const state = await readWorkspaceState();
      const active = activeWorkspace(state);
      active.roots = active.roots.filter((r) => r !== p);
      await writeWorkspaceState(state);
      // 同一个目录可能被多个工作区关联，只有完全没人用才回收 handle。
      const stillUsed = state.workspaces.some((w) => w.roots.includes(p));
      const parsed = parsePath(p);
      if (!stillUsed && parsed) { handleIds.delete(parsed.id); await idbDel('handles', parsed.id); }
      return [...active.roots];
    },
    async listWorkspaces() {
      const state = await readWorkspaceState();
      return state.workspaces.map((w) => ({ ...w, roots: [...w.roots] }));
    },
    async getActiveWorkspace() {
      const state = await readWorkspaceState();
      const active = activeWorkspace(state);
      return { ...active, roots: [...active.roots] };
    },
    async setActiveWorkspace(id) {
      const state = await readWorkspaceState();
      if (!state.workspaces.some((w) => w.id === id)) throw new Error('工作区不存在');
      state.activeId = id;
      await writeWorkspaceState(state);
      invalidateList();
      const active = activeWorkspace(state);
      return { ...active, roots: [...active.roots] };
    },
    async createWorkspace(name) {
      const state = await readWorkspaceState();
      const ws = { id: newWorkspaceId(), name: String(name || '').trim() || '新工作区', roots: [] };
      state.workspaces.push(ws);
      state.activeId = ws.id;
      await writeWorkspaceState(state);
      return { ...ws, roots: [] };
    },
    async renameWorkspace(id, name) {
      const state = await readWorkspaceState();
      const ws = state.workspaces.find((w) => w.id === id);
      if (!ws) throw new Error('工作区不存在');
      ws.name = String(name || '').trim() || '未命名工作区';
      await writeWorkspaceState(state);
      return { ...ws, roots: [...ws.roots] };
    },
    async removeWorkspace(id) {
      const state = await readWorkspaceState();
      if (state.workspaces.length <= 1) throw new Error('至少保留一个工作区');
      state.workspaces = state.workspaces.filter((w) => w.id !== id);
      if (state.activeId === id) state.activeId = state.workspaces[0].id;
      await writeWorkspaceState(state);
      invalidateList();
      return { ...activeWorkspace(state), roots: [...activeWorkspace(state).roots] };
    },
    /** 导出可迁移的工作区备份：会话快照 + 全部命名工作区配置。 */
    async exportWorkspace() {
      const [session, state] = await Promise.all([
        idbGet('backups', 'session:v2'),
        readWorkspaceState()
      ]);
      return {
        kind: 'mdstudio:workspace-backup',
        version: 1,
        savedAt: Date.now(),
        session: session || null,
        workspaces: state.workspaces,
        activeId: state.activeId
      };
    },
    async importWorkspace(data) {
      if (!data || data.kind !== 'mdstudio:workspace-backup' || data.version !== 1) throw new Error('备份文件格式不支持');
      if (!Array.isArray(data.workspaces) || !data.workspaces.length) throw new Error('备份中缺少工作区');
      if (data.session) await idbSet('backups', 'session:v2', data.session);
      await writeWorkspaceState({
        version: WORKSPACE_STATE_VERSION,
        activeId: data.activeId || data.workspaces[0].id,
        workspaces: data.workspaces
      });
      invalidateList();
      return { ok: true };
    },
    async listDir(path) {
      const cached = listCache.get(path);
      if (cached && Date.now() - cached.at < 15000) return cached.items;
      const dir = await dirHandleForPath(path);
      const out = [];
      const p = parsePath(path);
      for await (const [name, handle] of dir.entries()) {
        if (name.startsWith('.')) continue;
        out.push({ path: makePath(handle.kind === 'directory' ? 'dir' : 'file', p.id, p.rel ? p.rel + '/' + name : name), name, type: handle.kind === 'directory' ? 'dir' : 'file' });
        if (out.length >= 2000) break;
      }
      out.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, 'zh') : a.type === 'dir' ? -1 : 1));
      listCache.set(path, { at: Date.now(), items: out });
      return out;
    },
    async readFile(path) {
      const handle = await fileHandleForPath(path);
      return await (await handle.getFile()).text();
    },
    async treeAction(op, path, extra = {}) {
      const result = await this._treeAction(op, path, extra);
      if (result && result.ok) invalidateList();
      return result;
    },
    async _treeAction(op, path, extra = {}) {
      try {
        const p = parsePath(path);
        if (!p) return { ok: false, error: '不支持此操作' };
        const parentPath = makePath('dir', p.id, p.parts.slice(0, -1).join('/'));
        const parent = await dirHandleForPath(parentPath);
        const name = p.parts[p.parts.length - 1];
        if (op === 'create') {
          let dirPath = path;
          try { await dirHandleForPath(path); } catch (e) { dirPath = parentPath; }
          const dir = await dirHandleForPath(dirPath);
          const dp = parsePath(dirPath);
          const name = extra.name || (extra.type === 'dir' ? '新建文件夹' : '未命名.md');
          if (extra.type === 'dir') {
            if (await handleExists(dir, name, 'directory')) return { ok: false, error: '同名文件夹已存在' };
            await dir.getDirectoryHandle(name, { create: true });
            return { ok: true };
          }
          if (await handleExists(dir, name, 'file')) return { ok: false, error: '同名文件已存在' };
          const f = await dir.getFileHandle(name, { create: true });
          const w = await f.createWritable(); await w.write('# 新文档\n'); await w.close();
          return { ok: true, path: makePath('file', dp.id, dp.rel ? dp.rel + '/' + f.name : f.name) };
        }
        if (op === 'rename') {
          let isDir = false;
          try { await dirHandleForPath(path); isDir = true; } catch (e) { /* 是文件 */ }
          const nextName = extra.name;
          if (!nextName) return { ok: false, error: '名称不能为空' };
          if (nextName === name) return { ok: true };
          if (await handleExists(parent, nextName, isDir ? 'directory' : 'file')) return { ok: false, error: '同名项目已存在' };
          if (isDir) {
            const src = await dirHandleForPath(path);
            const dst = await parent.getDirectoryHandle(nextName, { create: true });
            await copyDirContents(src, dst);
            await parent.removeEntry(name, { recursive: true });
            return { ok: true };
          }
          const target = await fileHandleForPath(path);
          const content = await (await target.getFile()).text();
          const next = await parent.getFileHandle(nextName, { create: true });
          const w = await next.createWritable(); await w.write(content); await w.close();
          await parent.removeEntry(name);
          return { ok: true };
        }
        if (op === 'delete') { await parent.removeEntry(name, { recursive: true }); return { ok: true }; }
        if (op === 'reveal') return { ok: true, canceled: true };
        if (op === 'move') {
          if (!extra.toDir) return { ok: false, error: '缺少目标目录' };
          const toPath = extra.toDir;
          if (toPath === path) return { ok: true };
          // 目录不能拖进自己的子树，否则递归复制会无限展开。
          if (p.kind === 'dir' && toPath.startsWith(path + '/')) return { ok: false, error: '不能把目录移动到自己的子目录中' };
          if (toPath === parentPath) return { ok: true }; // 原地移动
          const target = await dirHandleForPath(toPath);
          const tp = parsePath(toPath);
          let isDir = false;
          try { await dirHandleForPath(path); isDir = true; } catch (e) { /* 是文件 */ }
          // 根目录是工作区入口，不参与拖放。
          if (isDir && p.kind === 'dir' && !p.rel) return { ok: false, error: '不能移动工作区根目录' };
          if (await handleExists(target, name, isDir ? 'directory' : 'file')) return { ok: false, error: '目标位置已存在同名项目' };
          if (isDir) {
            // FSA 没有 moveEntry：新建目录 + 递归复制 + 删除旧目录。
            const src = await dirHandleForPath(path);
            const dst = await target.getDirectoryHandle(name, { create: true });
            await copyDirContents(src, dst);
            await parent.removeEntry(name, { recursive: true });
            return { ok: true, path: makePath('dir', tp.id, tp.rel ? tp.rel + '/' + name : name) };
          }
          const file = await fileHandleForPath(path);
          const content = await (await file.getFile()).text();
          const next = await target.getFileHandle(name, { create: true });
          const w = await next.createWritable(); await w.write(content); await w.close();
          await parent.removeEntry(name);
          return { ok: true, path: makePath('file', tp.id, tp.rel ? tp.rel + '/' + name : name) };
        }
        return { ok: false, error: '未知操作：' + op };
      } catch (err) { return { ok: false, error: err.message || String(err) }; }
    },
    watchTree(_roots, onChange) {
      if (!onChange || this._watchTimer) return;
      this._watchTimer = setInterval(() => onChange(), 60000);
    }
  };
  return normalizeHost(host);
}

export function installWebAdapter() {
  const host = createWebAdapter();
  window.mdHost = host;
  return host;
}
