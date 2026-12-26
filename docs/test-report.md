# 核心功能测试结果

本报告记录 Personal Docs 第一阶段的自动化测试、性能基线与生产构建冒烟结果。所有测试都在真实浏览器中操作真实界面，并通过 Dexie / 原生 IndexedDB API 直接核对落库数据，不使用模拟数据，也不模拟保存成功。

测试日期：2026-12-26。

## 1 结论摘要

| 测试套件 | 用例数 | 结果 | 运行对象 |
| --- | --- | --- | --- |
| 阶段一 基础框架与目录树（`stage1.mjs`） | 16 | 全部通过 | dev server `:5173` |
| 阶段二 核心文档、自动保存、拖拽、级联删除（`stage2.mjs`） | 31 | 全部通过 | dev server `:5173` |
| 阶段三 TipTap 富文本与图片持久化（`stage3.mjs`） | 20 | 全部通过 | dev server `:5173` |
| 阶段四 全文搜索（`stage4-search.mjs`） | 19 | 全部通过 | dev server `:5173` |
| 阶段四 ZIP 备份与恢复（`stage4-backup.mjs`） | 58 | 全部通过 | dev server `:5173` |
| 跨浏览器进程重启持久化（`persistence-restart.mjs`） | 9 | 全部通过 | dev server `:5173` |
| 功能端到端合计 | 153 | 153/153 通过 | — |
| 生产构建冒烟（`smoke-prod.mjs`） | 9 | 9/9 通过，0 console.error、0 warning | `vite preview :4173` 的 `dist` |
| 线上 GitHub Pages 冒烟（`BASE_URL` 指向正式网址） | 9 | 9/9 通过，0 console.error、0 warning | `https://cyh-end.github.io/personal-docs/` |
| 1000 篇文档性能基线（`perf-1000.mjs`） | 10 项阈值检查 | 10/10 通过 | dev server `:5173` |
| 类型检查与生产构建 | — | `tsc --noEmit` 通过，`vite build` 成功 | 本地 |

补充说明：

- 阶段一至四的 144 项在加入跨进程重启用例前已完整复跑通过；新增的 9 项跨进程重启用例在 dev 与生产构建上各跑通一次。完整 `npm run e2e` 串联（含全部 153 项）在最终提交前又整体复跑一次，退出码为 0。
- 生产包跨进程重启同样为 9/9，且控制台 0 错误；dev 模式重开页面时出现过 1 条 React 18 开发态 `flushSync` 警告，该警告来自 TipTap / React 开发环境内部，源码中没有显式 `flushSync` 调用，生产构建不输出，不影响数据与功能。
- 测试截图保存在 `e2e/screenshots/`（该目录在 `.gitignore` 中，不进入仓库），包含各阶段关键界面与一次删除确认、导入确认等截图。

## 2 测试环境与隔离方式

| 项目 | 版本 / 配置 |
| --- | --- |
| 操作系统 | macOS（MacBook Air，M1，8GB 内存） |
| Node.js / npm | v22.23.2 / 10.9.8 |
| 浏览器 | 本机已安装的 Google Chrome，Playwright `channel: 'chrome'`，headless 模式 |
| Playwright | `@playwright/test` 1.66.1 |
| 前端 | React 18.3.1、TypeScript 5.7、Vite 6.4.6 |
| 编辑器 / 数据库 | TipTap 2.27.3、Dexie 4.0.11、JSZip 3.10.2 |

隔离与可重复性：

- 每个 Playwright 脚本启动独立的浏览器上下文，使用全新的临时 IndexedDB，脚本之间、重复运行之间互不污染，可重复执行。
- 跨进程重启脚本使用 `chromium.launchPersistentContext` 指定固定临时用户目录：第一次启动写入数据并彻底关闭浏览器进程，第二次用同一用户目录重新启动，模拟真实“关闭浏览器后再打开”。
- 测试过程不访问任何第三方服务，不依赖网络（依赖安装除外）；不使用真实个人文档，全部为脚本生成的临时数据。
- 测试默认访问 `http://localhost:5173/`（需先 `npm run dev`）；生产冒烟默认访问 `http://localhost:4173/`（需先 `npm run build` 与 `npm run preview`），也可用 `BASE_URL` 指向任意已部署地址。

## 3 各套件覆盖范围

### 3.1 阶段一：基础框架与目录树（16 项）

验证左右分栏布局与窄屏自适应、Dexie 四张表创建、空状态、新建文件夹与文档、树的递归渲染、展开收起、选中态、侧边栏宽度拖拽与持久化、刷新后目录与设置恢复。

