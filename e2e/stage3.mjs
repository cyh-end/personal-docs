/**
 * 阶段三测试：TipTap 富文本 + 图片本地持久化。
 * 运行：node e2e/stage3.mjs（需 dev server 在 5173）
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

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-first-run', '--no-default-browser-check'] });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  locale: 'zh-CN',
  permissions: ['clipboard-read', 'clipboard-write'],
});
const page = await context.newPage();
// TipTap v2 的 ReactNodeView 在 React 18 开发模式挂载图片节点时会内部调用 flushSync，
// 产生一条已知的开发态 warning（React 以 console.error 输出）；生产构建不输出，且不影响功能。
// 这里只精确放行这一条第三方已知警告，其余任何 console.error / pageerror 仍判失败。
const KNOWN_DEV_WARNINGS = ['flushSync was called from inside a lifecycle method'];
const consoleErrors = [];
const knownWarnings = [];
page.on('console', (m) => {
  if (m.type() !== 'error') return;
  const text = m.text();
  if (KNOWN_DEV_WARNINGS.some((w) => text.includes(w))) {
    knownWarnings.push(text.split('\n')[0]);
    return;
  }
  consoleErrors.push(text);
  console.log(`  [console.error] ${text.split('\n')[0]}`);
  for (const f of (m.stackTrace?.slice(0, 6) ?? [])) {
    console.log('      at', f.functionName || '(anon)', (f.url || '').split('/').pop(), f.lineNumber);
  }
});
page.on('pageerror', (e) => {
  consoleErrors.push(`pageerror: ${e.message}`);
  console.log('  [pageerror]', e.stack || e.message);
});

/* ---------------- 辅助 ---------------- */

async function dbState() {
  return page.evaluate(async () => {
    const { db } = await import('/src/db/database.ts');
    const [docs, images] = await Promise.all([db.documents.toArray(), db.images.toArray()]);
    return {
      docs: docs.map((d) => ({ id: d.id, title: d.title, content: d.content, textContent: d.textContent })),
      images: images.map((i) => ({ id: i.id, documentId: i.documentId, size: i.size, mimeType: i.mimeType })),
    };
  });
}

async function waitFor(predicate, { timeout = 9000, label = '' } = {}) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    last = await predicate();
    if (last) return last;
    await sleep(150);
  }
  throw new Error(`waitFor 超时：${label}；last=${JSON.stringify(last)}`);
}

const pm = page.locator('.ProseMirror');
const tool = (prefix) => page.locator(`.editor-toolbar .tool-btn[aria-label^="${prefix}"]`).first();

async function createDoc(title) {
  const beforeIds = new Set((await dbState()).docs.map((d) => d.id));
  await page.locator('.toolbar button:has-text("新建文档")').click();
  // 等新文档真正创建落库，避免在旧编辑器上抢跑 fill
  const newId = await waitFor(async () => {
    const s = await dbState();
    return s.docs.find((d) => !beforeIds.has(d.id))?.id ?? null;
  }, { label: '新文档创建落库' });
  // 等编辑区切换到新文档（标题框回到默认标题），再填写
  await page.waitForFunction(
    () => {
      const inp = document.querySelector('.doc-title-input');
      return !!inp && !!document.querySelector('.ProseMirror') && inp.value === '无标题文档';
    },
    null,
    { timeout: 8000 },
  );
  await page.locator('.doc-title-input').fill(title);
  await waitFor(
    async () => (await dbState()).docs.find((d) => d.id === newId && d.title === title),
    { label: `文档 ${title} 标题落库` },
  );
  await sleep(150);
  return newId;
}

/** 把光标折叠到编辑器内容末尾（跨平台，不依赖 Home/End 键映射）。 */
async function caretToEnd() {
  await page.evaluate(() => {
    const el = document.querySelector('.ProseMirror');
    el.focus();
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  });
  await sleep(60);
}

async function typeLine(text) {
  await caretToEnd();
  if (text) await page.keyboard.type(text, { delay: 8 });
}

async function rowOf(name) {
  const label = page.locator('.tree-label').filter({ hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }).first();
  await label.waitFor({ timeout: 5000 });
  return label.locator('xpath=..');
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

/** 在浏览器内生成一张彩色 PNG（360x200），返回 dataURL 与 Node Buffer。 */
async function makePng() {
  const dataUrl = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 360;
    c.height = 200;
    const x = c.getContext('2d');
    const g = x.createLinearGradient(0, 0, 360, 200);
    g.addColorStop(0, '#3370ff');
    g.addColorStop(1, '#34a853');
    x.fillStyle = g;
    x.fillRect(0, 0, 360, 200);
    x.fillStyle = '#ffffff';
    x.font = 'bold 30px sans-serif';
    x.textAlign = 'center';
    x.fillText('Personal Docs', 180, 108);
    return c.toDataURL('image/png');
  });
  return { dataUrl, buffer: Buffer.from(dataUrl.split(',')[1], 'base64') };
}

