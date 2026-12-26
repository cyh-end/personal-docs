# 数据库结构说明

Personal Docs 第一阶段不搭建后端，全部数据保存在当前浏览器的 IndexedDB 中，通过 Dexie 4 访问。本文说明数据库名、表结构、字段含义、表间关系，以及图片与文档、文档与文件夹之间的一致性是如何保证的。

## 1 总览

| 项目 | 值 |
| --- | --- |
| 数据库名 | `personal-docs-db` |
| 数据结构版本 | `DB_VERSION = 1`（与 Dexie `version(1)` 对齐） |
| 访问封装 | Dexie 4，实例 `src/db/database.ts` 中的 `db` |
| 存储位置 | 当前浏览器、当前站点源（协议 + 域名 + 端口）的 IndexedDB |
| 网络行为 | 不发起任何业务请求，不接入统计或广告 SDK |

数据库包含四张表：

| 表名 | 主键 | 索引 | 用途 |
| --- | --- | --- | --- |
| `folders` | `id` | `id, parentId, sortOrder, updatedAt` | 文件夹节点，自关联成无限层级树 |
| `documents` | `id` | `id, parentId, sortOrder, updatedAt, textContent` | 文档节点，正文为 TipTap JSON |
| `images` | `id` | `id, documentId, createdAt` | 图片二进制 Blob，独立存储 |
| `settings` | `key` | `key` | 单行应用偏好，固定 `key = 'app'` |

索引只用于查询。未列入索引的字段（如 `content`、`blob`、预留同步字段）随整条记录存储，不额外建索引。

## 2 folders 文件夹表

文件夹与文档是两种节点，文件夹可以包含子文件夹和文档。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | string | 文件夹唯一 ID，主键，由 `uid()` 生成 |
| `parentId` | string \| null | 父文件夹 ID；根目录文件夹为 `null` |
| `name` | string | 文件夹名称 |
| `sortOrder` | number | 同一 `parentId` 下的排序值，越小越靠前 |
| `createdAt` | number | 创建时间，毫秒时间戳 |
| `updatedAt` | number | 最近重命名或移动时间，毫秒时间戳 |
| `revision?` | number | 预留：修订版本号，当前创建时写 `1`，结构上为未来同步预留 |
| `deletedAt?` | number \| null | 预留：软删除时间，当前不使用（删除为物理删除） |
| `lastModifiedDeviceId?` | string | 预留：最后修改设备标识，当前不写入 |

`parentId` 自关联，且不使用数据库外键约束。层级合法性（例如不能把文件夹拖进它自己的子孙）由 `src/utils/move.ts` 的 `planMove` 在写库前校验，非法移动直接拒绝。

## 3 documents 文档表

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | string | 文档唯一 ID，主键 |
| `parentId` | string \| null | 所属文件夹 ID；根目录文档为 `null` |
| `title` | string | 文档标题，显示在目录与编辑器顶部 |
| `content` | unknown \| null | TipTap 文档 JSON（ProseMirror 文档节点）；从未编辑过时为 `null` |
| `textContent` | string | 由 `content` 提取的纯文本，供全文搜索使用，避免搜索时反复解析 JSON |
| `sortOrder` | number | 同一 `parentId` 下的排序值，越小越靠前 |
| `createdAt` | number | 创建时间，毫秒时间戳 |
| `updatedAt` | number | 最近一次保存时间，毫秒时间戳；每次自动保存都会更新 |
| `revision?` | number | 修订版本号，每次 `saveDocumentContent` 加 1 |
| `deletedAt?` | number \| null | 预留：软删除时间，当前不使用 |
| `lastModifiedDeviceId?` | string | 预留：最后修改设备标识，当前不写入 |

`content` 的结构是 TipTap 的 JSON：顶层为 `{ type: 'doc', content: [...] }`，子节点为段落、标题、列表、引用、图片等。图片节点不内嵌二进制或 Base64，而是引用 `images` 表的 ID：

```json
{
  "type": "image",
  "attrs": {
    "imageId": "图片记录的 id",
    "src": "渲染用的临时 objectURL 或占位，不作为持久化依据",
    "alt": "",
    "width": 360
  }
}
```

持久化与恢复一律以 `attrs.imageId` 为准。`src` 字段在编辑过程中可能是 `blob:` 临时地址，刷新后由 `DocImage` 组件按 `imageId` 从 `images` 表取出 Blob 并重新生成 objectURL，因此临时地址不会被当作图片来源。

