// 外协回片复核：在现有校样台上增加局部回片复核。
// 委托矩形：源片 S1 400×240，外协只办理 (140,70) 起 120×100 这一块；
// 摄影师的整图仅用于内部校对。切换"原样/回片"只局部重绘委托矩形，
// 不再整幅重绘；补丁位置是画布坐标常量，与视口宽度无关。
const el = id => document.getElementById(id);

el('app').innerHTML = `
<h1>外协回片复核</h1>
<div id="preview"><canvas id="view" width="400" height="240"></canvas></div>
<section>
  <b>回片接收</b>（先验源片归属与尺寸，不合格即拒绝）<br>
  <button id="old">收旧源回片</button>
  <button id="bad">收错尺寸回片</button>
  <button id="valid">收当前回片</button>
  <output id="result">尚未接收回片</output>
</section>
<section>
  <b>对照复核</b>（原样 / 回片 反复对照，仅局部重绘委托矩形）<br>
  <button id="before">原样</button>
  <button id="after">回片</button>
  <button id="confirm">确认并下载校样</button>
  <p id="state">未交校样</p>
</section>
<section>
  <b>复核记录</b>
  <div id="kept"></div>
  <table id="writes"><thead><tr><th>#</th><th>切换</th><th>本次写入像素</th><th>累计写入</th></tr></thead><tbody></tbody></table>
  <p id="budget"></p>
</section>`;

// 源片与委托矩形（客户已同意的矩形委托）：常量，绝不随视口变化
const W = 400, H = 240, RX = 140, RY = 70, RW = 120, RH = 100;
const SWITCH_BUDGET = 40000; // 源图绘制就绪后，三次切换向预览画布写入的目标像素上限
const view = el('view').getContext('2d');

async function picture(path) { const i = new Image(); i.src = path; await i.decode(); return i; }
const source = await picture('/source.png');
const catalog = await (await fetch('/returns.json')).json();

// 保留图面 1：整幅源图（预览画布本身；就绪后不再整幅重绘）
view.drawImage(source, 0, 0);
// 保留图面 2：委托区域的原样（离屏 120×100，供"原样"切换局部恢复）
const original = document.createElement('canvas');
original.width = RW; original.height = RH;
original.getContext('2d').drawImage(source, RX, RY, RW, RH, 0, 0, RW, RH);

// 复核记录：浏览期间保留的预览图面 + 每次切换的实际写入
const kept = [
  `源图整幅 ${W}×${H}（预览画布，源图绘制就绪后不再整幅重绘）`,
  `原样区域 ${RW}×${RH}（离屏，取自源图 (${RX},${RY})，供"原样"局部恢复）`,
];
const writes = []; // 仅记录"原样/回片"切换对预览画布的写入；确认合成的离屏写入不计入
let crop = null, showing = 'before';

function renderKept() {
  el('kept').innerHTML = '浏览时保留的预览图面：<ul>' + kept.map(k => `<li>${k}</li>`).join('') + '</ul>';
}
function renderWrites() {
  const tb = el('writes').tBodies[0];
  tb.innerHTML = '';
  let sum = 0;
  writes.forEach((w, i) => {
    sum += w.pixels;
    tb.insertRow().innerHTML = `<td>${i + 1}</td><td>${w.view}</td><td>${w.pixels.toLocaleString()}</td><td>${sum.toLocaleString()}</td>`;
  });
  el('budget').textContent = `切换写入累计 ${sum.toLocaleString()} / 预算 ${SWITCH_BUDGET.toLocaleString()} 像素（确认下载的合成写入发生在离屏画布，不计入此预算）`;
  return sum;
}

el('preview').dataset.ready = 'yes'; // 源图绘制就绪：切换写入预算自此起算
renderKept(); renderWrites();

// 回片接收：旧源回片（非 S1）与错尺寸回片一律拒绝
for (const id of ['old', 'bad', 'valid']) el(id).onclick = async () => {
  const [sourceId, file] = catalog[id];
  const candidate = await picture('/' + file);
  if (sourceId !== 'S1') {
    el('result').textContent = `拒绝：${file} 登记在源片 ${sourceId} 名下，非 S1 委托，退回`;
    return;
  }
  if (candidate.width !== RW || candidate.height !== RH) {
    el('result').textContent = `拒绝：${file} 尺寸 ${candidate.width}×${candidate.height}，委托要求 ${RW}×${RH}，退回`;
    return;
  }
  crop = candidate; showing = 'before';
  kept[2] = `回片 ${RW}×${RH}（${file}，离屏，源片 S1 归属与尺寸已验收）`;
  renderKept();
  el('result').textContent = `已接收 ${file}：S1 回片待复核，请按"原样 / 回片"反复对照`;
};

// 对照切换：只把委托矩形 120×100 写入预览画布（12,000 像素/次），不重绘整幅
function show(after) {
  if (!crop) { el('result').textContent = '请先接收当前回片再对照'; return; }
  view.drawImage(after ? crop : original, RX, RY);
  showing = after ? 'after' : 'before';
  writes.push({ view: after ? '回片' : '原样', pixels: RW * RH });
  renderWrites();
}
el('before').onclick = () => show(false);
el('after').onclick = () => show(true);

// 摄影师确认：离屏合成 400×240 校样并下载，状态保留"待客户批准"
el('confirm').onclick = () => {
  if (!crop) { el('result').textContent = '请先接收当前回片再确认'; return; }
  const image = document.createElement('canvas');
  image.width = W; image.height = H;
  const ctx = image.getContext('2d');
  ctx.drawImage(source, 0, 0);
  ctx.drawImage(crop, RX, RY); // 合成写入在离屏画布，不计入预览切换预算
  const link = document.createElement('a');
  link.href = image.toDataURL('image/png');
  link.download = 'S1-review.png';
  link.click();
  el('state').textContent = '待客户批准';
};

// 供验收脚本读取的复核记录
window.__review = { kept, writes, rect: { x: RX, y: RY, w: RW, h: RH }, budget: SWITCH_BUDGET };
