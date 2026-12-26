/**
 * 阶段五性能基线：1000 篇文档 + 10 个文件夹（每夹 100 篇）。
 * 测量：文件夹展开、文档切换、搜索（高频/稀有词）、连续输入 + 自动保存期间的长任务，
 * 以及每次保存触发的 documents 全表读取与 buildTreeIndex 成本。
 *
 * 运行：npm run perf（需 dev server 在 5173）。
 * 阈值为宽松回归基线（headless 与真实浏览器有差异），超阈值会标 ❌ 提示优化。
 */
import { chromium } from '@playwright/test';

const BASE = process.env.BASE_URL || 'http://localhost:5173/';
const FOLDER_COUNT = 10;
const DOCS_PER_FOLDER = 100;
const TOTAL = FOLDER_COUNT * DOCS_PER_FOLDER;

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? '✅' : '⚠️ '} ${name}${detail ? ` — ${detail}` : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (arr) => {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-first-run'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
const page = await context.newPage();
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error' && !m.text().includes('flushSync was called')) errors.push(m.text().split('\n')[0]);
});
page.on('pageerror', (e) => errors.push(e.message));

try {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForSelector('.app');

  /* ---------- 造数：10 文件夹 × 100 文档，约 600 字/篇，前 20 篇含高频词 ---------- */
  const seedMs = await page.evaluate(async ({ FOLDER_COUNT, DOCS_PER_FOLDER }) => {
    const t0 = performance.now();
    const { db } = await import('/src/db/database.ts');
    const { uid } = await import('/src/utils/format.ts');
    const now = Date.now();
    const folders = [];
    for (let f = 0; f < FOLDER_COUNT; f += 1) {
      folders.push({
        id: uid(), parentId: null, name: `性能文件夹${String(f + 1).padStart(2, '0')}`,
        sortOrder: f, createdAt: now - 100000 + f, updatedAt: now - 100000 + f, revision: 1,
      });
    }
    await db.folders.bulkAdd(folders);

    const docs = [];
    const filler = '这是用于性能测试的正文内容，包含广告投放、素材、点击率、转化率、落地页与人群等常见词汇。';
    for (let f = 0; f < FOLDER_COUNT; f += 1) {
      for (let i = 0; i < DOCS_PER_FOLDER; i += 1) {
        const hot = i < 20; // 每个文件夹前 20 篇含「性能测试词」，共 200 篇命中
        const body = (hot ? '性能测试词 命中。' : '') + filler.repeat(12);
        docs.push({
          id: uid(),
          parentId: folders[f].id,
          title: `文档-${String(f + 1).padStart(2, '0')}-${String(i).padStart(3, '0')}`,
          content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: body }] }] },
          textContent: body,
          sortOrder: i,
          createdAt: now - 90000 + f * 1000 + i,
          updatedAt: now - 90000 + f * 1000 + i,
          revision: 1,
        });
      }
    }
    for (let i = 0; i < docs.length; i += 250) await db.documents.bulkAdd(docs.slice(i, i + 250));
    return Math.round(performance.now() - t0);
  }, { FOLDER_COUNT, DOCS_PER_FOLDER });
  console.log(`造数完成：${TOTAL} 篇文档，耗时 ${seedMs}ms`);
  await page.waitForFunction((n) => document.querySelectorAll('.tree-row.is-folder').length === n, FOLDER_COUNT, { timeout: 10000 });
  await sleep(400);

  /* ---------- 1. 展开含 100 篇文档的文件夹 ---------- */
  const expandMs = await page.evaluate(async () => {
    const t0 = performance.now();
    const row = [...document.querySelectorAll('.tree-row.is-folder')].find((r) => r.textContent.includes('性能文件夹01'));
    row.click();
    await new Promise((res) => {
      const tick = () => {
        if (document.querySelectorAll('.tree-row.is-doc').length >= 100) res();
        else requestAnimationFrame(tick);
      };
      tick();
    });
    return Math.round(performance.now() - t0);
  });
  check('展开含 100 篇文档的文件夹 < 500ms', expandMs < 500, `${expandMs}ms`);

  /* ---------- 2. 文档切换（5 个取样点，含编辑器挂载） ---------- */
  const switchSamples = [];
  for (const i of [0, 24, 49, 74, 99]) {
    const title = `文档-01-${String(i).padStart(3, '0')}`;
    const t0 = Date.now();
    await page.locator('.tree-label', { hasText: new RegExp(`^${title}$`) }).first().click();
    await page.waitForFunction((t) => document.querySelector('.doc-title-input')?.value === t, title, { timeout: 8000 });
    switchSamples.push(Date.now() - t0);
  }
  const switchMed = Math.round(median(switchSamples));
  check('文档切换中位数 < 300ms（含编辑器挂载）', switchMed < 300, `median=${switchMed}ms, samples=${switchSamples.join('/')}`);

  /* ---------- 3. 搜索：高频词（命中 200，截断 50）与稀有词 ---------- */
  async function searchTiming(word) {
    const t0 = Date.now();
    await page.locator('.search-input').fill('');
    await page.locator('.search-input').fill(word);
    await page.waitForFunction(
      (w) => {
        const n = document.querySelectorAll('.search-result').length;
        if (w === '性能测试词') return n === 50;
        return n >= 1 && document.querySelector('.search-empty') === null;
      },
      word,
      { timeout: 8000 },
    );
    return Date.now() - t0;
  }
  const hotSamples = [];
  for (let k = 0; k < 3; k += 1) hotSamples.push(await searchTiming('性能测试词'));
  const hotMed = Math.round(median(hotSamples));
  check('高频搜索（渲染 50 条）中位数 < 250ms', hotMed < 250, `median=${hotMed}ms, samples=${hotSamples.join('/')}`);
  const rareMs = await searchTiming('文档-01-050');
  check('稀有标题搜索 < 200ms', rareMs < 200, `${rareMs}ms`);
  await page.keyboard.press('Escape');

  /* ---------- 4. 连续输入 + 自动保存长任务 ---------- */
  await page.locator('.tree-label', { hasText: /^文档-01-050$/ }).first().click();
  await page.waitForFunction(() => document.querySelector('.doc-title-input')?.value === '文档-01-050');
  await sleep(300);
  await page.evaluate(() => {
    window.__lt = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) window.__lt.push(Math.round(e.duration));
    }).observe({ entryTypes: ['longtask'] });
  });
  await page.locator('.ProseMirror').click();
  await page.keyboard.type('这是性能测试追加的一段文字，用于观察连续输入与自动保存。', { delay: 12 });
  await sleep(1800); // 越过 600ms 防抖，触发保存 + 全表刷新 + 树重渲染
  const longTasks = await page.evaluate(() => window.__lt);
  const ltOver50 = longTasks.filter((d) => d > 50);
  const ltMax = longTasks.length ? Math.max(...longTasks) : 0;
  check('输入+自动保存期间无 >200ms 长任务', ltMax < 200, `longtasks>50ms=[${ltOver50.join(',')}] max=${ltMax}ms`);
  check('输入+自动保存期间 >50ms 长任务不超过 3 个', ltOver50.length <= 3, `count=${ltOver50.length}, all=[${longTasks.join(',')}]`);

  const saved = await page.evaluate(async () => {
    const { db } = await import('/src/db/database.ts');
    const d = await db.documents.filter((x) => x.title === '文档-01-050').first();
    return { count: await db.documents.count(), hasAppend: (d?.textContent ?? '').includes('性能测试追加') };
  });
  check('大数据量下自动保存仍成功（1000 篇不丢、追加内容落库）', saved.count === TOTAL && saved.hasAppend, JSON.stringify(saved));

  /* ---------- 5. 数据层成本：全表读取 + 索引构建（每次保存都会发生） ---------- */
  const costs = await page.evaluate(async () => {
    const { db } = await import('/src/db/database.ts');
    const { buildTreeIndex } = await import('/src/utils/tree.ts');
    const rounds = [];
    let jsonKB = 0;
    for (let r = 0; r < 3; r += 1) {
      const t0 = performance.now();
      const all = await db.documents.toArray();
      const t1 = performance.now();
      const folders = await db.folders.toArray();
      const idx = buildTreeIndex(folders, all);
      const t2 = performance.now();
      if (r === 2) jsonKB = Math.round(JSON.stringify(all).length / 1024);
      rounds.push({ read: +(t1 - t0).toFixed(1), build: +(t2 - t1).toFixed(1), docs: idx.docById.size });
    }
    return { rounds, jsonKB };
  });
  console.log('数据层成本（3 轮，ms）：', JSON.stringify(costs.rounds), `正文 JSON 约 ${costs.jsonKB}KB`);
  const last = costs.rounds[2];
  check('documents 全表读取 < 120ms（1000 篇）', last.read < 120, `${last.read}ms`);
  check('buildTreeIndex < 30ms（1000 篇）', last.build < 30, `${last.build}ms`);

  check('性能测试期间控制台无未预期 error', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (err) {
  check('性能脚本未抛出异常', false, err?.stack?.split('\n').slice(0, 5).join(' / ') || String(err));
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed（⚠️ 为性能阈值告警，需结合数据判断）`);
process.exit(failed.length ? 1 : 0);