const PASTE_KEY = process.platform === 'darwin' ? 'Meta+v' : 'Control+v';

/** 真实剪贴板粘贴图片（ClipboardItem image/png + 系统粘贴快捷键），最接近用户操作。 */
async function pasteImage(dataUrl) {
  await page.evaluate(async (dataUrl) => {
    const blob = await (await fetch(dataUrl)).blob();
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
  }, dataUrl);
  await caretToEnd();
  await page.keyboard.press(PASTE_KEY);
}

async function pasteHtml(html) {
  await page.evaluate(async (html) => {
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([html.replace(/<[^>]+>/g, '')], { type: 'text/plain' }),
      }),
    ]);
  }, html);
  await caretToEnd();
  await page.keyboard.press(PASTE_KEY);
}

async function dropImage(dataUrl, name = 'dropped.png') {
  const box = await pm.boundingBox();
  await page.evaluate(
    async ({ dataUrl, name, x, y }) => {
      const blob = await (await fetch(dataUrl)).blob();
      const file = new File([blob], name, { type: 'image/png' });
      const dt = new DataTransfer();
      dt.items.add(file);
      document.querySelector('.ProseMirror').dispatchEvent(
        new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }),
      );
    },
    { dataUrl, name, x: box.x + box.width / 2, y: box.y + 90 },
  );
}

