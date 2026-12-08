// 局部回片复核 · 浏览器验收脚本
// 用 Chromium 冷开 dist/ 发布版，在 360 与 760 CSS 像素视口中逐项核对题面要求。
// 运行：node verify/accept.mjs <baseURL>   （baseURL 由 `python3 lab.py dist` 输出）
import { createRequire } from 'module';
import { createHash } from 'crypto';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const require = createRequire('/opt/node-22/lib/node_modules/');
const { chromium } = require('playwright');

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const SHOTS = join(HERE, 'shots');
rmSync(SHOTS, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });

const BASE = process.argv[2];
if (!BASE) { console.error('usage: node verify/accept.mjs <baseURL>'); process.exit(2); }

// 题面给定的事实
const SRC = [120, 152, 168];          // source.png 整幅纯色
const PATCH = [184, 94, 58];          // patch.png 整幅纯色
const RECT = { x: 140, y: 70, w: 120, h: 100 };
const BUDGET = 40000;                 // 三次切换写入预览画布的目标像素上限
const INSIDE = [[140, 70], [259, 169], [200, 120], [140, 169], [259, 70]];
const OUTSIDE = [[0, 0], [139, 120], [260, 120], [200, 69], [200, 170], [399, 239]];

const results = { base: BASE, startedAt: new Date().toISOString(), scenarios: [], viewports: {} };
let failures = 0;
function check(name, ok, detail) {
  results.scenarios.push({ name, ok, detail: detail ?? '' });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  —  ' + detail : ''}`);
  if (!ok) failures++;
}

// 在页面里读预览画布指定像素的 RGB
async function readPixels(page, points) {
  return page.evaluate(pts => {
    const ctx = document.getElementById('view').getContext('2d');
    return pts.map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data.slice(0, 3)));
  }, points);
}
const eq = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
async function expectPixels(page, points, color, what, tag) {
  const got = await readPixels(page, points);
  const bad = got.map((g, i) => ({ g, p: points[i] })).filter(o => !eq(o.g, color));
  check(`${tag} ${what}`, bad.length === 0,
    bad.length ? `不符: ${bad.map(o => `(${o.p[0]},${o.p[1]})=${o.g}`).join(' ')}` : `${points.length} 点均为 [${color}]`);
}

const browser = await chromium.launch();

