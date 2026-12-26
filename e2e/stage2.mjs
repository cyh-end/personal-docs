/**
 * 阶段二测试：核心文档能力 + 自动保存 + 拖拽 + 级联删除。
 * 运行：node e2e/stage2.mjs（需 dev server 在 5173）
 * 全新临时浏览器 context，IndexedDB 为空，可重复运行。
 */
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SHOT_DIR = resolve(__dirname, 'screenshots');
mkdirSync(SHOT_DIR, { recursive: true });

const BASE = process.env.BASE_URL || 'http://localhost:5173/';
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--no-first-run', '--no-default-browser-check'],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
const page = await context.newPage();
const consoleErrors = [];
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text());
});
page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));

/** 读取 IndexedDB 全量数据（经 Vite 模块图拿到 Dexie 单例，底层是同一个库）。 */
async function dbSnapshot() {
  return page.evaluate(async () => {
    const { db } = await import('/src/db/database.ts');
    const [folders, documents, images] = await Promise.all([
      db.folders.toArray(),
      db.documents.toArray(),
      db.images.toArray(),
    ]);
    return {
      folders: folders.map((f) => ({ id: f.id, parentId: f.parentId, name: f.name, sortOrder: f.sortOrder })),
      docs: documents.map((d) => ({
        id: d.id,
        parentId: d.parentId,
        title: d.title,
        content: d.content,
        textContent: d.textContent,
        sortOrder: d.sortOrder,
        createdAt: d.createdAt,
        updatedAt: d.updatedAt,
        revision: d.revision,
      })),
      imageCount: images.length,
    };
  });
}

async function waitForDoc(savedTitle, savedText, timeout = 6000) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeout) {
    const snap = await dbSnapshot();
    last = snap.docs.find((d) => d.title === savedTitle);
    if (last && (savedText === undefined || last.textContent === savedText)) return last;
    await sleep(150);
  }
  throw new Error(`等待文档保存超时：title=${savedTitle} text=${JSON.stringify(savedText)} last=${JSON.stringify(last)}`);
}

/** 按树标签文本定位行元素（.tree-label 是 .tree-row 的直接子元素）。 */
async function rowOf(name) {
  const label = page.locator('.tree-label').filter({ hasText: new RegExp(`^${escRe(name)}$`) }).first();
  await label.waitFor({ timeout: 5000 });
  return label.locator('xpath=..');
}

/** 判断树中 a 行在 DOM 文档顺序上是否位于 b 行之前（用户可见的真实顺序）。 */
async function domBefore(aName, bName) {
  const aHandle = await (await rowOf(aName)).elementHandle();
  const bHandle = await (await rowOf(bName)).elementHandle();
  return page.evaluate(
    ([aEl, bEl]) => Boolean(aEl.compareDocumentPosition(bEl) & Node.DOCUMENT_POSITION_FOLLOWING),
    [aHandle, bHandle],
  );
}

/** 立即判断某行标签是否可见（不等待、不抛超时），用于折叠兜底。 */
async function rowVisible(name) {
  const label = page.locator('.tree-label').filter({ hasText: new RegExp(`^${escRe(name)}$`) }).first();
  return label.isVisible().catch(() => false);
}

async function ensureRowVisible(name, parentName) {
  if (await rowVisible(name)) return;
  if (parentName) await (await rowOf(parentName)).click();
  await page.locator('.tree-label').filter({ hasText: new RegExp(`^${escRe(name)}$`) }).first().waitFor({ timeout: 5000 });
}

async function clickRowAction(name, label) {
  const row = await rowOf(name);
  await row.hover();
  await row.locator('button[title="更多操作"]').click();
  const menu = page.locator('.context-menu');
  await menu.waitFor({ state: 'visible', timeout: 5000 });
  await menu.getByRole('menuitem', { name: label }).click();
  await menu.waitFor({ state: 'detached', timeout: 3000 }).catch(() => {});
}

async function createFolderAt(parentName, folderName) {
  if (parentName === null) {
    await page.locator('.toolbar button:has-text("新建文件夹")').click();
  } else {
    await clickRowAction(parentName, '新建文件夹');
  }
  await page.waitForSelector('.tree-rename-input');
  await page.locator('.tree-rename-input').fill(folderName);
  await page.locator('.tree-rename-input').press('Enter');
  await page.locator('.tree-label').filter({ hasText: new RegExp(`^${escRe(folderName)}$`) }).waitFor();
}