try {
  await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForSelector('.app');

  /* ================= 文档 A：块级格式 + 网页粘贴 + 撤销重做 ================= */
  await createDoc('排版测试');

  // 标题 H1/H2/H3
  await typeLine('一级标题');
  await tool('一级标题').click();
  await page.keyboard.press('Enter');
  await typeLine('二级标题');
  await tool('二级标题').click();
  await page.keyboard.press('Enter');
  await typeLine('三级标题');
  await tool('三级标题').click();
  check('H1/H2/H3 标题生效',
    (await pm.locator('h1', { hasText: '一级标题' }).count()) === 1 &&
    (await pm.locator('h2', { hasText: '二级标题' }).count()) === 1 &&
    (await pm.locator('h3', { hasText: '三级标题' }).count()) === 1);

  // 无序列表
  await page.keyboard.press('Enter');
  await typeLine('无序项一');
  await tool('无序列表').click();
  await page.keyboard.press('Enter');
  await typeLine('无序项二');
  check('无序列表两项', (await pm.locator('ul li', { hasText: '无序项' }).count()) >= 2);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter'); // 空 li 再回车退出列表

  // 有序列表
  await typeLine('有序项一');
  await tool('有序列表').click();
  await page.keyboard.press('Enter');
  await typeLine('有序项二');
  check('有序列表两项', (await pm.locator('ol li', { hasText: '有序项' }).count()) >= 2);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');

  // 分割线
  await tool('分割线').click();
  check('分割线插入', (await pm.locator('hr').count()) >= 1);

  // 引用
  await typeLine('这是一段引用内容');
  await tool('引用').click();
  check('引用块生效', (await pm.locator('blockquote', { hasText: '这是一段引用内容' }).count()) === 1);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');

  // 撤销 / 重做（连续输入合并为一个 history group，最多撤销 5 次兜底）
  await typeLine('撤销测试文字');
  let undone = 0;
  while ((await pm.innerText()).includes('撤销测试文字') && undone < 5) {
    await tool('撤销').click();
    await sleep(160);
    undone += 1;
  }
  check('撤销可回退输入', !(await pm.innerText()).includes('撤销测试文字'), `撤销次数=${undone}`);
  for (let i = 0; i < undone; i++) {
    await tool('重做').click();
    await sleep(140);
  }
  await page.waitForFunction(() => document.querySelector('.ProseMirror')?.innerText.includes('撤销测试文字'), null, { timeout: 5000 });
  check('重做可恢复输入', true);

  // 自动保存 + textContent 可用于搜索（排版文档）
  await waitFor(async () => {
    const s = await dbState();
    const doc = s.docs.find((d) => d.title === '排版测试');
    return doc && doc.textContent.includes('一级标题') && doc.textContent.includes('有序项二') && doc.textContent.includes('引用内容');
  }, { label: '排版测试 textContent 落库' });
  await sleep(400);
  await page.screenshot({ path: resolve(SHOT_DIR, 'stage3-01-rich-text.png') });

  // 独立干净文档粘贴网页富文本，避免与已有块合并
  await createDoc('网页粘贴');
  await pasteHtml(
    '<h2>网页小标题</h2><p>这是<strong>加粗</strong>和<a href="https://web.example">网页链接</a></p><ul><li>网页列表一</li><li>网页列表二</li></ul>',
  );
  await pm.locator('h2', { hasText: '网页小标题' }).waitFor({ timeout: 6000 });
  check(
    '粘贴网页保留标题/加粗/链接/列表',
    (await pm.locator('h2', { hasText: '网页小标题' }).count()) === 1 &&
    (await pm.locator('strong', { hasText: '加粗' }).count()) >= 1 &&
    (await pm.locator('a[href^="https://web.example"]').count()) === 1 &&
    (await pm.locator('li', { hasText: '网页列表一' }).count()) === 1,
  );
  await waitFor(async () => {
    const s = await dbState();
    const doc = s.docs.find((d) => d.title === '网页粘贴');
    return doc && doc.textContent.includes('网页小标题') && doc.textContent.includes('网页列表一');
  }, { label: '网页粘贴 textContent 落库' });

  /* ================= 文档 B：行内格式 + 链接 + 图片 ================= */
  await createDoc('行内与图片');

  // 粗 / 斜 / 删除线（选中整行后连续施加）
  await typeLine('加粗斜体删除线');
  await caretToEnd();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await tool('加粗').click();
  await tool('斜体').click();
  await tool('删除线').click();
  await sleep(200);
  check(
    '粗体/斜体/删除线生效',
    (await pm.locator('strong', { hasText: '加粗斜体删除线' }).count()) === 1 &&
    (await pm.locator('em', { hasText: '加粗斜体删除线' }).count()) === 1 &&
    (await pm.locator('s, del', { hasText: '加粗斜体删除线' }).count()) >= 1,
  );

  // 超链接
  await caretToEnd();
  await page.keyboard.press('Enter');
  await typeLine('示例链接');
  await caretToEnd();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await tool('插入链接').click();
  const linkBar = page.locator('.link-bar');
  await linkBar.waitFor({ state: 'visible', timeout: 5000 });
  await page.locator('.link-input').fill('https://example.com');
  await linkBar.getByRole('button', { name: '应用' }).click();
  const link = pm.locator('a[href="https://example.com"]').first();
  await link.waitFor({ timeout: 5000 });
  const target = await link.getAttribute('target');
  const rel = await link.getAttribute('rel');
  check('超链接插入且默认新标签打开', target === '_blank' && /noopener/.test(rel || ''), `target=${target} rel=${rel}`);

  // 链接条「打开」按钮真实点击 → 新标签页
  await tool('插入链接').click();
  await linkBar.waitFor({ state: 'visible', timeout: 5000 });
  const popupPromise = context.waitForEvent('page', { timeout: 8000 });
  await linkBar.getByRole('button', { name: /打开/ }).click();
  const popup = await popupPromise;
  await popup.waitForLoadState('domcontentloaded').catch(() => {});
  check('链接可在新标签页打开', popup.url().includes('example.com'), popup.url());
  await popup.close();
  await linkBar.getByRole('button', { name: '取消' }).click().catch(() => {});
  await sleep(400);
  await page.screenshot({ path: resolve(SHOT_DIR, 'stage3-02-inline-link.png') });

  // 图片：工具栏选择文件上传（真实 PNG，经 canvas 生成）
  const png = await makePng();
  await page.locator('input.hidden-file-input').setInputFiles({
    name: 'sample.png',
    mimeType: 'image/png',
    buffer: png.buffer,
  });
  await page.waitForFunction(
    () => {
      const img = document.querySelector('.doc-image-frame img');
      return img && img.complete && img.naturalWidth > 0;
    },
    null,
    { timeout: 10000 },
  );
  await waitFor(async () => (await dbState()).images.length === 1, { label: '第一张图片落库' });
  let state = await dbState();
  const img1 = state.images[0];
  // 图片 Blob 先落库，文档引用在插入后立即 flush（或防抖）写入，需等待引用可见再断言
  await waitFor(async () => {
    const s = await dbState();
    const d = s.docs.find((x) => x.title === '行内与图片');
    return !!d?.content && JSON.stringify(d.content).includes(img1.id);
  }, { label: '第一张图片引用写入文档' });
  state = await dbState();
  const docB = state.docs.find((d) => d.title === '行内与图片');
  const contentJson = JSON.stringify(docB.content);
  check(
    '图片以 Blob 存 images 表、正文只引用 imageId',
    img1.size > 0 && contentJson.includes(img1.id) && !/data:image\/[^;]+;base64,/.test(contentJson),
    `size=${img1.size} mime=${img1.mimeType}`,
  );

  // 粘贴图片
  await pasteImage(png.dataUrl, 'pasted.png');
  await waitFor(async () => (await dbState()).images.length === 2, { label: '粘贴图片落库' });
  check('粘贴图片插入第二个节点', (await pm.locator('.doc-image-node').count()) === 2);

  // 拖拽图片
  await dropImage(png.dataUrl, 'dropped.png');
  await waitFor(async () => (await dbState()).images.length === 3, { label: '拖拽图片落库' });
  check('拖拽图片插入第三个节点', (await pm.locator('.doc-image-node').count()) === 3);

  // 删除第二张图片节点 → 保存事务对账清理孤儿图片
  const frames = pm.locator('.doc-image-frame');
  await frames.nth(1).hover();
  await frames.nth(1).locator('.doc-image-remove').click();
  await waitFor(async () => (await dbState()).images.length === 2, { label: '删除图片后对账清理' });
  state = await dbState();
  const docB2 = state.docs.find((d) => d.title === '行内与图片');
  const referenced = new Set();
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.type === 'image' && n.attrs?.imageId) referenced.add(n.attrs.imageId);
    if (Array.isArray(n.content)) n.content.forEach(walk);
  };
  walk(docB2.content);
  const storedIds = state.images.map((i) => i.id).sort();
  const refIds = [...referenced].sort();
  check('删除图片后 Blob 与正文引用一致（无孤儿/无悬空）',
    storedIds.length === 2 && JSON.stringify(storedIds) === JSON.stringify(refIds),
    `stored=${storedIds.length} referenced=${refIds.length}`);

  // 刷新：图片 Blob 从 IndexedDB 重新加载并显示（ObjectURL 重建）
  await page.reload({ waitUntil: 'networkidle' });
  await pm.waitFor({ state: 'visible', timeout: 8000 });
  await page.waitForFunction(
    () => {
      const imgs = [...document.querySelectorAll('.doc-image-frame img')];
      return imgs.length === 2 && imgs.every((i) => i.complete && i.naturalWidth > 0);
    },
    null,
    { timeout: 12000 },
  );
  state = await dbState();
  check('刷新后图片仍持久化且正常显示', state.images.length === 2 && (await pm.locator('.doc-image-node').count()) === 2);
  await sleep(400);
  await page.screenshot({ path: resolve(SHOT_DIR, 'stage3-03-image.png') });

  // 删除含图文档 → 图片级联删除
  await clickRowAction('行内与图片', '删除');
  await page.waitForSelector('.modal-overlay');
  await page.locator('.modal-actions .btn-danger').click();
  await page.waitForSelector('.modal-overlay', { state: 'detached' });
  await waitFor(async () => (await dbState()).images.length === 0, { label: '删文档后图片级联清空' });
  state = await dbState();
  check('删除文档后图片级联清理',
    state.images.length === 0 && !state.docs.some((d) => d.title === '行内与图片'),
    `images=${state.images.length}`);

  // 回归：一次选择多张图片必须全部插入（atom 节点连续 insertContent 曾因 NodeSelection 互相替换）
  await createDoc('多图批量');
  const batchFiles = [1, 2, 3].map((i) => ({
    name: `batch-${i}.png`,
    mimeType: 'image/png',
    buffer: png.buffer,
  }));
  await page.locator('input.hidden-file-input').setInputFiles(batchFiles);
  await waitFor(async () => (await dbState()).images.length === 3, { label: '批量 3 图落库' });
  await page.waitForFunction(
    () => {
      const imgs = [...document.querySelectorAll('.doc-image-frame img')];
      return imgs.length === 3 && imgs.every((i) => i.complete && i.naturalWidth > 0);
    },
    null,
    { timeout: 10000 },
  );
  check('一次选择多张图片全部插入并显示', (await pm.locator('.doc-image-node').count()) === 3);
  await clickRowAction('多图批量', '删除');
  await page.waitForSelector('.modal-overlay');
  await page.locator('.modal-actions .btn-danger').click();
  await page.waitForSelector('.modal-overlay', { state: 'detached' });
  await waitFor(async () => (await dbState()).images.length === 0, { label: '批量文档删除后图片清空' });
  check('批量文档删除后图片级联清理', (await dbState()).images.length === 0);

  check('浏览器控制台无未预期 error', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
  if (knownWarnings.length) {
    console.log(`  ℹ️ 已放行 ${knownWarnings.length} 条已知开发态警告（TipTap ReactNodeView + React18，生产构建不输出）`);
  }
} catch (err) {
  check('测试流程未抛异常', false, err.stack || String(err));
  await page.screenshot({ path: resolve(SHOT_DIR, 'stage3-error.png'), fullPage: true }).catch(() => {});
} finally {
  await context.close();
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
