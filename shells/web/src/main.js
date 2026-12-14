import { installWebAdapter } from './adapter.js';
import { boot, openDocument, getCurrentContent, registerWorkspaceManager, reloadTree, scheduleSessionSave, askConfirm } from '../../../md-studio-core/src/renderer-core.js';
import { escapeHtml } from '../../../md-studio-core/src/render/enrich.js';
import { SAMPLE_DOC, makeLargeDoc } from './samples.js';

const $ = (id) => document.getElementById(id);
const host = installWebAdapter();

// 浏览器端能力降级：PDF/DOCX 与文件夹访问在不支持时显式隐藏。
if (!host.capabilities.pdf) {
  const pdfLabel = $('btnPdf').querySelector('.label');
  if (pdfLabel) pdfLabel.textContent = '打印'; else $('btnPdf').textContent = '打印';
  $('btnPdf').title = '打印 / 另存为 PDF';
}
if (!host.capabilities.docx) $('btnDocx').style.display = 'none';
if (!host.capabilities.folder) {
  $('btnFolder').style.display = 'none';
  $('landFolder').style.display = 'none';
  $('btnAddDir').style.display = 'none';
  if ($('compatMode')) $('compatMode').hidden = false;
}

function hideLanding() { $('landing').hidden = true; scheduleSessionSave(0); }
function notice(msg, action) {
  const bar = $('offlineBanner');
  bar.textContent = msg;
  bar.classList.add('show');
  bar.onclick = action ? () => { bar.classList.remove('show'); action(); } : null;
}
function loadSample(large = false) {
  hideLanding();
  openDocument(large ? makeLargeDoc() : SAMPLE_DOC, large ? '十万行压力测试.md' : '示例文档.md');
}

boot();

/* ---------- 大纲：预览区右上角下拉，默认收起 ---------- */
const outlineBtn = $('btnOutline');
const outlinePop = $('outlinePopover');
function setOutline(open) {
  if (!outlineBtn || !outlinePop) return;
  outlinePop.hidden = !open;
  outlineBtn.classList.toggle('open', open);
  outlineBtn.setAttribute('aria-expanded', String(open));
}
if (outlineBtn) outlineBtn.onclick = (e) => { e.stopPropagation(); setOutline(outlinePop.hidden); };
if ($('btnOutlineClose')) $('btnOutlineClose').onclick = () => setOutline(false);
document.addEventListener('click', (e) => {
  if (!outlinePop || outlinePop.hidden) return;
  if (outlinePop.contains(e.target) || (outlineBtn && outlineBtn.contains(e.target))) return;
  setOutline(false);
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setOutline(false); });

/* ---------- 工作区：自定义命名 + 关联任意目录（居中弹窗） ---------- */
async function renderWorkspaceDialog() {
  if (typeof host.listWorkspaces !== 'function') return;
  const [workspaces, active] = await Promise.all([host.listWorkspaces(), host.getActiveWorkspace()]);
  $('workspaceList').innerHTML = workspaces.map((ws) => (
    '<div class="workspace-item' + (ws.id === active.id ? ' active' : '') + '" data-id="' + escapeHtml(ws.id) + '">' +
      '<input class="workspace-name" value="' + escapeHtml(ws.name) + '" aria-label="工作区名称">' +
      '<button data-act="switch">切换</button><button data-act="rename">保存</button><button data-act="delete">删除</button>' +
    '</div>'
  )).join('');
  const roots = active.roots || [];
  const names = await Promise.all(roots.map((r) => host.describePath ? host.describePath(r) : r));
  $('workspaceRoots').innerHTML = roots.length
    ? roots.map((r, i) => '<div class="workspace-root"><span title="' + escapeHtml(r) + '">' + escapeHtml(names[i]) + '</span><button data-root="' + escapeHtml(r) + '">移除</button></div>').join('')
    : '<div class="outline-empty">还没有关联目录。点击「关联目录」添加任意文件夹。</div>';
}
async function openWorkspaceManager(action = 'manage') {
  if (typeof host.listWorkspaces !== 'function') return;
  hideLanding();
  await renderWorkspaceDialog();
  $('workspaceDialog').showModal();
  if (action === 'create') $('newWorkspaceName').focus();
}
registerWorkspaceManager(openWorkspaceManager);

