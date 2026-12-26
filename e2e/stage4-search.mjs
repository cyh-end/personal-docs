/**
 * 阶段四（1/2）：全文搜索 E2E。
 * 覆盖：标题命中、正文命中（大小写不敏感 + 高亮保留原大小写）、所属目录路径、
 * 命中片段、无结果空态、点击结果打开并展开祖先文件夹、键盘上下选 + 回车、
 * Esc 关闭、清空按钮。
 * 运行：node e2e/stage4-search.mjs（需 dev server 在 5173）
 * 全新临时 context，IndexedDB 为空，可重复运行。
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
  results.push({ name, ok: !!ok });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-first-run', '--no-default-browser-check'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
const page = await context.newPage();

const consoleErrors = [];
page.on('console', (m) => {
  if (m.type() === 'error') {
    const t = m.text();
    if (t.includes('flushSync was called from inside a lifecycle method')) return;
    consoleErrors.push(t);
  }
});
page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));

/** 用真实服务层造多层级数据（搜索能力本身由 UI 验证，创建流程已在阶段二覆盖）。 */
async function seedData() {
  return page.evaluate(async () => {
    const ws = await import('/src/services/workspace.ts');
    const { plainTextToDocJson } = await import('/src/utils/docContent.ts');

    const workspace = await ws.createFolder(null, '工作区');
    const projectA = await ws.createFolder(workspace.id, '项目A');
    const projectB = await ws.createFolder(workspace.id, '项目B');

    const makeDoc = async (parentId, title, body) => {
      const doc = await ws.createDocument(parentId, title);
      await ws.saveDocumentContent(doc.id, {
        title,
        content: plainTextToDocJson(body),
        textContent: body,
      });
      return doc.id;
    };

    await makeDoc(projectA.id, '需求文档v2', '广告排序算法的核心是 eCPM 竞价，预估点击率与转化率共同决定排名。');
    await makeDoc(projectA.id, '素材优化笔记', '点击率低于行业均值时，先排查人群是否过窄、是否存在素材疲劳，再决定是否换素材。');
    await makeDoc(projectB.id, '会议纪要-周五', '讨论了落地页转化率偏低的问题，结论是先修表单字段与加载速度。');
    await makeDoc(null, '欢迎使用 Personal Docs', '这是一个纯前端、数据只保存在当前浏览器的本地文档管理工具。');
    return { workspace: workspace.id, projectA: projectA.id, projectB: projectB.id };
  });
}

async function search(query) {
  const input = page.locator('.search-input');
  await input.fill('');
  await input.fill(query);
  await page.locator('.search-panel').waitFor({ state: 'visible', timeout: 5000 });
  await sleep(120); // 等 React 渲染结果
}

async function resultItems() {
  return page.locator('.search-result').evaluateAll((nodes) =>
    nodes.map((n) => {
      const titleEl = n.querySelector('.search-result-title');
      const titleClone = titleEl?.cloneNode(true);
      titleClone?.querySelector('.search-tag')?.remove();
      return {
        title: (titleClone?.textContent ?? '').trim(),
        path: n.querySelector('.search-result-path')?.textContent?.trim() ?? '',
        snippet: n.querySelector('.search-result-snippet')?.textContent?.trim() ?? '',
        hasTag: !!n.querySelector('.search-tag'),
        hl: Array.from(n.querySelectorAll('.search-hl')).map((h) => h.textContent),
      };
    }),
  );
}

async function closePanel() {
  await page.keyboard.press('Escape');
  await page.locator('.search-panel').waitFor({ state: 'hidden', timeout: 3000 }).catch(() => {});
}