async function createDocAt(parentName, docName) {
  if (parentName === null) {
    await page.locator('.toolbar button:has-text("新建文档")').click();
  } else {
    await clickRowAction(parentName, '新建文档');
  }
  // 等待新文档切换完成：标题框变为新文档的默认名，避免输入打到旧文档
  await page.waitForFunction(
    () => document.querySelector('.doc-title-input')?.value === '无标题文档',
    null,
    { timeout: 5000 },
  );
  await page.locator('.doc-title-input').fill(docName);
  // 标题编辑会触发自动保存；等它落库后再继续
  await waitForDoc(docName, '');
}

/** 在 TipTap 编辑器中按行输入；空行用一次 Enter 产生空段落。 */
async function typeBody(text) {
  const pm = page.locator('.ProseMirror');
  await pm.waitFor({ state: 'visible', timeout: 5000 });
  await pm.click();
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].length > 0) await page.keyboard.type(lines[i], { delay: 6 });
    if (i < lines.length - 1) await page.keyboard.press('Enter');
  }
}

/** 用合成 DragEvent 模拟 HTML5 拖拽（Playwright 鼠标事件不会触发原生 DnD）。 */
async function dragDrop(srcName, targetName, position) {
  await page.evaluate(
    async ({ srcName, targetName, position }) => {
      const findRow = (name) =>
        [...document.querySelectorAll('.tree-row')].find((r) => {
          const l = r.querySelector('.tree-label');
          return l && l.textContent.trim() === name;
        });
      const src = findRow(srcName);
      const tgt = findRow(targetName);
      if (!src || !tgt) throw new Error(`拖拽源/目标未找到: ${srcName} -> ${targetName}`);
      const dt = new DataTransfer();
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const fire = (el, type, clientY) =>
        el.dispatchEvent(
          new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientY, clientX: 140 }),
        );
      // 分步派发并让出事件循环，模拟真实拖拽中 dragstart / 多次 dragover / drop 的时序，
      // 避免在同一个同步栈里连发导致 React/IndexedDB 尚未处理完前一个事件。
      fire(src, 'dragstart', 10);
      await wait(60);
      const r = tgt.getBoundingClientRect();
      const y =
        position === 'before'
          ? r.top + 3
          : position === 'after'
            ? r.bottom - 3
            : r.top + r.height / 2;
      fire(tgt, 'dragover', y);
      await wait(50);
      fire(tgt, 'dragover', y);
      await wait(50);
      fire(tgt, 'drop', y);
      await wait(30);
      fire(src, 'dragend', y);
    },
    { srcName, targetName, position },
  );
}