for (const VW of [360, 760]) {
  const tag = `[${VW}px]`;
  const vp = { width: VW, height: 640 };
  const context = await browser.newContext({ viewport: vp, acceptDownloads: true });
  // 独立实测：包装 drawImage，记录每次调用的目标画布与目标矩形面积（重复写入逐次计入）
  await context.addInitScript(() => {
    window.__actualWrites = [];
    const orig = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (...args) {
      let dw, dh;
      if (args.length === 3) { dw = args[0].width; dh = args[0].height; }
      else if (args.length === 5) { dw = args[3]; dh = args[4]; }
      else { dw = args[7]; dh = args[8]; }
      window.__actualWrites.push({ canvas: this.canvas.id || '(offscreen)', px: dw * dh });
      return orig.apply(this, args);
    };
  });
  const page = await context.newPage();
  const m = {};
  await page.goto(BASE, { waitUntil: 'load' });

  // 源图绘制就绪（预算起点）
  await page.waitForFunction(() => document.getElementById('preview').dataset.ready === 'yes');
  m.readyMark = await page.evaluate(() => window.__actualWrites.length);
  m.cssCanvasWidth = await page.evaluate(() => document.getElementById('view').clientWidth);
  check(`${tag} 源图绘制就绪`, true, `预览画布 CSS 宽 ${m.cssCanvasWidth}px（位图恒为 400×240）`);
  await expectPixels(page, INSIDE.concat(OUTSIDE), SRC, '就绪时为纯源图', tag);

  // 先拒绝两份不合格回片（点击后等待异步校验落文，再读结果）
  await page.click('#old');
  await page.waitForFunction(() => document.getElementById('result').textContent.includes('S0'));
  const rejOld = await page.locator('#result').textContent();
  check(`${tag} 旧源回片被拒绝`, rejOld.includes('拒绝') && rejOld.includes('S0'), rejOld.trim());
  await page.click('#bad');
  await page.waitForFunction(() => document.getElementById('result').textContent.includes('119×100'));
  const rejBad = await page.locator('#result').textContent();
  check(`${tag} 错尺寸回片被拒绝`, rejBad.includes('拒绝') && rejBad.includes('119×100'), rejBad.trim());
  const writesAfterReject = await page.evaluate(() => window.__review.writes.length);
  check(`${tag} 拒绝不产生预览写入`, writesAfterReject === 0, `切换记录 ${writesAfterReject} 条`);
  await expectPixels(page, INSIDE, SRC, '拒绝后委托区仍为源图', tag);

  // 接收正确的 120×100 回片
  await page.click('#valid');
  await page.waitForFunction(() => document.getElementById('result').textContent.includes('待复核'));
  const accepted = await page.locator('#result').textContent();
  check(`${tag} 当前回片被接收`, accepted.includes('待复核'), accepted.trim());
  const kept = await page.evaluate(() => window.__review.kept);
  m.kept = kept;
  check(`${tag} 记录浏览时保留的预览图面`,
    kept.length === 3 && kept[0].includes('400×240') && kept[1].includes('120×100') && kept[2].includes('120×100'),
    kept.join('；'));

  // 按 原样(初始)、回片、原样、回片 顺序三次切换
  await page.click('#after');
  await expectPixels(page, INSIDE, PATCH, '切换1→回片：委托矩形为回片像素', tag);
  await expectPixels(page, OUTSIDE, SRC, '切换1→回片：框外像素保持源图', tag);
  await page.screenshot({ path: join(SHOTS, `${VW}-1-after.png`) });

  await page.click('#before');
  await expectPixels(page, INSIDE.concat(OUTSIDE), SRC, '切换2→原样：整幅恢复源图', tag);

  await page.click('#after');
  await expectPixels(page, INSIDE, PATCH, '切换3→回片：委托矩形再次为回片像素', tag);
  await expectPixels(page, OUTSIDE, SRC, '切换3→回片：框外像素仍保持源图', tag);
  await page.screenshot({ path: join(SHOTS, `${VW}-2-after-again.png`) });

  // 应用记录的每次切换实际写入
  const review = await page.evaluate(() => ({ writes: window.__review.writes, budget: window.__review.budget }));
  m.appWrites = review.writes;
  m.appTotal = review.writes.reduce((s, w) => s + w.pixels, 0);
  check(`${tag} 应用记录三次切换各写入 12,000 像素`,
    review.writes.length === 3 && review.writes.every(w => w.pixels === 12000),
    JSON.stringify(review.writes));
  check(`${tag} 三次切换累计写入 ≤ ${BUDGET.toLocaleString()}`, m.appTotal <= BUDGET,
    `累计 ${m.appTotal.toLocaleString()} 像素（预算 ${BUDGET.toLocaleString()}）`);

  // 独立实测：drawImage 拦截统计源图就绪后对预览画布的实际写入
  const actual = await page.evaluate(mark => window.__actualWrites.slice(mark).filter(w => w.canvas === 'view'), m.readyMark);
  m.measuredToPreview = actual;
  m.measuredTotal = actual.reduce((s, w) => s + w.px, 0);
  check(`${tag} 实测对预览画布写入 3 次 × 12,000`,
    actual.length === 3 && actual.every(w => w.px === 12000),
    `实测 ${actual.length} 次，累计 ${m.measuredTotal.toLocaleString()} 像素`);
  check(`${tag} 实测累计 ≤ ${BUDGET.toLocaleString()}（重复写入已计入）`, m.measuredTotal <= BUDGET,
    `${m.measuredTotal.toLocaleString()} ≤ ${BUDGET.toLocaleString()}`);

  // 摄影师确认并下载合成校样
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#confirm'),
  ]);
  m.downloadName = download.suggestedFilename();
  check(`${tag} 下载文件名为 S1-review.png`, m.downloadName === 'S1-review.png', m.downloadName);
  const saveTo = join(SHOTS, `${VW}-S1-review.png`);
  await download.saveAs(saveTo);
  m.downloadSha256 = createHash('sha256').update(readFileSync(saveTo)).digest('hex');

  // 核对下载校样：尺寸、放置位置、框外像素
  const b64 = readFileSync(saveTo).toString('base64');
  const probe = await page.evaluate(async ({ b64, inside, outside }) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + b64;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const x = c.getContext('2d');
    x.drawImage(img, 0, 0);
    const px = pts => pts.map(([a, b]) => Array.from(x.getImageData(a, b, 1, 1).data.slice(0, 3)));
    return { w: img.naturalWidth, h: img.naturalHeight, inside: px(inside), outside: px(outside) };
  }, { b64, inside: INSIDE, outside: OUTSIDE });
  check(`${tag} 校样尺寸 400×240`, probe.w === 400 && probe.h === 240, `${probe.w}×${probe.h}`);
  check(`${tag} 校样放置位置 (140,70) 起为回片`, probe.inside.every(g => eq(g, PATCH)),
    probe.inside.every(g => eq(g, PATCH)) ? `${INSIDE.length} 点均为回片色` : JSON.stringify(probe.inside));
  check(`${tag} 校样框外像素为源图`, probe.outside.every(g => eq(g, SRC)),
    probe.outside.every(g => eq(g, SRC)) ? `${OUTSIDE.length} 点均为源图色` : JSON.stringify(probe.outside));

  // 状态保留"待客户批准"；确认合成不占用切换预算
  const state = (await page.locator('#state').textContent()).trim();
  check(`${tag} 状态保留待客户批准`, state === '待客户批准', state);
  const afterConfirm = await page.evaluate(mark => {
    const rest = window.__actualWrites.slice(mark);
    return {
      switchWrites: window.__review.writes.length,
      switchTotal: window.__review.writes.reduce((s, w) => s + w.pixels, 0),
      toPreview: rest.filter(w => w.canvas === 'view').length,
      offscreen: rest.filter(w => w.canvas !== 'view').reduce((s, w) => s + w.px, 0),
    };
  }, m.readyMark);
  check(`${tag} 确认下载的写入不计入切换预算`,
    afterConfirm.switchWrites === 3 && afterConfirm.switchTotal === m.appTotal && afterConfirm.toPreview === 3,
    `切换记录仍 ${afterConfirm.switchWrites} 条 / ${afterConfirm.switchTotal.toLocaleString()} 像素，确认合成 ${afterConfirm.offscreen.toLocaleString()} 像素发生在离屏画布`);
  await page.screenshot({ path: join(SHOTS, `${VW}-3-confirmed.png`) });

  results.viewports[VW] = m;
  await context.close();
}

// 跨视口一致性：小视口画布被 CSS 压缩、大视口足宽，但画布坐标系相同，下载逐字节一致
const p360 = results.viewports[360], p760 = results.viewports[760];
check('[跨视口] 360 与 760 视口放置一致、下载逐字节一致',
  p360.cssCanvasWidth < p760.cssCanvasWidth && p760.cssCanvasWidth === 400 && p360.downloadSha256 === p760.downloadSha256,
  `CSS 宽 ${p360.cssCanvasWidth}/${p760.cssCanvasWidth}px，下载 sha256 ${p360.downloadSha256.slice(0, 16)}…`);

await browser.close();
results.finishedAt = new Date().toISOString();
results.failures = failures;
writeFileSync(join(HERE, 'results.json'), JSON.stringify(results, null, 2));
console.log(failures ? `\n${failures} 项未通过` : '\n全部通过');
process.exit(failures ? 1 : 0);
