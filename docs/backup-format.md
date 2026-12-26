# 备份文件格式说明

Personal Docs 的备份是一个标准 ZIP 压缩包，由顶部工具栏的“导出备份”生成，文件名形如 `personal-docs-backup-YYYYMMDD-HHMMSS.zip`。备份包含全部文件夹、文档、图片与排序、时间信息，可用于换浏览器、换设备、换部署域名后的完整恢复，也可把内容合并进现有数据库。

本文说明 ZIP 内部结构、`manifest.json` 字段、版本兼容规则、导入前校验，以及“完整恢复”和“合并导入”两种模式的区别与原子性边界。

## 1 ZIP 内部结构

```text
personal-docs-backup-20261226-153012.zip
├── manifest.json        # 备份元信息、版本、计数、图片清单（必需）
├── folders.json         # 全部文件夹，JSON 数组（必需）
├── documents.json       # 全部文档，JSON 数组（必需）
└── images/              # 全部图片原始二进制（有图片时存在）
    ├── <imageId>.png
    ├── <imageId>.jpg
    └── ...
```

ZIP 使用 DEFLATE 压缩（级别 6）。图片本身多为 JPEG、PNG、WebP 等已压缩格式，再次压缩体积下降有限，因此备份体积主要由图片总量决定。

`folders.json` 与 `documents.json` 都是 UTF-8 编码的 JSON 数组，字段与 IndexedDB 中的记录一一对应，完整保留原始 ID、`parentId`、`sortOrder`、`createdAt`、`updatedAt` 以及预留字段，不做 ID 改写。

## 2 manifest.json

`manifest.json` 是备份的入口与清单，字段如下：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `app` | string | 固定为 `personal-docs`，用于识别备份来源 |
| `backupVersion` | number | 备份文件格式版本，当前为 `1`（`BACKUP_VERSION`） |
| `dataStructureVersion` | number | 数据结构版本，当前为 `1`，与数据库 `DB_VERSION` 对齐 |
| `exportedAt` | string | 导出时间的 ISO 8601 字符串（UTC） |
| `exportedAtMs` | number | 导出时间的毫秒时间戳（本地时区导出时刻） |
| `counts.folders` | number | 文件夹数量 |
| `counts.documents` | number | 文档数量 |
| `counts.images` | number | 图片数量 |
| `counts.bytes` | number | 图片二进制总字节数（不含 JSON 与 ZIP 压缩开销） |
| `images` | array | 每张图片的元数据清单，见下表 |

`images[]` 数组每项字段：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | string | 图片 ID，与 `images/` 下文件名主名一致 |
| `documentId` | string | 所属文档 ID，必须对应 `documents.json` 中的某篇文档 |
| `mimeType` | string | 图片 MIME 类型 |
| `fileName` | string | 插入时的原始文件名 |
| `size` | number | 图片字节数 |
| `createdAt` | number | 图片创建时间戳 |
| `file` | string | ZIP 内相对路径，固定为 `images/<imageId>.<ext>` |

一个最小示例：

```json
{
  "app": "personal-docs",
  "backupVersion": 1,
  "dataStructureVersion": 1,
  "exportedAt": "2026-12-26T07:30:12.000Z",
  "exportedAtMs": 1766734212000,
  "counts": { "folders": 2, "documents": 3, "images": 1, "bytes": 63214 },
  "images": [
    {
      "id": "img_abc123",
      "documentId": "doc_def456",
      "mimeType": "image/png",
      "fileName": "截图.png",
      "size": 63214,
      "createdAt": 1766734000000,
      "file": "images/img_abc123.png"
    }
  ]
}
```

## 3 文档与图片的引用关系

`documents.json` 中每篇文档的 `content` 是 TipTap JSON。图片以 `type: "image"` 节点存在，二进制不进入 JSON，只通过 `attrs.imageId` 引用 `images/` 目录中的文件：

```json
{
  "type": "image",
  "attrs": { "imageId": "img_abc123", "alt": "", "width": 360 }
}
```

图片文件名的扩展名按以下优先级确定：优先使用原始文件名的扩展名（仅保留字母数字，最长 5 个字符）；原始文件名没有扩展名时，按 `mimeType` 映射（`image/png → png`、`image/jpeg → jpg`、`image/gif → gif`、`image/webp → webp`、`image/bmp → bmp`、`image/svg+xml → svg`、`image/avif → avif`）；都无法判断时使用 `bin`。

导入时会按清单中的 `mimeType` 重新构造 Blob，避免部分解压库给出空 `blob.type` 导致图片预览或再次导出时类型不可靠。

## 4 版本兼容与容错

应用在 `parseBackup(file)` 阶段先做完整解析与校验，任何硬错误都会在写库前抛出，界面显示错误原因，现有数据不受影响。

### 4.1 硬失败（拒绝导入）

以下情况直接判定备份不可用：

1. 文件不是可打开的 ZIP；
2. 缺少 `manifest.json`，或 `manifest.json` 无法解析；
3. `manifest.app` 不是 `personal-docs`；
4. `backupVersion` 高于当前应用支持的版本，或 `dataStructureVersion` 高于当前数据库版本（提示先升级应用）；
5. 缺少 `folders.json` 或 `documents.json`，或其内容不是 JSON 数组；
6. 清单中的某张图片在 ZIP 内不存在、文件为空，或 `size` 与清单不一致；
7. 图片的 `documentId` 在备份文档中不存在；
8. 任一文档正文引用的 `imageId` 在备份图片中缺失（防止恢复出“有图位、无图片”的坏文档）。