### 3.2 阶段二：核心文档能力（31 项）

验证文件夹与文档的新建、重命名、删除；文档标题与正文编辑；600ms 防抖自动保存与“正在保存 / 已保存”状态；切换文档前 flush 不丢内容；同级排序与拖拽排序；文档拖入文件夹、文件夹拖入另一文件夹、拖拽改变层级；非法放置（拖入自身或子孙）被拒绝；9 层以上嵌套；删除文件夹时的子树统计与二次确认；级联删除文件夹、文档及其图片；刷新后结构与内容恢复。排序断言同时核对数据库 `sortOrder` 与 DOM 实际顺序，避免只看界面。

### 3.3 阶段三：富文本与图片（20 项）

验证一 / 二 / 三级标题、段落、加粗、斜体、删除线、有序 / 无序列表、引用、分割线、超链接及工具栏激活态；撤销重做；从剪贴板粘贴网页富文本（标题、加粗、链接、列表保留）；工具栏选择图片、剪贴板粘贴图片、拖拽图片三种插入方式；图片以 Blob 写入 `images` 表、正文只保存 `imageId` 且不含 Base64；图片最大宽度约束与刷新后恢复显示；删除正文图片节点后，保存事务在同一事务内对账并清理孤儿图片，最终图片记录与正文引用一致、无孤儿无悬空。

### 3.4 阶段四：全文搜索（19 项）

验证标题命中、正文命中、大小写不敏感与中文子串匹配、命中关键词高亮、所属目录路径（如 `工作区 / 项目A`，根目录显示“根目录”）、命中片段与省略号、标题命中优先与更新时间排序、最多 50 条上限、无结果空状态、键盘上下选择 / 回车打开 / Esc 关闭、点击结果后自动展开祖先文件夹并定位打开文档、搜索面板外部点击关闭。

### 3.5 阶段四：备份与恢复（58 项）

覆盖四个场景：

1. 导出与完整恢复：校验 ZIP 内 `manifest.json`、`folders.json`、`documents.json`、`images/` 结构与计数；正文只引用 `imageId`；取消导入不写库；完整恢复后文档、目录、图片与刷新后的图片显示一致；
2. 合并导入：备份作为新副本加入，文件夹 / 文档 / 图片全部生成新 ID，`parentId`、图片 `documentId`、正文 `imageId` 三类关联正确重映射，排序接到现有同级内容之后，现有数据不被覆盖；
3. 异常备份：损坏 ZIP、缺 `manifest.json`、应用标识不符、版本过高、图片缺失 / 大小不一致 / 图片所属文档不存在、正文引用的图片缺失等坏包均被拒绝，且拒绝后现有数据库内容与数量不变；
4. 设置：字号与行高修改持久化，刷新后生效，默认值与 `DEFAULT_SETTINGS` 一致。

### 3.6 跨浏览器进程重启（9 项）

第一次浏览器进程创建根文件夹、根文档、正文与一张图片并确认保存，随后彻底关闭；第二次进程用同一用户目录启动，验证文件夹与文档仍在目录树、正文完整、图片正常解码、原生 IndexedDB 中图片 Blob 与正文引用仍在，且两个会话均无未捕获异常。

### 3.7 生产构建冒烟（9 项）

对 `dist` 生产包走完整主链路：应用渲染、新建文档并自动保存、工具栏插入图片并解码、`images` 表存 1 条 Blob、正文引用 `imageId` 且无 Base64、刷新后正文与图片恢复、生产包不输出 `flushSync` 开发态警告、无 `pageerror`、无 `console.error`，并统计 `console.warning` 为 0。

## 4 四项数据可靠性专项证据

本地数据库、图片持久化、自动保存、备份恢复是本项目的数据可靠性基础，单独汇总如下。

| 可靠性主题 | 关键风险 | 自动化证据 |
| --- | --- | --- |
| 本地数据库 | 数据未真正落库、刷新或重启丢失 | 阶段一 / 二 / 三多次刷新恢复；跨进程重启 9 项；冒烟用原生 IndexedDB 直读四表核对 |
| 图片持久化 | 只存临时 objectURL 或 Base64 导致刷新丢图、文档膨胀 | 阶段三三种插入方式 + 刷新；冒烟校验 Blob 与“无 data:image”；跨进程重启后图片仍解码；删除图片节点的孤儿 Blob 由保存事务对账清理（阶段三） |
| 自动保存 | 防抖期间切换 / 刷新丢内容、失败却显示成功、快速切换乱序 | 阶段二覆盖切换前 flush 与连续编辑；冒烟验证“已保存”状态；保存失败显示错误横幅并提供重试（代码路径，见第 8 节未自动化项） |
| 备份恢复 | 备份丢图片、导入产生半套数据、合并时 ID 冲突断链 | 阶段四备份 58 项：导出结构、完整恢复 + 刷新图片、合并重映射与排序、多类坏包拒绝且数据不变、单事务原子写入 |