try {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForSelector('.app');

  // ============ 0. planMove 纯逻辑单元测试（真实模块） ============
  const unit = await page.evaluate(async () => {
    const tree = await import('/src/utils/tree.ts');
    const move = await import('/src/utils/move.ts');
    const mkF = (id, parentId, name, sortOrder) => ({ id, parentId, name, sortOrder, createdAt: 1, updatedAt: 1, revision: 1 });
    const mkD = (id, parentId, title, sortOrder) => ({ id, parentId, title, textContent: '', content: null, sortOrder, createdAt: 1, updatedAt: 1, revision: 1 });
    const out = [];
    const ok = (name, cond, detail = '') => out.push({ name, ok: !!cond, detail });

    // 1) 同级 after 排序：fA(0) d1(1) fB(2)，把 d1 移到 fB 之后 => fA fB d1
    {
      const idx = tree.buildTreeIndex([mkF('fA', null, 'A', 0), mkF('fB', null, 'B', 2)], [mkD('d1', null, 'D1', 1)]);
      const r = move.planMove(idx, 'd1', 'document', { position: 'after', targetId: 'fB' });
      const order = [...r.updates.entries()].sort((a, b) => a[1].sortOrder - b[1].sortOrder).map(([id]) => id);
      ok('单测: 同级 after 排序', r.ok && JSON.stringify(order) === JSON.stringify(['fA', 'fB', 'd1']), order.join(','));
    }
    // 2) 跨父 inside：dA 从 fA 移入 fB
    {
      const idx = tree.buildTreeIndex([mkF('fA', null, 'A', 0), mkF('fB', null, 'B', 1)], [mkD('dA', 'fA', 'DA', 0)]);
      const r = move.planMove(idx, 'dA', 'document', { position: 'inside', targetId: 'fB' });
      const u = r.updates.get('dA');
      ok('单测: 跨父 inside 移动', r.ok && u.parentId === 'fB' && u.sortOrder === 0, JSON.stringify(u));
    }
    // 3) 文件夹拖入自己的子孙文件夹 => 拒绝
    {
      const idx = tree.buildTreeIndex(
        [mkF('fA', null, 'A', 0), mkF('fA1', 'fA', 'A1', 0), mkF('fA2', 'fA1', 'A2', 0)],
        [],
      );
      const r = move.planMove(idx, 'fA', 'folder', { position: 'inside', targetId: 'fA2' });
      ok('单测: 禁止拖入子孙文件夹', !r.ok && /不能移动/.test(r.error || ''), r.error || '');
    }
    // 4) 文件夹拖到子孙文档的 before => 拒绝（会形成循环）
    {
      const idx = tree.buildTreeIndex([mkF('fA', null, 'A', 0), mkF('fA1', 'fA', 'A1', 0)], [mkD('dX', 'fA1', 'DX', 0)]);
      const r = move.planMove(idx, 'fA', 'folder', { position: 'before', targetId: 'dX' });
      ok('单测: 禁止拖到子孙节点旁', !r.ok && /不能移动/.test(r.error || ''), r.error || '');
    }
    // 5) 文档 before 排序
    {
      const idx = tree.buildTreeIndex([mkF('fA', null, 'A', 0)], [mkD('d1', null, 'D1', 1), mkD('d2', null, 'D2', 2)]);
      const r = move.planMove(idx, 'd2', 'document', { position: 'before', targetId: 'd1' });
      const d1 = r.updates.get('d1');
      const d2 = r.updates.get('d2');
      ok('单测: 文档 before 重排', r.ok && d2.sortOrder === 1 && d1.sortOrder === 2, `d2=${d2.sortOrder} d1=${d1.sortOrder}`);
    }
    // 6) 拖到自己 => noop
    {
      const idx = tree.buildTreeIndex([], [mkD('d1', null, 'D1', 0)]);
      const r = move.planMove(idx, 'd1', 'document', { position: 'before', targetId: 'd1' });
      ok('单测: 拖到自己为 noop', !r.ok && r.noop === true);
    }
    // 7) inside 目标是文档 => 拒绝
    {
      const idx = tree.buildTreeIndex([], [mkD('d1', null, 'D1', 0), mkD('d2', null, 'D2', 1)]);
      const r = move.planMove(idx, 'd1', 'document', { position: 'inside', targetId: 'd2' });
      ok('单测: 不能放入文档', !r.ok && /文件夹/.test(r.error || ''), r.error || '');
    }
    return out;
  });
  for (const u of unit) check(u.name, u.ok, u.detail);

  // ============ 1. 搭建目录结构 ============
  await createFolderAt(null, '工作区');
  await createFolderAt('工作区', '项目A');
  await createDocAt('项目A', '需求文档');
  check('创建：工作区/项目A 文件夹与项目A内文档', true);

  // ============ 2. 右侧标题 + 正文编辑，自动保存 ============
  await page.locator('.doc-title-input').fill('需求文档v2');
  const bodyText = '第一行内容\n第二行内容\n\n第四行（空行保留）';
  await typeBody(bodyText);
  await page.waitForSelector('.save-status.saved', { timeout: 6000 });
  const savedDoc = await waitForDoc('需求文档v2', bodyText);
  check('编辑后自动保存（标题+多行正文+空行）', !!savedDoc, `revision=${savedDoc.revision}`);
  const snap1 = await dbSnapshot();
  const savedFull = snap1.docs.find((d) => d.id === savedDoc.id);
  const jsonOk = savedFull.content && savedFull.content.type === 'doc' && Array.isArray(savedFull.content.content);
  check(
    '正文保存为 TipTap JSON 且 textContent 同步',
    jsonOk && savedFull.textContent === bodyText,
    `textContent=${JSON.stringify(savedFull.textContent)}`,
  );
  await page.screenshot({ path: resolve(SHOT_DIR, 'stage2-01-editing.png') });

  // ============ 3. 刷新后内容恢复 ============
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.tree-row');
  // 项目A 应保持展开；若折叠则展开
  await ensureRowVisible('需求文档v2', '项目A');
  await (await rowOf('需求文档v2')).click();
  await page.waitForSelector('.doc-title-input');
  await page.waitForSelector('.ProseMirror', { timeout: 5000 });
  check('刷新后标题恢复', (await page.locator('.doc-title-input').inputValue()) === '需求文档v2');
  await page.waitForFunction(
    () => (document.querySelector('.ProseMirror')?.innerText ?? '').includes('第四行（空行保留）'),
    null,
    { timeout: 5000 },
  );
  const reloadSnap = await dbSnapshot();
  const reloadedDoc = reloadSnap.docs.find((d) => d.title === '需求文档v2');
  check('刷新后正文（含空行）恢复', reloadedDoc?.textContent === bodyText, JSON.stringify(reloadedDoc?.textContent));

  // ============ 4. 快速切换文档：未触发防抖也要在切换前 flush ============
  await page.locator('.toolbar button:has-text("新建文档")').click(); // 顶部新建，落在当前文档父级=项目A
  await page.waitForFunction(
    () => document.querySelector('.doc-title-input')?.value === '无标题文档',
    null,
    { timeout: 5000 },
  );
  await page.locator('.doc-title-input').fill('临时');
  await waitForDoc('临时', '');
  await typeBody('还没等保存的内容');
  // 立刻点击另一篇，不等待 600ms 防抖
  await (await rowOf('需求文档v2')).click();
  await page.waitForFunction(() => document.querySelector('.doc-title-input')?.value === '需求文档v2');
  await (await rowOf('临时')).click();
  await page.waitForFunction(
    () => (document.querySelector('.ProseMirror')?.innerText ?? '').includes('还没等保存的内容'),
    null,
    { timeout: 5000 },
  );
  check('快速切换文档前完成保存（flush）', true);
  await page.waitForSelector('.save-status.saved', { timeout: 6000 });

  // ============ 5. 拖拽同级排序：临时 移到 需求文档v2 之前 ============
  await dragDrop('临时', '需求文档v2', 'before');
  await sleep(500);
  let snap = await dbSnapshot();
  let projA = snap.folders.find((f) => f.name === '项目A');
  let inA = snap.docs.filter((d) => d.parentId === projA.id).sort((a, b) => a.sortOrder - b.sortOrder);
  const dbOrder = inA.map((d) => d.title).join(',');
  const domOrdered = await domBefore('临时', '需求文档v2');
  check('拖拽排序：临时 排到 需求文档v2 前（数据库 sortOrder）', dbOrder === '临时,需求文档v2', inA.map((d) => `${d.title}#${d.sortOrder}`).join(','));
  check('拖拽排序：树中可见顺序同步为 临时在前', domOrdered, 'DOM 行顺序不是 临时→v2');
  await page.screenshot({ path: resolve(SHOT_DIR, 'stage2-02-drag-order.png') });

  // 刷新后顺序保持
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.tree-row');
  await ensureRowVisible('临时', '项目A');
  await sleep(300);
  snap = await dbSnapshot();
  projA = snap.folders.find((f) => f.name === '项目A');
  inA = snap.docs.filter((d) => d.parentId === projA.id).sort((a, b) => a.sortOrder - b.sortOrder);
  const dbOrderAfterReload = inA.map((d) => d.title).join(',');
  const domOrderedAfterReload = await domBefore('临时', '需求文档v2');
  check('刷新后拖拽顺序保持（数据库 sortOrder）', dbOrderAfterReload === '临时,需求文档v2', inA.map((d) => `${d.title}#${d.sortOrder}`).join(','));
  check('刷新后树中可见顺序保持', domOrderedAfterReload, '刷新后 DOM 行顺序不是 临时→v2');

  // ============ 6. 跨文件夹拖拽（inside）：临时 移入 工作区 ============
  await dragDrop('临时', '工作区', 'inside');
  await sleep(500);
  snap = await dbSnapshot();
  const workspace = snap.folders.find((f) => f.name === '工作区');
  const temp = snap.docs.find((d) => d.title === '临时');
  check('拖拽移动：临时 进入 工作区', temp.parentId === workspace.id, `parent=${temp.parentId}`);
  // 工作区展开后应能看到 项目A 与 临时
  await ensureRowVisible('临时', '工作区');

  // ============ 7. 非法拖拽：工作区 拖入其子孙 项目A => 拒绝并提示 ============
  await dragDrop('工作区', '项目A', 'inside');
  await page.waitForSelector('.toast.error', { timeout: 3000 });
  const errToast = await page.locator('.toast.error').first().innerText();
  check('非法拖入子孙被拒绝并提示', /不能移动/.test(errToast), errToast);
  snap = await dbSnapshot();
  const wsAfter = snap.folders.find((f) => f.name === '工作区');
  check('非法移动未改变层级', wsAfter.parentId === null);

  // ============ 8. 重命名文件夹 ============
  // 先打开「更多」菜单截图做视觉验收，再 Esc 关闭走正式流程
  const wsRow = await rowOf('工作区');
  await wsRow.hover();
  await wsRow.locator('button[title="更多操作"]').click();
  await page.locator('.context-menu').waitFor({ state: 'visible' });
  await page.waitForTimeout(250);
  await page.screenshot({ path: resolve(SHOT_DIR, 'stage2-05-context-menu.png') });
  await page.keyboard.press('Escape');
  await page.locator('.context-menu').waitFor({ state: 'detached' });

  await clickRowAction('工作区', '重命名');
  await page.waitForSelector('.tree-rename-input');
  await page.locator('.tree-rename-input').fill('工作区改');
  await page.locator('.tree-rename-input').press('Enter');
  await page.waitForSelector('.tree-label', { hasText: '工作区改' });
  check('文件夹重命名生效', true);

  // ============ 9. 删除文档：先取消，再确认 ============
  await clickRowAction('临时', '删除');
  await page.waitForSelector('.modal-overlay');
  check('删除文档弹出确认框', (await page.locator('.modal-title').innerText()).includes('临时'));
  await page.locator('.modal-actions .btn-ghost').click();
  await page.waitForSelector('.modal-overlay', { state: 'detached' });
  check('取消删除后文档仍在', (await dbSnapshot()).docs.some((d) => d.title === '临时'));

  await clickRowAction('临时', '删除');
  await page.waitForSelector('.modal-overlay');
  await page.locator('.modal-actions .btn-danger').click();
  await page.waitForSelector('.modal-overlay', { state: 'detached' });
  await sleep(400);
  check('确认删除后文档消失', !(await dbSnapshot()).docs.some((d) => d.title === '临时'));

  // ============ 10. 文件夹级联删除（含数量确认） ============
  await createDocAt('项目A', '待删文档');
  await createFolderAt('工作区改', '子B');
  await createDocAt('子B', '深层文档');

  // 用 DB 计算期望级联数量
  snap = await dbSnapshot();
  const ws = snap.folders.find((f) => f.name === '工作区改');
  const countSubtree = (rootId) => {
    let f = 0;
    let d = 0;
    const queue = [rootId];
    const seen = new Set();
    while (queue.length) {
      const cur = queue.shift();
      if (seen.has(cur)) continue;
      seen.add(cur);
      for (const folder of snap.folders.filter((x) => x.parentId === cur)) {
        f += 1;
        queue.push(folder.id);
      }
      d += snap.docs.filter((x) => x.parentId === cur).length;
    }
    return { f, d };
  };
  const expect = countSubtree(ws.id);

  await clickRowAction('工作区改', '删除');
  await page.waitForSelector('.modal-overlay');
  const modalText = await page.locator('.modal-body').innerText();
  check('级联删除确认文案含子文件夹数量', new RegExp(`${expect.f}\\s*个子文件夹`).test(modalText), `期望${expect.f}，文案：${modalText.replace(/\n/g, ' ')}`);
  check('级联删除确认文案含文档数量', new RegExp(`${expect.d}\\s*篇文档`).test(modalText), `期望${expect.d}`);
  await page.waitForSelector('.modal', { state: 'visible' });
  await page.waitForTimeout(350);
  await page.screenshot({ path: resolve(SHOT_DIR, 'stage2-03-delete-confirm.png') });
  await page.locator('.modal-actions .btn-danger').click();
  await page.waitForSelector('.modal-overlay', { state: 'detached' });
  await sleep(500);
  snap = await dbSnapshot();
  check('级联删除后文件夹清空', snap.folders.length === 0, `folders=${snap.folders.length}`);
  check('级联删除后文档清空', snap.docs.length === 0, `docs=${snap.docs.length}`);
  check('级联删除后图片表清空', snap.imageCount === 0);

  // ============ 11. 至少 8 层嵌套（建 9 层） ============
  await createFolderAt(null, 'L1');
  let prev = 'L1';
  for (let i = 2; i <= 9; i++) {
    const name = `L${i}`;
    await createFolderAt(prev, name);
    prev = name;
  }
  snap = await dbSnapshot();
  let node = snap.folders.find((f) => f.name === 'L9');
  let depth = 0;
  const byId = new Map(snap.folders.map((f) => [f.id, f]));
  while (node && node.parentId) {
    depth += 1;
    node = byId.get(node.parentId);
  }
  check('支持 9 层文件夹嵌套（≥8 层要求）', depth === 8, `L9 向上深度=${depth}`);
  await page.screenshot({ path: resolve(SHOT_DIR, 'stage2-04-nested9.png') });

  check('浏览器控制台无 error', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
} catch (err) {
  check('测试流程未抛异常', false, err.stack || String(err));
  await page.screenshot({ path: resolve(SHOT_DIR, 'stage2-error.png'), fullPage: true }).catch(() => {});
} finally {
  await context.close();
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