### 4.2 软容错（自动修复后继续）

为提高对旧备份和手工编辑过的备份的容忍度，以下问题不直接失败，而是清洗后继续：

- 文件夹或文档缺少 `id`：该项无法恢复，会被跳过（仅当记录根本没有字符串 `id` 时）；
- 名称为空：文件夹补为“新建文件夹”，文档补为“无标题文档”；
- 时间字段缺失或类型错误：补为导入时刻；
- `sortOrder` 缺失：按数组下标补；
- `parentId` 指向备份中不存在的文件夹：清洗为 `null`（移到根目录），避免节点在树中不可见；
- `manifest.images` 缺失或不是数组：回退扫描 `images/` 目录，按文件名（去掉扩展名）作为 `imageId`，并依据文档正文引用归属到对应文档；无法确定归属的孤立图片跳过。

## 5 导入模式 A：完整恢复

完整恢复会用备份内容替换当前数据库中的全部业务数据，适合“换到新设备 / 新域名后整体还原”。

流程与保证：

1. 选择 ZIP 后先解析并展示摘要：导出时间、备份格式版本、文件夹 / 文档 / 图片数量、图片总大小；
2. 在导入向导中选择“完整恢复（覆盖）”，点击开始后弹出危险操作二次确认，明确提示将清空当前全部文件夹、文档与图片；
3. 确认后在**单个 Dexie 事务**内依次执行 `images.clear()`、`documents.clear()`、`folders.clear()`，再 `bulkAdd` 备份的三类记录；
4. 事务内任何一步失败都会整体回滚，数据库保持导入前状态，不会留下“清空了一半”的数据；
5. `settings` 表不在清空范围内，本机的侧边栏宽度、展开状态、字号行高等偏好保留。

完整恢复会保留备份内的原始 ID 与目录关系，因此恢复后文档与图片的引用、父子层级、排序和时间戳与导出时完全一致。

## 6 导入模式 B：合并导入

合并导入（默认选项）把备份内容作为一批**全新副本**加入当前数据库，不删除、不覆盖任何现有数据，适合把另一份备份中的内容并入当前库。

由于备份可能与现有数据存在 ID 冲突，合并时会为每一个文件夹、文档、图片重新生成 ID，并在同一事务内修复三类关联：

1. `folderMap`：旧文件夹 ID → 新文件夹 ID；
2. `docMap`：旧文档 ID → 新文档 ID；
3. `imageMap`：旧图片 ID → 新图片 ID。

关联重写规则：

- 文件夹的 `parentId` 若指向备份内文件夹，改写为新文件夹 ID；指向备份外（理论上已被清洗为 `null`）则放到根目录；
- 文档的 `parentId` 同理改写；
- 图片的 `documentId` 改写为新文档 ID；
- 文档 `content` 中所有 `type: "image"` 节点的 `attrs.imageId` 通过递归遍历 TipTap JSON 全部替换为新图片 ID（`rewriteImageIdsInDocJson`），保证正文引用与新图片记录一致。

排序处理：把导入的文件夹与文档按新的 `parentId` 分组，先读取现有同级节点的最大 `sortOrder`，再把每组导入节点按备份内的相对顺序依次接到该父级现有内容之后；文件夹与文档共用同一编号口径。因此合并后不会出现排序值冲突，导入内容在目录中排在现有同级内容之后。

合并导入同样在单个事务内写入 `folders`、`documents`、`images` 三张表，失败整体回滚，不会产生“复制了一半”的副本。

## 7 导入向导的状态与异常提示

导入界面分为五个状态：

1. `idle`：未选择文件，提供选择按钮与模式说明；
2. `working`：正在解析或写入，显示进度且禁止关闭弹窗；
3. `ready`：解析校验通过，展示备份摘要，等待选择模式并开始；
4. `done`：导入成功，显示实际写入的文件夹 / 文档 / 图片数量，可关闭并查看结果；
5. `error`：校验或写入失败，显示具体原因（如缺少图片、版本过高、文件损坏），可重新选择文件。

校验全部发生在写库之前；写入阶段的事务保证原子性。需要说明的是，浏览器 IndexedDB 事务能保证三张表的写入原子性，但无法回滚用户已经下载的备份文件本身，也无法撤销用户在导入后手动进行的编辑。

## 8 备份的保管与迁移

- 备份 ZIP 包含全部私人文档正文与图片，属于敏感文件，应保存在用户自己的安全位置（本地磁盘、个人网盘加密目录等），不要提交到 Git 仓库或上传到公开位置。`.gitignore` 已忽略常见备份产物，但仍建议手动确认备份文件不落在项目目录内。
- 更换浏览器、电脑、部署域名或 GitHub 仓库地址后，新环境的 IndexedDB 是空的，需要在新环境打开应用后通过“导入备份 → 完整恢复”还原。
- 备份文件格式版本（`backupVersion`）与数据结构版本（`dataStructureVersion`）分开维护：前者描述 ZIP 内部组织，后者描述 IndexedDB 表结构。未来任一版本升级都会在导入时做版本判断，并在需要时提供迁移逻辑。
- 导出过程只读取本地 IndexedDB 并在浏览器内打包，不经过任何服务器；导入过程只在本地解析 ZIP 并写入 IndexedDB，文件不会被上传。