事务边界与字段细节见 [数据库结构说明](./database.md)，备份格式与导入规则见 [备份文件格式说明](./backup-format.md)。

## 5 1000 篇文档性能基线

性能脚本 `e2e/perf-1000.mjs` 构造 10 个文件夹、每个文件夹 100 篇文档（共 1000 篇，每篇约 600 字，其中 200 篇含同一高频词），在 headless Chrome（M1）上测量。以下为最近一轮实测值。

| 指标 | 实测值 | 宽松回归阈值 | 结论 |
| --- | --- | --- | --- |
| 一次性造数 1000 篇 + 10 文件夹 | 约 75ms | 仅参考 | 通过 |
| 展开含 100 篇文档的文件夹 | 15–33ms | < 500ms | 通过 |
| 文档切换中位数（含 TipTap 挂载，5 个取样点） | 66–68ms；首次约 150ms | 中位数 < 300ms | 通过 |
| 高频搜索（200 条命中，界面渲染 50 条）中位数 | 19–20ms（样本 39 / 19 / 14ms） | < 250ms | 通过 |
| 稀有标题搜索 | 9–10ms | < 200ms | 通过 |
| 连续输入 + 停止后自动保存期间的 >50ms 长任务 | 0 个，最大长任务 0ms | 无 >200ms，>50ms 不超过 3 个 | 通过 |
| 1000 篇 `documents` 全表读取（正文 JSON 约 1.3MB） | 23.8ms（三轮 36.7 / 26.0 / 23.8ms） | < 120ms | 通过 |
| `buildTreeIndex` 全量构建 | 0.8ms（三轮 0.9 / 2.3 / 0.8ms） | < 30ms | 通过 |
| 大数据量下保存正确性 | 保存后文档总数仍为 1000，追加文字落库 | 计数不变且内容更新 | 通过 |

性能脚本不纳入默认 `npm run e2e`（造数与测量约 1 分钟），需要时手动运行 `npm run perf`。阈值是宽松的回归基线，不是性能 SLA；headless 与真实桌面浏览器、不同 CPU 与内存下数值会有差异。

关于“不允许每次编辑都重新加载整个数据库”这条验收要求，需要如实说明当前实现：目录与搜索数据通过 Dexie `liveQuery` 响应式订阅 `documents` 与 `folders` 表，每次文档自动保存（含 `updatedAt` 变化）后会重新执行一次全表 `toArray()` 并重建树索引，防抖为 600ms，并非每次按键都读取。在 1000 篇、正文 JSON 约 1.3MB 的目标规模下，实测全表读取约 24ms、索引构建约 1ms，输入与保存期间没有产生超过 50ms 的长任务，目录展开、切换与搜索均无可见卡顿，满足任务包列出的可观测流畅性目标。

若未来数据量增长到万级、或单篇正文/图片引用导致记录体积显著增大，全表读取与整树重渲染会线性变重。届时的演进方向是：把体积较大的 `content` 拆到独立的 `documentContents` 表（通过数据库 `version(2).upgrade` 迁移，文档元数据与搜索文本保持轻量），并对目录树启用虚拟滚动。当前阶段按“简单、稳定、不过度设计”的原则不预先做这层拆分，因为它会改动编辑器加载、自动保存、图片对账、备份导入导出等数据可靠性核心路径，在目标规模已达标且尚未有真实数据时引入的回归风险大于收益。

## 6 生产构建与线上冒烟

`npm run build`（先 `tsc --noEmit` 再 `vite build`）成功，172 个模块完成转换，产物如下：

| 产物 | 原始大小 | gzip 后 | 说明 |
| --- | --- | --- | --- |
| `index.html` | 0.53 kB | 0.35 kB | 入口 HTML |
| `assets/index-*.css` | 26.43 kB | 5.79 kB | 全部样式 |
| `assets/index-*.js` | 663.97 kB | 213.57 kB | React + TipTap + Dexie 主包 |
| `assets/jszip.min-*.js` | 97.69 kB | 30.38 kB | JSZip 动态分包，仅导入 / 导出时按需加载 |

JSZip 使用动态 `import()` 拆分为独立 chunk，不占用首屏主包。

