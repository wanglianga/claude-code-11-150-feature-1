/**
 * DOM 冒烟：真实挂载 <App/> 到 jsdom + React 18 createRoot，
 * 模拟播放/暂停/单步/回零、检视工具点格、B0 改规则分支、浏览器内验证套件、
 * IndexedDB 保存与 JSON 导出。任一断言失败以非零码退出。
 * 运行：node --import tsx scripts/dom-smoke.tsx
 */
import './dom-setup';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import App from '../src/App';
import { smokeErrors } from './dom-setup';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const results: Array<{ name: string; ok: boolean; detail: string }> = [];

function check(name: string, cond: unknown, detail = ''): asserts cond {
  results.push({ name, ok: !!cond, detail });
  if (!cond) throw new Error(`断言失败：${name} ${detail}`);
}

function buttonByText(substr: string): HTMLButtonElement {
  const btn = [...document.querySelectorAll('button')].find((b) => (b.textContent ?? '').includes(substr));
  if (!btn) throw new Error(`找不到文本含「${substr}」的按钮`);
  return btn;
}

function buttonByTitle(substr: string): HTMLButtonElement {
  const btn = [...document.querySelectorAll('button')].find((b) => (b.title ?? '').includes(substr));
  if (!btn) throw new Error(`找不到 title 含「${substr}」的按钮`);
  return btn;
}

