# MD Studio Web

打开链接就能写 Markdown 的本地优先工作台。共享内核抽自桌面版，Web 端零安装、可离线缓存，大文件与公式图表都有专门优化。

在线体验：<https://md-studio-web.app.workbuddy.host/?sharecode=3SXCZC44WS>

## 特性

- **双栏联动**：源码为唯一真相源，滚动同步、任务列表勾选回写、大纲点击跳转。
- **大文件友好**：Worker 解析、400 行分块、视口虚拟化、DOM 回收，十万行文档节点数保持恒定。
- **数学与图表**：KaTeX 公式、Mermaid 流程图离线渲染，主题跟随明暗切换。
- **多模式**：编辑 / 分栏 / 预览 / 沉浸（WYSIWYG）四种模式来回无损切换。
- **工作区**：可命名工作区、关联任意多个本地目录、文件树定位与拖拽移动。
- **本地优先**：草稿、会话、工作区配置存入 IndexedDB；支持会话快照导出/导入迁移。
- **PWA**：可安装到桌面，Service Worker 预缓存，断网后照常编辑。
- **兼容降级**：不支持 File System Access API 的浏览器自动走上传/下载模式，状态栏会明确提示。

## 目录结构

```
md-studio-core/        # 桌面端与 Web 端共用的 ESM 内核
  src/renderer-core.js # 编辑 / 渲染 / 标签 / 文件树 / 会话 / 弹窗主逻辑
  src/parser/          # Markdown 解析、Worker 与客户端
  src/render/          # KaTeX / Mermaid / 表格虚拟化后处理
  src/host/            # HostAdapter 接口与桌面端实现
  src/editor/          # 输入提示与补全

shells/web/            # Web 宿主外壳
  index.html           # 页面结构与样式
  src/main.js          # 启动、落地页、PWA、工作区弹窗
  src/adapter.js       # Web HostAdapter：FSA / IndexedDB / 备份 / 搜索
  src/samples.js       # 示例文档
  public/              # PWA 资源、字体、Worker、SW
  scripts/             # 构建后注入预缓存清单
  test/                # Playwright 端到端测试
```

共享内核通过 `HostAdapter` 注入文件系统、设置、备份、导出等能力，不直接依赖 Electron 或浏览器 API；桌面壳负责映射原生 IPC，Web 壳负责映射 File System Access API 与 IndexedDB。

## 本地运行

需要 Node.js 18+。

```bash
cd shells/web
npm install
npm run dev
```

打开 Vite 输出的地址即可。生产构建：

```bash
npm run build     # 构建 Worker + Vite + 注入 SW 预缓存清单
npm run preview   # 本地预览 dist
```

`npm run build` 会先把 `md-studio-core/src/parser/worker.js` 打包成 `public/worker.js`，再用 Vite 构建，最后把实际资源哈希写入 `public/sw.js` 的预缓存清单。

## 测试

测试基于 Playwright，使用本机 Chrome，默认访问 `http://127.0.0.1:4173/`。先启动预览服务，再执行：

```bash
npm run preview
node test/smoke.mjs
```

现有测试覆盖：基础渲染与编辑、无 FSA 降级、多标签隔离、十万行性能、多级中文目录、工作区布局与大纲跳转、会话 v2 恢复、文件树定位与拖拽、正文宽度、帧率按需采样、功能闭环改进项。

## 离线部署

`npm run build` 后把 `shells/web/dist` 打成 ZIP 即可离线部署：解压后放到任意静态服务器，首次访问完成缓存后断网也能使用。仓库 `dist/` 与 `*.zip` 不纳入版本管理，避免提交构建产物。

## 许可

MIT