本地生产冒烟 `npm run smoke:prod` 针对 `vite preview`（`:4173`）运行，结果 9/9 通过、控制台 0 error、0 warning。

**线上 GitHub Pages 冒烟已于 2026-12-26 补跑并通过。** 正式地址为 `https://cyh-end.github.io/personal-docs/`，对该地址执行：

```bash
BASE_URL=https://cyh-end.github.io/personal-docs/ npm run smoke:prod
```

实测为 9/9 passed：应用渲染、新建文档并自动保存、工具栏插入图片并解码、`images` 表写入 1 条 Blob（6087 字节 `image/png`）、正文仅引用 `imageId` 且不含 Base64、刷新后正文与图片恢复、无 `flushSync` 开发态警告、无 `pageerror`、无 `console.error`，`console.warning` 为 0。线上 `index.html` 与其引用的 `assets/index-B2sQGrKp.js`（663970 字节）、`assets/index-BzuzLEL0.css`（26433 字节）、`favicon.svg` 均返回 HTTP 200，字节数与本地 `dist/` 一致。

首次开通与部署过程如实记录如下：

1. 仓库按既定方案由 Private 改为 Public（GitHub Free 下私有仓库不能免费使用 Pages）。
2. 仅推送代码不会自动开通 Pages。首次必须在仓库 `Settings → Pages` 的 `Build and deployment → Source` 中选择 `GitHub Actions` 完成开通。未开通时，部署作业的 `Configure Pages` 步骤会失败并报 `Get Pages site failed ... Not Found`（对应 run [51903897444](https://github.com/cyh-end/personal-docs/actions/runs/51903897444)：build 成功，deploy 失败在该步骤）。
3. 匿名调用 `GET /repos/cyh-end/personal-docs/pages` 在开通前后都可能返回 404，因为该接口需要 `pages: read` 权限，匿名请求按无权限处理，不能据此判断 Pages 是否开通；应以网页 `Settings → Pages` 状态或带权限的 `Configure Pages` 步骤结果为准。
4. 开通后推送提交 `7492347` 触发 run [51905482277](https://github.com/cyh-end/personal-docs/actions/runs/51905482277)，build 与 deploy 两个作业全部成功，`Configure Pages` 与 `Deploy to GitHub Pages` 均为 success，站点随后返回 200。

`configure-pages` 动作虽提供 `enablement: true`，可在未开通时尝试自动启用 Pages，但该参数要求提供非 `GITHUB_TOKEN` 的令牌（需 `repo` 或 Pages 写权限的 PAT，或具备 `administration:write` 与 `pages:write` 的 GitHub App 令牌）。本项目未配置此类令牌，因此首次开通走网页手动选择；开通后后续推送均由工作流内置 `GITHUB_TOKEN` 自动发布，无需再手动操作。

## 7 复跑方式

前置条件：Node.js 20 及以上、已执行 `npm install`、本机安装 Google Chrome（若没有 Chrome，可执行 `npx playwright install chromium`，并把脚本中的 `channel: 'chrome'` 改为使用 Playwright 自带 Chromium）。

```bash
# 终端 A：启动开发服务器（保持运行）
npm run dev

# 终端 B：运行全部功能 E2E（153 项，含跨进程重启）
npm run e2e

# 也可分套件运行
npm run e2e:search     # 19 项
npm run e2e:backup    # 58 项
npm run e2e:persist   # 9 项跨进程重启

# 1000 篇性能基线（约 1 分钟，需 dev server）
npm run perf

# 生产构建冒烟
npm run build
npm run preview       # 终端 A，默认 :4173
npm run smoke:prod    # 终端 B，9 项
```

所有 E2E 脚本都使用独立临时数据库，可任意重复运行；测试截图输出到 `e2e/screenshots/`，该目录不进入 Git。

## 8 验收标准对照

| 验收项（任务包第十一节） | 结论 | 证据 |
| --- | --- | --- |
| 创建、重命名、删除文件夹 | 满足 | stage1、stage2 |
| 创建、编辑、删除文档 | 满足 | stage1、stage2 |
| 至少 8 层目录嵌套 | 满足 | stage2 构造并验证 9 层嵌套（截图 `stage2-04-nested9.png`） |
| 目录展开 / 收起 | 满足 | stage1、stage2 |
| 拖拽调整目录结构 | 满足 | stage2 排序、拖入文件夹、改层级、非法放置拦截 |
| 文档与文件夹正常排序 | 满足 | stage2 数据库 `sortOrder` 与 DOM 顺序双校验 |
| 标题、段落、加粗、斜体、列表、引用、链接 | 满足 | stage3 |
| 可复制粘贴网页文字 | 满足 | stage3 粘贴 `text/html`（标题 / 加粗 / 链接 / 列表）并断言保留 |
| 可粘贴图片 | 满足 | stage3 真实剪贴板图片粘贴；另覆盖工具栏与拖拽 |
| 图片刷新后仍显示 | 满足 | stage3、smoke-prod、persistence-restart |
| 文档切换不丢失已保存内容 | 满足 | stage2 切换前 `flush` 与连续切换 |
| 搜索标题与正文 | 满足 | stage4-search |
| 从搜索结果直接打开文档 | 满足 | stage4-search 点击后展开祖先并定位 |
| 自动保存正常 | 满足 | stage2、smoke-prod |
| 浏览器刷新后数据仍在 | 满足 | stage1 / stage2 / stage3 / smoke 多次刷新 |
| 关闭浏览器重新打开后数据仍在 | 满足 | persistence-restart 9 项（同一用户目录跨进程） |
| 完整导出文档、目录与图片 | 满足 | stage4-backup 校验 ZIP 结构、计数与图片二进制 |
| 通过备份恢复全部数据 | 满足 | stage4-backup 完整恢复后刷新并核对图片 |
| 备份合并到现有数据 | 满足 | stage4-backup 合并导入与 ID 重映射 |
| 错误操作有确认提示 | 满足 | 删除文件夹二次确认、完整恢复危险二次确认、坏包错误提示 |
| 1000 篇文档下展开 / 切换 / 搜索流畅 | 满足（实测） | perf-1000，见第 5 节 |
| 常见大小图片正常保存加载 | 满足 | stage3、smoke、persist（测试图为常见 PNG，数百 KB 内） |
| 不允许每次编辑都重新加载整个数据库 | 部分满足，需知悉 | 实测目标规模流畅；实现为保存后 Dexie 响应式全表读取 + 重建索引，非增量更新；万级 / 大正文的拆表方案见第 5 节 |
| 仓库中只有应用代码 | 满足 | `git ls-files` 核查无 ZIP / 图片 / 数据库 / 构建产物 / 截图，`.gitignore` 已忽略 |
| GitHub Pages 能正常访问并提供固定网址 | 满足（已上线） | 固定网址 `https://cyh-end.github.io/personal-docs/`；部署 run [51905482277](https://github.com/cyh-end/personal-docs/actions/runs/51905482277) 成功，线上冒烟 9/9 通过，见第 6 节 |
| 更换浏览器或设备明确提示不同步 | 满足 | 设置弹窗隐私说明第 81–82 行，README 第 6 节 |
| 不需要用户安装软件 / 手动管理本地代码 | 满足（部署后） | 纯静态网页，浏览器打开即用 |

## 9 已知限制与未自动化项

为避免“未验证却声称完成”，以下事项如实列出：

1. 浏览器覆盖：自动化只在本机 Chrome（含 headless 与持久化上下文）完成，未对 Firefox、Safari、Edge 做自动化；建议在 Safari 与 Edge 上人工抽检一次富文本粘贴与图片上传。
2. 保存失败注入：保存失败横幅与“重试”按钮的代码路径已实现，但未用自动化模拟 IndexedDB 配额耗尽或事务失败；这类异常在真实磁盘写满时才会出现。
3. 图片规模：性能脚本的图片为脚本生成的小尺寸 PNG，未压测大量高分辨率照片（如单张 5–10MB、总量数 GB）的内存与配额表现；浏览器对单源存储有动态配额，图片很多时应依赖备份并清理无用图片。
4. 备份跨工具兼容：ZIP 导出与导入在 Chrome / JSZip 内完成回环与坏包校验，未在 Windows、macOS 第三方解压软件中逐一打开验证；ZIP 与 JSON 均为标准格式，预期可被常见工具读取。
5. 性能数据代表性：数据来自单台 M1 MacBook Air 8GB 与 headless Chrome，不代表所有设备；脚本阈值仅用于回归告警。
6. 移动端：第一阶段优先桌面浏览器，未做手机 / 平板编辑体验的专项适配与真机测试。
7. 线上部署冒烟：已于 2026-12-26 对 `https://cyh-end.github.io/personal-docs/` 补跑 `smoke:prod`，9/9 通过（见第 6 节）；线上验证仅在本机 Chrome headless 完成，Firefox / Safari / Edge 仍建议人工抽检（见第 1 项）。
8. 多设备同步、登录、云数据库、视频 / 音频、多人协作均未实现，属于第一阶段刻意排除的范围。