$('btnCloseWorkspace').onclick = () => $('workspaceDialog').close();
$('btnCreateWorkspace').onclick = async () => {
  const input = $('newWorkspaceName');
  const name = input.value.trim();
  if (!name) { input.focus(); return; }
  await host.createWorkspace(name);
  input.value = '';
  await reloadTree();
  await renderWorkspaceDialog();
};
async function applyWorkspaceRow(row, act) {
  if (!row) return;
  const id = row.dataset.id;
  if (act === 'switch') await host.setActiveWorkspace(id);
  else if (act === 'rename') await host.renameWorkspace(id, row.querySelector('.workspace-name').value);
  else if (act === 'delete') {
    const name = row.querySelector('.workspace-name').value;
    if (!(await askConfirm('删除工作区', '确定删除工作区「' + name + '」吗？'))) return;
    try { await host.removeWorkspace(id); } catch (err) { notice(err.message); return; }
  }
  await reloadTree();
  await renderWorkspaceDialog();
}
$('workspaceList').onclick = async (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  await applyWorkspaceRow(btn.closest('.workspace-item'), btn.dataset.act);
};
$('workspaceList').onkeydown = async (e) => {
  if (e.key !== 'Enter' || !e.target.classList.contains('workspace-name')) return;
  e.preventDefault();
  await applyWorkspaceRow(e.target.closest('.workspace-item'), 'rename');
};
$('workspaceRoots').onclick = async (e) => {
  const btn = e.target.closest('button[data-root]');
  if (!btn) return;
  const name = btn.parentElement.querySelector('span')?.textContent || '该目录';
  if (!(await askConfirm('移除目录', '确定从当前工作区移除「' + name + '」吗？'))) return;
  await host.removeRoot(btn.dataset.root);
  await reloadTree();
  await renderWorkspaceDialog();
};
$('btnAddRootWorkspace').onclick = async () => {
  try {
    await host.addRoot();
    await reloadTree();
    await renderWorkspaceDialog();
  } catch (err) { notice(err.message); }
};

// 会话 + 工作区配置打包导出 / 导入，换设备或换浏览器时可迁移。
$('btnExportWorkspace').onclick = async () => {
  try {
    const data = await host.exportWorkspace();
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'md-studio-workspace-' + new Date().toISOString().slice(0, 10) + '.json';
    a.click();
    URL.revokeObjectURL(url);
    notice('工作区备份已导出');
  } catch (err) { notice('导出失败：' + err.message); }
};
$('btnImportWorkspace').onclick = () => {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json,application/json';
  input.onchange = async () => {
    const f = input.files && input.files[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (!(await askConfirm('导入备份', '导入会覆盖当前会话与工作区配置，确定继续吗？'))) return;
      await host.importWorkspace(data);
      location.reload();
    } catch (err) { notice('导入失败：' + err.message); }
  };
  input.click();
};

$('desktopLink').onclick = () => notice('正在下载离线包：解压后用任意静态服务器打开，首次访问后即可离线使用');
$('landStart').onclick = hideLanding;
$('landNavStart').onclick = hideLanding;
$('landDemo').onclick = () => loadSample(false);
$('landOpen').onclick = () => { hideLanding(); $('btnOpen').click(); };
$('landFolder').onclick = () => { hideLanding(); $('btnFolder').click(); };

// 落地页功能卡片：点哪张就体验哪项功能。
document.querySelectorAll('.feature-card').forEach((card) => {
  card.onclick = () => {
    const action = card.dataset.action;
    if (action === 'start') hideLanding();
    else if (action === 'large') loadSample(true);
    else if (action === 'sample') loadSample(false);
    else if (action === 'wysiwyg') {
      hideLanding();
      document.querySelector('[data-mode="wysiwyg"]')?.click();
      card.querySelector('h3') && notice('已切换到沉浸模式，可随时切回分栏编辑源码');
    } else if (action === 'install') promptInstall();
    else if (action === 'open') { hideLanding(); $('btnOpen').click(); }
  };
});
// 点击品牌回到落地页。
$('app').querySelector('.brand').onclick = () => { $('landing').hidden = false; scheduleSessionSave(0); };

// 拖入 .md 即开（桌面版走原生事件，Web 版在这里接）。
window.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); });
window.addEventListener('drop', async (e) => {
  const file = e.dataTransfer?.files?.[0];
  if (!file || !/\.(md|markdown|txt)$/i.test(file.name)) return;
  e.preventDefault();
  hideLanding();
  openDocument(await file.text(), file.name);
});

// PWA：注册、更新提示与离线状态。
let installPrompt = null;
function promptInstall() {
  hideLanding();
  if (installPrompt) {
    $('btnInstall').style.display = 'none';
    installPrompt.prompt();
    installPrompt.userChoice.then(() => { installPrompt = null; });
  } else {
    notice('在浏览器菜单中选择「安装应用」，即可固定到桌面并离线打开');
  }
}
$('btnInstall').onclick = promptInstall;
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').then((reg) => {
      reg.onupdatefound = () => {
        const sw = reg.installing;
        if (!sw) return;
        sw.onstatechange = () => {
          if (sw.state === 'installed' && navigator.serviceWorker.controller) {
            notice('发现新版本，点击此提示刷新页面', () => location.reload());
          }
        };
      };
    }).catch(() => { /* 首次安装失败不影响使用 */ });
  });
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installPrompt = e;
    $('btnInstall').style.display = '';
  });
}
function setOffline() { notice('当前离线：正在使用已缓存版本与本地草稿'); }
function setOnline() {
  const bar = $('offlineBanner');
  if (bar.textContent.startsWith('当前离线')) { bar.classList.remove('show'); bar.textContent = ''; }
}
window.addEventListener('offline', setOffline);
window.addEventListener('online', setOnline);
if (!navigator.onLine) setOffline();

window.mdStudioWeb = { host, openDocument, getCurrentContent, loadSample };
