/**
 * 通用 Worker 客户端：Electron 通过 onWorkerSource 注入源码，Web 直接 fetch 同源 worker.js。
 * 两端都使用 Blob Worker，避免 file:// 限制；回传 HTML 带 data-line。
 */
export function createWorkerClient({ source, onMessage, onError }) {
  if (!source) return null;
  try {
    const blob = new Blob([source], { type: 'text/javascript' });
    const worker = new Worker(URL.createObjectURL(blob));
    worker.onmessage = (e) => onMessage(e.data || {});
    worker.onerror = (e) => onError && onError(e);
    return worker;
  } catch (err) {
    onError && onError(err);
    return null;
  }
}

export async function loadWorkerSource(host) {
  if (!host) return null;
  if (typeof host.getWorkerSource === 'function') return await host.getWorkerSource();
  if (typeof host.onWorkerSource === 'function') {
    return await new Promise((resolve) => {
      let done = false;
      host.onWorkerSource((src) => { if (!done) { done = true; resolve(src); } });
      setTimeout(() => { if (!done) { done = true; resolve(null); } }, 3000);
    });
  }
  return null;
}