try {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForSelector('.app');
  await seedData();
  // 文件夹默认折叠，根层只渲染「工作区」与根文档「欢迎使用…」
  await page.waitForFunction(() => document.querySelectorAll('.tree-row').length >= 2, null, { timeout: 6000 });
  await page.locator('.tree-label').filter({ hasText: /^欢迎使用 Personal Docs$/ }).first().waitFor({ state: 'visible', timeout: 5000 });
  await sleep(300);
  const sidebarCount = (await page.locator('.sidebar-count').textContent()).trim();
  check('左侧目录徽标显示全部节点数（3 文件夹 + 4 文档 = 7）', sidebarCount === '7', sidebarCount);

  // 1. 标题命中 + 目录路径
  await search('需求文档');
  let items = await resultItems();
  check('标题搜索命中「需求文档v2」', items.some((i) => i.title.includes('需求文档v2')), items.map((i) => i.title).join(' | '));
  const titleHit = items.find((i) => i.title.includes('需求文档v2'));
  check('结果显示所属目录路径（工作区 / 项目A）', titleHit?.path === '工作区 / 项目A', titleHit?.path);
  check('标题命中词高亮', (titleHit?.hl ?? []).some((h) => h.includes('需求文档')), JSON.stringify(titleHit?.hl));
  await page.screenshot({ path: resolve(SHOT_DIR, 'stage4-search-01-title.png') });

  // 2. 正文命中（小写 ecpm 匹配原文 eCPM，高亮保留原大小写）
  await search('ecpm');
  items = await resultItems();
  const ecpmHit = items.find((i) => i.title.includes('需求文档v2'));
  check('正文关键词 eCPM 命中标题不含该词的文档', !!ecpmHit, items.map((i) => i.title).join(' | '));
  check('正文命中显示「正文命中」标记', ecpmHit?.hasTag === true);
  check('命中片段包含上下文且高亮保留原大小写 eCPM', !!ecpmHit?.snippet.includes('eCPM') && (ecpmHit?.hl ?? []).includes('eCPM'), ecpmHit?.snippet);
  await page.screenshot({ path: resolve(SHOT_DIR, 'stage4-search-02-body.png') });

  // 3. 正文独特词「素材疲劳」
  await search('素材疲劳');
  items = await resultItems();
  const matHit = items.find((i) => i.title.includes('素材优化笔记'));
  check('正文「素材疲劳」命中素材优化笔记', !!matHit && matHit.path === '工作区 / 项目A', JSON.stringify(items));

  // 4. 多层目录路径（项目B 也在工作区下）
  await search('落地页');
  items = await resultItems();
  const meetHit = items.find((i) => i.title.includes('会议纪要'));
  check('落地页命中会议纪要且路径为 工作区 / 项目B', !!meetHit && meetHit.path === '工作区 / 项目B', meetHit?.path);

  // 5. 无结果空态
  await search('不存在的关键词zzz');
  await page.locator('.search-empty').waitFor({ state: 'visible', timeout: 4000 });
  const emptyText = await page.locator('.search-empty').textContent();
  check('无结果时显示空态提示', emptyText.includes('不存在的关键词zzz'), emptyText);

  // 6. 点击结果打开，并自动展开折叠的祖先文件夹
  await closePanel();
  const targetTreeLabel = page.locator('.tree-label').filter({ hasText: /^素材优化笔记$/ }).first();
  check('点击前目标文档在折叠树中不可见（用于证明点击结果会自动展开祖先）', !(await targetTreeLabel.isVisible().catch(() => false)));
  await search('素材疲劳');
  await page.locator('.search-result').filter({ hasText: '素材优化笔记' }).click();
  await page.waitForSelector('.doc-title-input');
  await page.waitForFunction(
    () => document.querySelector('.doc-title-input')?.value === '素材优化笔记',
    null,
    { timeout: 6000 },
  );
  const selectedLabel = await page.locator('.tree-row.is-selected .tree-label').first().textContent();
  check('点击结果后右侧打开对应文档', (await page.locator('.doc-title-input').inputValue()) === '素材优化笔记');
  check('左侧树选中该文档', selectedLabel.trim() === '素材优化笔记', selectedLabel);
  // 项目A 应被自动展开，目标行可见
  await targetTreeLabel.waitFor({ state: 'visible', timeout: 5000 });
  check('打开结果后自动展开祖先文件夹（工作区 / 项目A）', true);
  await page.screenshot({ path: resolve(SHOT_DIR, 'stage4-search-03-open.png') });

  // 7. 键盘导航：输入「文档」，读取结果顺序，ArrowDown+Enter 打开第二项
  await search('文档');
  let ordered = await resultItems();
  check('「文档」返回多条结果用于键盘导航', ordered.length >= 2, `count=${ordered.length}`);
  const secondTitle = ordered[1].title;
  await page.keyboard.press('ArrowDown');
  await sleep(80);
  await page.keyboard.press('Enter');
  await page.waitForFunction(
    (t) => document.querySelector('.doc-title-input')?.value === t,
    secondTitle,
    { timeout: 6000 },
  );
  check('键盘 ArrowDown + Enter 打开第二个结果', (await page.locator('.doc-title-input').inputValue()) === secondTitle, `want=${secondTitle}`);

  // 8. Esc 关闭面板
  await search('会议');
  await page.keyboard.press('Escape');
  await page.locator('.search-panel').waitFor({ state: 'hidden', timeout: 3000 });
  check('Esc 关闭搜索结果面板', true);

  // 9. 清空按钮
  await page.locator('.search-input').fill('会议');
  await page.locator('.search-panel').waitFor({ state: 'visible' });
  await page.locator('.search-clear').click();
  await sleep(150);
  check('清空按钮清空输入并关闭面板', (await page.locator('.search-input').inputValue()) === '' && (await page.locator('.search-panel').count()) === 0);

  check('浏览器控制台无未预期 error', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
} catch (err) {
  check('测试脚本未抛出异常', false, err?.stack?.split('\n').slice(0, 4).join(' / ') || String(err));
  await page.screenshot({ path: resolve(SHOT_DIR, 'stage4-search-error.png') }).catch(() => {});
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
