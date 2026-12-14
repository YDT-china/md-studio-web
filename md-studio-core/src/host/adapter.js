/**
 * HostAdapter —— 共享内核与宿主之间的唯一边界。
 *
 * @typedef {Object} HostAdapter
 * @property {'electron'|'web'|'vscode'} kind
 * @property {Object} capabilities
 * @property {() => Promise<{path:string,content:string}|null>} [openFile]
 * @property {() => Promise<string[]>} [openFolder]
 * @property {(dir:string) => Promise<Array>} [listDir]
 * @property {(path:string) => Promise<string>} [readFile]
 * @property {(content:string, path?:string) => Promise<string|null>} [save]
 * @property {(roots:string[], cb:Function) => void} [watchTree]
 * @property {(op:string, path:string, extra?:Object) => Promise<any>} [treeAction]
 * @property {(q:string, limit?:number) => Promise<Array>} [searchWorkspace]
 * @property {() => Promise<Object>} getSettings
 * @property {(patch:Object) => Promise<Object>} setSettings
 * @property {(key:string, content:string) => Promise<boolean>} writeBackup
 * @property {(key:string) => Promise<string|null>} readBackup
 * @property {(key:string) => Promise<void>} [clearBackup]
 * @property {(html:string, name:string) => Promise<void>} exportHtml
 * @property {(html:string, name:string) => Promise<void>} [exportPdf]
 * @property {(html:string, name:string) => Promise<void>} [exportDocx]
 * @property {(cb:(t:string)=>void) => void} [onTheme]
 * @property {(t:string) => void} [setTheme]
 * @property {(cb:(src:string)=>void) => void} [onWorkerSource]
 * @property {() => Promise<string>} [getWorkerSource]
 * @property {(cb:Function) => void} [onFileOpened]
 * @property {(cb:Function) => void} [onMenuAction]
 * @property {(cb:Function) => void} [onTreeChanged]
 * @property {() => Promise<string[]>} [roots]
 * @property {() => Promise<string[]>} [addRoot]
 * @property {(p:string) => Promise<string[]>} [removeRoot]
 * @property {() => Promise<Array<{id:string,name:string,roots:string[]}>>} [listWorkspaces]
 * @property {() => Promise<{id:string,name:string,roots:string[]}>} [getActiveWorkspace]
 * @property {(id:string) => Promise<{id:string,name:string,roots:string[]}>} [setActiveWorkspace]
 * @property {(name:string) => Promise<{id:string,name:string,roots:string[]}>} [createWorkspace]
 * @property {(id:string,name:string) => Promise<{id:string,name:string,roots:string[]}>} [renameWorkspace]
 * @property {(id:string) => Promise<{id:string,name:string,roots:string[]}>} [removeWorkspace]
 * @property {(path:string, content:string) => Promise<void>} [opened]
 */

export const DEFAULT_CAPABILITIES = {
  folder: false,
  nativeSave: false,
  pdf: false,
  docx: false,
  watch: false,
  searchWorkspace: false,
  offline: false
};

/** 给适配器补默认能力字段，内核据此做显式降级。 */
export function normalizeHost(host, defaults = {}) {
  if (!host) return null;
  host.capabilities = { ...DEFAULT_CAPABILITIES, ...(host.capabilities || {}), ...defaults };
  return host;
}

/** 浏览器能力探测，Web 适配器用得到。 */
export function detectWebCapabilities() {
  const fsa = typeof window !== 'undefined' && 'showOpenFilePicker' in window;
  const dir = typeof window !== 'undefined' && 'showDirectoryPicker' in window;
  return {
    folder: fsa && dir,
    nativeSave: fsa,
    pdf: false,
    docx: false,
    watch: false,
    searchWorkspace: fsa && dir,
    offline: 'serviceWorker' in (typeof navigator !== 'undefined' ? navigator : {})
  };
}