## 4 images 图片表

图片以原始二进制 Blob 单独存放，不转 Base64 写进文档 JSON，避免文档记录随图片数量急剧膨胀。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | string | 图片唯一 ID，主键，同时作为正文 `imageId` 引用值 |
| `documentId` | string | 所属文档 ID，用于按文档清理与级联删除 |
| `blob` | Blob | 图片原始二进制，类型为 `image/png`、`image/jpeg`、`image/webp` 等 |
| `mimeType` | string | 图片 MIME 类型，如 `image/png` |
| `fileName` | string | 插入时的原始文件名（可能为空字符串） |
| `size` | number | 图片字节数，等于 `blob.size` |
| `createdAt` | number | 插入时间，毫秒时间戳 |

图片在插入时先通过 `saveImageFile(documentId, blob, meta)` 写入本表并绑定 `documentId`，随后编辑器才在文档 JSON 中插入只含 `imageId` 的节点。这样即使文档内容尚未首次保存，图片也已经独立落库。

## 5 settings 设置表

固定单行，主键 `key = 'app'`，由 `DEFAULT_SETTINGS` 给出默认值：

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `key` | `'app'` | `'app'` | 单行主键 |
| `sidebarWidth` | number | `260` | 左侧目录栏宽度（px），可拖拽调整 |
| `expandedFolderIds` | string[] | `[]` | 当前展开的文件夹 ID 列表 |
| `lastOpenedDocumentId` | string \| null | `null` | 最近打开的文档 ID，用于刷新后恢复 |
| `editorPrefs.fontSize` | number | `16` | 编辑器正文字号（px），设置弹窗可在 14–18 间调整 |
| `editorPrefs.lineHeight` | number | `1.8` | 编辑器正文行高，可在 1.5–2.1 间调整 |
| `updatedAt` | number | 初始化时间 | 设置最近更新时间 |

`getSettings()` 在记录不存在时写入默认行，保证应用启动后设置行始终存在；`saveSettings(patch)` 做局部合并，`editorPrefs` 也按字段合并而不是整体覆盖。

## 6 表间关系与排序口径

表间关系全部是逻辑关联，IndexedDB 不提供外键约束，一致性由服务层事务保证：

1. `folders.parentId → folders.id`，根文件夹为 `null`，支持任意层级嵌套（测试覆盖到 9 层以上）。
2. `documents.parentId → folders.id`，根目录文档为 `null`。
3. `images.documentId → documents.id`。
4. `documents.content` 内部图片节点的 `attrs.imageId → images.id`，这是 JSON 内引用，不是列字段。

排序值 `sortOrder` 在同一个 `parentId` 下，文件夹与文档**混合编号**：新建文件夹和新建文档都取该父级下现有文件夹与文档的最大 `sortOrder` 加 1。树渲染时，同一父级内先按节点类型让文件夹排在文档前面，再按 `sortOrder` 升序、最后按名称排序，因此视觉上文件夹分组在前，但排序值本身共用同一套序号，拖拽与移动都基于这一统一口径计算。

## 7 事务与数据一致性

数据可靠性是第一阶段的核心，以下写路径全部使用 Dexie 事务，相关表同成同败。

### 7.1 文档自动保存与图片孤儿回收

`saveDocumentContent(id, patch)` 在 `rw documents, images` 同一个事务内完成两件事：

1. 更新 `documents` 的标题、`content`、`textContent`、`updatedAt`，并把 `revision` 加 1；
2. 当本次携带新的 `content` 时，用 `collectImageIdsFromDocJson` 收集最新正文引用的全部 `imageId`，查询该文档名下的图片，把“属于本文档、但最新 JSON 已不再引用”的图片（例如用户在编辑器里删除了图片节点）在同一事务内删除。

文档更新与图片清理要么一起提交，要么一起回滚，不会出现正文已保存但图片清理到一半的中间状态。

### 7.2 删除级联