function click(btn: HTMLElement): void {
  act(() => {
    btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

async function main(): Promise<number> {
  const container = document.getElementById('root')!;
  const root = createRoot(container);
  await act(async () => {
    root.render(<App />);
    await sleep(80);
  });

  // 1) 初始渲染
  const bodyText = document.body.textContent ?? '';
  check('顶栏标题渲染', bodyText.includes('元胞工作台'));
  check('六个右侧标签页', document.querySelectorAll('.tab-btn').length === 6, `实际 ${document.querySelectorAll('.tab-btn').length}`);
  check('规则代号初始 B3/S23', (document.querySelector('.rule-code-display')?.textContent ?? '').includes('B3/S23'), document.querySelector('.rule-code-display')?.textContent);
  check('Canvas 元素已挂载', !!document.querySelector('canvas.pixel-canvas'));
  check('版本向量芯片', bodyText.includes('初态 v') && bodyText.includes('epoch'));
  check('默认运行分支列表 1 项', document.querySelectorAll('.run-item').length === 1, `实际 ${document.querySelectorAll('.run-item').length}`);

  // 2) 播放 → 暂停 → 游标推进且暂停后不偷跑
  click(buttonByTitle('播放（空格）'));
  await act(async () => { await sleep(320); });
  click(buttonByTitle('暂停（空格）'));
  const labelAfterPlay = document.querySelector('.scrubber-label')?.textContent ?? '';
  const m1 = /第\s*(\d+)\s*\/\s*(\d+)/.exec(labelAfterPlay);
  check('播放后游标前进', !!m1 && Number(m1[1]) >= 2, labelAfterPlay);
  const cursorAtPause = Number(m1![1]);
  await act(async () => { await sleep(180); });
  const labelAfterWait = document.querySelector('.scrubber-label')?.textContent ?? '';
  const m2 = /第\s*(\d+)\s*\//.exec(labelAfterWait);
  check('暂停后等待不偷跑', Number(m2?.[1]) === cursorAtPause, `pause=${cursorAtPause} wait=${m2?.[1]}`);

  // 3) 单步恰好 +1
  click(buttonByTitle('逐代前进一代'));
  const m3 = /第\s*(\d+)\s*\//.exec(document.querySelector('.scrubber-label')?.textContent ?? '');
  check('单步后游标 +1', Number(m3?.[1]) === cursorAtPause + 1, `expected ${cursorAtPause + 1}, got ${m3?.[1]}`);

  // 4) 回到初态
  click(buttonByTitle('回到初态'));
  const m4 = /第\s*(\d+)\s*\//.exec(document.querySelector('.scrubber-label')?.textContent ?? '');
  check('回到初态 cursor=0', Number(m4?.[1]) === 0, m4?.[0]);

  // 5) 检视工具点格 → 初态判定来源
  click(buttonByTitle('点格看判定来源'));
  const canvas = document.querySelector('canvas.pixel-canvas') as HTMLCanvasElement;
  const pointerOpts = { bubbles: true, cancelable: true, clientX: 32, clientY: 32, button: 0, pointerId: 1, pointerType: 'mouse' };
  await act(async () => {
    canvas.dispatchEvent(new window.MouseEvent('pointerdown', pointerOpts as MouseEventInit));
    canvas.dispatchEvent(new window.MouseEvent('pointerup', pointerOpts as MouseEventInit));
    await sleep(30);
  });
  check('检视面板出现坐标', (document.querySelector('.inspector')?.textContent ?? '').includes('格 (32, 32)'));
  check('初态解释', (document.querySelector('.decision-explanation')?.textContent ?? '').includes('初态'));

  // 再步进一代后点同一格 → 前代邻居判定
  click(buttonByTitle('逐代前进一代'));
  await act(async () => { await sleep(30); });
  const expl = document.querySelector('.decision-explanation')?.textContent ?? '';
  check('非初态判定含活邻居数', expl.includes('活邻居数='), expl.slice(0, 120));
  check('3×3 邻域图渲染 9 格', document.querySelectorAll('.neighbor-cell').length === 9);

  // 6) 点击 B0 计数 → 立即建立新规则运行
  const bRow = document.querySelectorAll('.count-toggle-row')[0];
  const bButtons = bRow.querySelectorAll('.count-btn');
  act(() => { bButtons[0].dispatchEvent(new window.MouseEvent('click', { bubbles: true })); });
  await act(async () => { await sleep(60); });
  check('B0 切换后代号 B03/S23', (document.querySelector('.rule-code-display')?.textContent ?? '').includes('B03/S23'), document.querySelector('.rule-code-display')?.textContent);
  check('改规则产生新运行（列表 2 项）', document.querySelectorAll('.run-item').length === 2, `实际 ${document.querySelectorAll('.run-item').length}`);

  // 7) 浏览器内运行完整验证套件
  click(buttonByText('验证核查'));
  await act(async () => { await sleep(60); });
  click(buttonByText('运行全部核心核查'));
  let checkItems = 0;
  let failItems = 0;
  for (let i = 0; i < 160; i++) {
    await sleep(250);
    checkItems = document.querySelectorAll('.check-item').length;
    failItems = document.querySelectorAll('.check-fail').length;
    if (checkItems >= 14) break;
  }
  check('验证面板渲染 14 项核查（含对称独立检查器）', checkItems === 14, `items=${checkItems}`);
  check('浏览器内核查全部通过', failItems === 0, `fail=${failItems}; ${[...document.querySelectorAll('.check-fail .check-name')].map((e) => e.textContent).join('; ')}`);

  // 8) 保存到 IndexedDB → 实验库出现记录
  click(buttonByText('保存工程'));
  await act(async () => { await sleep(700); });
  click(buttonByText('实验库'));
  await act(async () => { await sleep(400); });
  check('IndexedDB 实验库出现 1 条记录', document.querySelectorAll('.library-item').length >= 1, `items=${document.querySelectorAll('.library-item').length}`);
  check('库记录含规则代号', (document.querySelector('.library-meta')?.textContent ?? '').includes('B03/S23'));

  // 9) 导出 JSON → toast 成功
  click(buttonByText('导出 JSON'));
  await act(async () => { await sleep(100); });
  const toastText = document.body.textContent ?? '';
  check('导出 JSON 成功提示', toastText.includes('已导出 JSON'));

  // 10) 撤销分支回到父运行（B3/S23）
  click(buttonByText('撤销编辑'));
  await act(async () => { await sleep(60); });
  check('撤销后回到 B3/S23 父运行', (document.querySelector('.rule-code-display')?.textContent ?? '').includes('B3/S23'), document.querySelector('.rule-code-display')?.textContent);

  // 11) 环面对称压缩：打开新标签 → 载入斜向样例 → 证明数字 → 着色/代表/八邻 →
  //     画布点选轨道 → 面板内独立检查器 → 批量运行 → 导出 → 单格破坏重建。
  click(buttonByText('对称压缩'));
  await act(async () => { await sleep(80); });
  check('对称面板已挂载', !!document.querySelector('.sym-panel'));
  check('对称面板有启用按钮', (document.querySelector('.sym-panel')?.textContent ?? '').includes('启用对称压缩'));

  // 11a) 载入题目斜向样例 64² (x-y mod 8 = 0)
  click(buttonByText('斜向 64²'));
  await act(async () => { await sleep(120); });
  const symStatValue = (labelPart: string): string => {
    const stats = [...document.querySelectorAll('.sym-panel .sym-stat')];
    const el = stats.find((st) => (st.querySelector('.sym-stat-label')?.textContent ?? '').includes(labelPart));
    if (!el) throw new Error(`找不到对称统计项「${labelPart}」；现有：${stats.map((s) => s.querySelector('.sym-stat-label')?.textContent).join(' | ')}`);
    return (el.querySelector('.sym-stat-value')?.textContent ?? '').trim();
  };
  check('斜向样例轴周期 8×8', symStatValue('最小轴周期') === '8×8', symStatValue('最小轴周期'));
  check('轴矩形块代表 64', symStatValue('轴矩形块代表') === '64', symStatValue('轴矩形块代表'));
  check('全平移商代表 R=8', symStatValue('全平移轨道代表 R') === '8', symStatValue('全平移轨道代表 R'));
  check('保持子群 |G|=512', symStatValue('保持子群') === '512', symStatValue('保持子群'));
  check('面板展示平移逐格比较见证', (document.querySelector('.sym-panel')?.textContent ?? '').includes('实际逐格比较'));
  check('生成元 chips 含 (1, 1)', !!document.querySelector('.sym-gen-chip') && [...document.querySelectorAll('.sym-gen-chip')].some((c) => (c.textContent ?? '').includes('(1, 1)')));

  // 11b) 商单步恰好一代
  click(buttonByTitle('商单步恰好一代'));
  await act(async () => { await sleep(60); });
  const symLabel1 = document.querySelector('.sym-panel .scrubber-label')?.textContent ?? '';
  check('商单步后游标 1', /商游标 第\s*1\s*\/\s*0/.test(symLabel1) || /商游标 第\s*1\s*\/\s*1/.test(symLabel1), symLabel1);

  // 11b-2) 规则改后重开运行但初态对称证明复用：点 B0 → 新规则分支，商游标回 0、R 仍 8；
  //        再点 B0 关回 Conway（同样字节初态），供后续流程在 Conway 斜向会话上继续。
  const symBRow = document.querySelectorAll('.count-toggle-row')[0];
  const symBCounts = symBRow.querySelectorAll('.count-btn');
  act(() => { symBCounts[0].dispatchEvent(new window.MouseEvent('click', { bubbles: true })); });
  await act(async () => { await sleep(100); });
  check('对称会话中改规则 → 代号 B03/S23', (document.querySelector('.rule-code-display')?.textContent ?? '').includes('B03/S23'));
  const symLabelRule = document.querySelector('.sym-panel .scrubber-label')?.textContent ?? '';
  check('改规则后商游标重开为 0/0', /商游标 第\s*0\s*\/\s*0/.test(symLabelRule), symLabelRule);
  check('改规则后对称证明复用 R 仍为 8', symStatValue('全平移轨道代表 R') === '8', symStatValue('全平移轨道代表 R'));
  // 第二次点击前重新查询（改规则会重渲染 LeftPanel）。
  const symBRow2 = document.querySelectorAll('.count-toggle-row')[0];
  const symBCounts2 = symBRow2.querySelectorAll('.count-btn');
  act(() => { symBCounts2[0].dispatchEvent(new window.MouseEvent('click', { bubbles: true })); });
  await act(async () => { await sleep(100); });
  check('再次切换规则回到 B3/S23', (document.querySelector('.rule-code-display')?.textContent ?? '').includes('B3/S23'), document.querySelector('.rule-code-display')?.textContent);
  check('规则回切后商仍为 R=8 且游标 0', symStatValue('全平移轨道代表 R') === '8' && /商游标 第\s*0\s*\/\s*0/.test(document.querySelector('.sym-panel .scrubber-label')?.textContent ?? ''));

  // 11c) 轨道着色模式切换高亮
  click(buttonByText('轨道着色'));
  await act(async () => { await sleep(40); });
  const orbitModeBtn = [...document.querySelectorAll('.sym-mode-btn')].find((b) => (b.textContent ?? '').includes('轨道着色'));
  check('轨道着色按钮激活', !!orbitModeBtn && orbitModeBtn.classList.contains('btn-primary'));
  click(buttonByText('完整画布'));
  await act(async () => { await sleep(40); });

  // 11d) 输入代表 id 定位 → 八邻表 8 行且权重合计 8
  const repInput = document.querySelector('.sym-rep-locate input.input') as HTMLInputElement;
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    setter.call(repInput, '0');
    repInput.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  click(buttonByText('定位'));
  await act(async () => { await sleep(40); });
  check('代表八邻表渲染 8 个槽行', document.querySelectorAll('.sym-panel .sym-neighbor-table tbody tr').length === 8,
    `rows=${document.querySelectorAll('.sym-panel .sym-neighbor-table tbody tr').length}`);
  check('权重行声明不去重合计 8', (document.querySelector('.sym-panel .sym-weight-line')?.textContent ?? '').includes('八邻活计数 n ='));

  // 11e) 画布点选 (32,32)（斜线上 residue 0 轨道 → 代表 #0）
  click(buttonByText('画布点选代表'));
  await act(async () => { await sleep(40); });
  check('点选模式已开启（按钮文案变化）', (document.querySelector('.sym-panel')?.textContent ?? '').includes('点选模式中'));
  const symCanvas = document.querySelector('canvas.pixel-canvas') as HTMLCanvasElement;
  const symPointerOpts = { bubbles: true, cancelable: true, clientX: 32, clientY: 32, button: 0, pointerId: 2, pointerType: 'mouse' };
  await act(async () => {
    symCanvas.dispatchEvent(new window.MouseEvent('pointerdown', symPointerOpts as MouseEventInit));
    symCanvas.dispatchEvent(new window.MouseEvent('pointerup', symPointerOpts as MouseEventInit));
    await sleep(80);
  });
  check('画布点选后选中代表 #0', (document.querySelector('.sym-panel .sym-rep-head')?.textContent ?? '').includes('代表 #0'),
    document.querySelector('.sym-panel .sym-rep-head')?.textContent ?? '');
  check('点选后退出点选模式', !(document.querySelector('.sym-panel')?.textContent ?? '').includes('点选模式中'));

  // 11f) 面板内运行独立对称检查器 → 7 子项全过
  click(buttonByText('运行 7 项对称独立核查'));
  let symCheckItems = 0;
  let symCheckFail = 0;
  for (let i = 0; i < 80; i++) {
    await sleep(250);
    symCheckItems = document.querySelectorAll('.sym-check-list .check-item').length;
    symCheckFail = document.querySelectorAll('.sym-check-list .check-fail').length;
    if (symCheckItems >= 7) break;
  }
  check('对称面板检查器渲染 7 项', symCheckItems === 7, `items=${symCheckItems}`);
  check('对称面板检查器全部通过', symCheckFail === 0,
    `fail=${symCheckFail}; ${[...document.querySelectorAll('.sym-check-list .check-fail .check-name')].map((e) => e.textContent).join('; ')}`);

  // 11g) 批量运行到 120 代（输入目标代数 → 按钮文案 → 轮询游标）
  const bulkInput = document.querySelector('.sym-bulk-row input.input') as HTMLInputElement;
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    setter.call(bulkInput, '120');
    bulkInput.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  await act(async () => { await sleep(40); });
  click(buttonByText('运行到第 120 代'));
  let symBulkLabel = '';
  for (let i = 0; i < 60; i++) {
    await sleep(200);
    symBulkLabel = document.querySelector('.sym-panel .scrubber-label')?.textContent ?? '';
    if (/商游标 第\s*120\s*\/\s*120/.test(symBulkLabel)) break;
  }
  check('批量运行到达第 120 代', /商游标 第\s*120\s*\/\s*120/.test(symBulkLabel), symBulkLabel);

  // 11h) 导出对称 JSON → toast
  click(buttonByText('导出对称 JSON'));
  await act(async () => { await sleep(120); });
  check('对称 JSON 导出成功提示', (document.body.textContent ?? '').includes('已导出对称 JSON'));

  // 11i) 单格修改 (32,32) 破坏平铺 → 新分支重建为全域代表 R=4096，运行列表 +1
  const runItemsBeforeBreak = document.querySelectorAll('.run-item').length;
  click(buttonByText('仅翻转选中格（破坏平铺）'));
  await act(async () => { await sleep(160); });
  check('单格破坏后商代表回到全域 4096', symStatValue('全平移轨道代表 R').replace(/,/g, '') === '4096', symStatValue('全平移轨道代表 R'));
  check('单格修改生成新运行分支（列表 +1）', document.querySelectorAll('.run-item').length === runItemsBeforeBreak + 1,
    `before=${runItemsBeforeBreak} after=${document.querySelectorAll('.run-item').length}`);
  check('面板/提示说明旧商已按新初态重建', (document.body.textContent ?? '').includes('按新初态重建'));

  // 11j) 边界改非环面 → 对称压缩撤资格（会话丢弃、红色提示）；面板按钮切回环面 → 重新建商。
  click(buttonByText('固定域外 0'));
  await act(async () => { await sleep(120); });
  check('切到固定边界后对称资格撤销', (document.querySelector('.sym-panel')?.textContent ?? '').includes('撤资格'),
    (document.querySelector('.sym-panel')?.textContent ?? '').slice(0, 160));
  check('撤资格后对称会话统计卸载', !document.querySelector('.sym-panel .sym-stat-grid'));
  click(buttonByText('切换到'));
  await act(async () => { await sleep(160); });
  check('面板切回环面后重新建商（破坏图 R=4096）', symStatValue('全平移轨道代表 R').replace(/,/g, '') === '4096',
    symStatValue('全平移轨道代表 R'));
  check('切回环面后状态徽章不再是撤资格', !(document.querySelector('.sym-panel .badge')?.textContent ?? '').includes('撤资格'));

  // 控制台不应有 React 渲染崩溃类错误（允许 act/Not implemented 噪声）。
  const fatal = smokeErrors.filter((e) => /React will try to recreate|Uncaught|Cannot read|is not a function|TypeError|Error:/.test(e) && !e.includes('Not implemented'));
  check('无致命控制台错误', fatal.length === 0, fatal.slice(0, 3).join(' || '));

  await act(async () => { root.unmount(); });

  console.log('\n===== DOM 冒烟结果 =====');
  for (const r of results) console.log(`  [${r.ok ? 'PASS' : 'FAIL'}] ${r.name}${r.detail ? ' — ' + r.detail : ''}`);
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  if (smokeErrors.length) {
    console.log('--- console.error 记录（前 8 条）---');
    smokeErrors.slice(0, 8).forEach((e) => console.log('  •', e.slice(0, 300).replace(/\n/g, ' ')));
  }
  return failed.length === 0 ? 0 : 1;
}

main().then((code) => process.exit(code)).catch((err) => {
  console.error('DOM 冒烟脚本异常:', err);
  process.exit(1);
});
