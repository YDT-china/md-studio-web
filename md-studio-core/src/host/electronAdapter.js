import { normalizeHost } from './adapter.js';

/**
 * 把 Electron preload 暴露的 window.mdApi 映射为 HostAdapter。
 * 桌面版原有能力全部保留：原生对话框、文件树、设置、备份、PDF/DOCX、菜单事件。
 */
export function createElectronAdapter() {
  const api = window.mdApi;
  if (!api) return null;

  const host = {
    kind: 'electron',
    capabilities: {
      folder: true, nativeSave: true, pdf: true, docx: true,
      watch: true, searchWorkspace: true, offline: true
    },

    openFile() {
      return new Promise((resolve) => {
        let done = false;
        const finish = (value) => { if (!done) { done = true; resolve(value); } };
        api.onFileOpened((path, content) => finish({ path, content }));
        Promise.resolve(api.open()).then((path) => { if (!path) setTimeout(() => finish(null), 300); }).catch(() => finish(null));
        setTimeout(() => finish(null), 8000);
      });
    },
    save: (content, path) => api.save(content, path),
    exportHtml: (html, name) => api.exportHtml(html, name),
    exportPdf: (html, name) => api.exportPdf(html, name),
    exportDocx: (html, name) => api.exportDocx(html, name),
    getSettings: () => api.getSettings(),
    setSettings: (patch) => api.setSettings(patch),
    searchWorkspace: (q, limit) => api.searchWorkspace(q, limit),
    writeBackup: (key, content) => api.writeBackup(key, content),
    readBackup: (key) => api.readBackup(key),
    clearBackup: (key) => api.clearBackup(key),
    setTheme: (t) => api.setTheme(t),
    onTheme: (cb) => api.onTheme(cb),
    onFileOpened: (cb) => api.onFileOpened(cb),
    onMenuAction: (cb) => api.onMenuAction(cb),
    onWorkerSource: (cb) => api.onWorkerSource(cb),

    getWorkerSource() {
      return new Promise((resolve) => {
        let done = false;
        api.onWorkerSource((src) => { if (!done) { done = true; resolve(src); } });
        setTimeout(() => { if (!done) { done = true; resolve(null); } }, 3000);
      });
    },

    describePath: (p) => Promise.resolve(String(p).split(/[\\/]/).pop() || p),
    roots: () => api.roots(),
    addRoot: () => api.addRoot(),
    removeRoot: (p) => api.removeRoot(p),
    listDir: (dir) => api.listDir(dir),
    readFile: (p) => api.readFile(p),
    treeAction: (op, p, extra) => api.treeAction(op, p, extra),
    watchTree: () => api.watchTree(),
    onTreeChanged: (cb) => api.onTreeChanged(cb)
  };

  return normalizeHost(host);
}

export function installElectronAdapter() {
  const host = createElectronAdapter();
  if (host) window.mdHost = host;
  return host;
}