- 删除单篇文档 `deleteDocumentCascade`：在 `documents, images` 事务内先按 `documentId` 删除其全部图片，再删除文档。
- 删除文件夹 `deleteFolderCascade`：在 `folders, documents, images` 事务内先用 BFS 收集自身及全部子孙文件夹 ID，再收集 `parentId` 落在这些文件夹内的文档（`parentId === null` 的根目录文档不在集合内，不会被误删），随后删除这些文档的图片、文档本身，最后删除文件夹。
- 删除文件夹前，界面会先用 `countFolderContents` 统计子树内文件夹与文档数量，弹出明确的二次确认，提示将一并删除的内容数量。

### 7.3 导入恢复

完整恢复与合并导入都在单个 Dexie 事务内写 `folders`、`documents`、`images` 三张业务表，失败整体回滚。完整恢复只清空这三张表，`settings` 表（本机侧边栏宽度、字号等偏好）保留，不被备份覆盖。详见 [备份文件格式说明](./backup-format.md)。

### 7.4 已知的窄窗口边界

自动保存有 600ms 防抖，用户在停止输入约 600ms 后才触发写库。如果在防抖窗口内立刻关闭或刷新页面，`pagehide` 与 `visibilitychange(hidden)` 事件会尽力触发一次 flush，但浏览器在页面卸载阶段不保证异步事务一定完成。这种极端情况下，最新一段输入可能未保存；图片方面，若图片已写入 `images` 表但文档首次保存尚未发生，可能残留暂时没有正文引用的 Blob。

这类孤儿图片不会在每次编辑时立即扫描全库，而是在以下时机回收：该文档下一次保存时的引用对账（7.1），或删除该文档/文件夹时的级联删除（7.2）。它不影响任何已有文档的正常显示，也不会被导出为“正文引用之外”的内容之外的数据——导出会包含 `images` 表全部记录，因此长期不用的孤儿图片可能被一并打包，体量很小的个人使用场景下可以接受。

## 8 自动保存的写路径

编辑器由 `src/hooks/useDocumentEditor.ts` 管理，关键行为：

- 内容变化后重置 600ms 定时器，停止输入约 600ms 才保存，避免每次按键都写库；
- 用 `inflightRef` 串行化保存请求，用递增序号 `seq` 防止旧响应覆盖新内容，连续编辑不会乱序；
- 保存前状态显示“正在保存”，成功后显示“已保存”，失败显示错误横幅并提供重试，不会假装成功；
- 切换文档、在目录中重命名当前文档、导出备份、导入备份之前，都会 `await editor.flush()` 先把当前文档落库；
- 页面隐藏或关闭时尽力 flush；
- 刷新后应用从 `documents` 表重新加载，`settings.lastOpenedDocumentId` 指向的文档会尝试恢复打开。

## 9 版本升级与预留字段

当前为 `DB_VERSION = 1`，`src/db/database.ts` 中只有 `this.version(1).stores(...)`。未来若需要调整表结构（例如把体积较大的 `content` 拆到独立表以减少每次保存的读取量），应把 `DB_VERSION` 递增为 2，并新增 `this.version(2).upgrade(tx => { ... })` 做数据迁移，同时保证旧备份仍可导入（备份内的 `dataStructureVersion` 会记录导出时的结构版本）。

模型中已预留 `revision`、`deletedAt`、`lastModifiedDeviceId` 三个字段：`revision` 在创建与保存时维护，其余两个仅随记录存储、不建索引也不实现同步逻辑；`syncStatus` 字段当前未添加，因为第一阶段没有同步需求。这些字段不影响现有功能，也不增加额外请求。

## 10 数据存放边界与隐私

- IndexedDB 按“源”隔离：协议、域名、端口任一不同，都是互不相同的数据库。GitHub Pages 项目地址（`https://<用户名>.github.io/<仓库名>/`）与本地开发地址（`http://localhost:5173/`）各自有独立数据库，互不可见。
- 更换部署域名、仓库名或改用其他托管平台后，新地址读不到旧地址的数据，需要用“导出备份 → 在新地址导入备份”迁移。
- 清除浏览器站点数据、使用隐私模式、或浏览器自动清理站点存储，都可能导致数据丢失；应定期导出 ZIP 备份。
- 数据不经过 GitHub：Git 仓库只保存程序代码，`dist/`、`node_modules/`、测试截图与任何备份 ZIP 都在 `.gitignore` 中，不会被提交。
- 浏览器对单个源的 IndexedDB 容量通常按磁盘剩余空间的一定比例动态分配，图片较多时若遇到配额错误，保存会失败并在界面提示，此时应先导出备份并清理无用图片。
