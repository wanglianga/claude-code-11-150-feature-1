/**
 * 环面对称商的**独立检查器**。
 *
 * 它不调用 SymmetryPlan 自带的证明结论来“自证”，而是用最直白的独立循环重新核对：
 * 1. 保持性：对计划给出的全部保持平移，用本文件内的嵌套循环逐格比较初态；
 * 2. 轨道：每个格经任意子群平移后仍映射到同一代表，同轨道初值相同、轨道等大；
 * 3. 邻接重数：按八偏移 + 环面取模直接重算 8 个槽的代表映射，与 plan.adjSlots 逐槽比对，
 *    并确认聚合权重之和恒为 8（去重是错误的）；
 * 4. 逐代对照：商引擎每代展开为完整世界，与直接全域引擎 stepDense 逐格比较（含 1000 代）；
 * 5. 规定场景：无非平凡对称的种子随机图、64² 斜向 x-y≡0 mod8（轴 8×8/块 64 代表 vs
 *    全商 8 代表）、全活一代表 8 活邻、全空 B0 一代表出生、单格破坏平铺、批量中止、JSON 重载。
 *
 * 该模块只依赖 src/core 的纯逻辑（symmetry 商 + engine 全域 oracle + prng），
 * 不依赖 React/Workbench/DOM，可被 npm run verify:sym、npm run verify 的核查套件与
 * 应用内「对称压缩」面板的检查按钮共同调用。
 */

import { stepDense } from './engine';
import { generateRandomGrid, BENCH_SEED } from './prng';
import { CONWAY_RULE, B0_EMPTY_RULE } from './bench';
import {
  buildSymmetryPlan,
  stepQuotient,
  expandQuotient,
  SymmetryRun,
  serializeSymmetryRun,
  restoreSymmetryRun,
  makeDiagonalStripeGrid,
  makeAllAliveGrid,
  makeAllEmptyGrid,
  modN,
  type SymmetryPlan,
} from './symmetry';
import { NEIGHBOR_OFFSETS, type CellGrid, type Rule } from './types';

export interface SymCheckResult {
  id: string;
  name: string;
  passed: boolean;
  detail: string;
  durationMs: number;
}

export interface SymCost1000 {
  generations: number;
  width: number;
  height: number;
  periodX: number;
  periodY: number;
  axisBlockReps: number;
  subgroupSize: number;
  reps: number;
  quotientMs: number;
  denseMs: number;
  expandMs: number;
  quotientJudgedCells: number;
  denseJudgedCells: number;
  quotientSlots: number;
  denseSlots: number;
  expansionCells: number;
  expansionRgbaBytes: number;
  mismatchGenerations: number[];
}

export interface SymmetryCheckerReport {
  checks: SymCheckResult[];
  allPassed: boolean;
  startedAt: string;
  finishedAt?: string;
  cost1000?: SymCost1000;
}

type SymCheckFn = () => string | Promise<string>;

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

function countOnes(g: CellGrid): number {
  let n = 0;
  for (let i = 0; i < g.length; i++) n += g[i];
  return n;
}

function diffCount(a: CellGrid, b: CellGrid): number {
  let d = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++;
  return d;
}

/** 独立的平移保持核对（不经过 symmetry.checkTranslation，手写最直白循环）。 */
function directPreserves(grid: CellGrid, W: number, H: number, dx: number, dy: number): boolean {
  for (let y = 0; y < H; y++) {
    const ty = modN(y + dy, H);
    for (let x = 0; x < W; x++) {
      const tx = modN(x + dx, W);
      if (grid[y * W + x] !== grid[ty * W + tx]) return false;
    }
  }
  return true;
}

/** 独立重算某代表的 8 槽代表映射（手写环面取模 + 查 cellRep）。 */
function independentSlots(plan: SymmetryPlan, rep: number): number[] {
  const [rx, ry] = plan.repCoords[rep];
  const W = plan.width;
  const H = plan.height;
  const slots: number[] = [];
  for (const [dx, dy] of NEIGHBOR_OFFSETS) {
    const nx = modN(rx + dx, W);
    const ny = modN(ry + dy, H);
    slots.push(plan.cellRep[ny * W + nx]);
  }
  return slots;
}

/** 逐代对照商链与直接 dense 链（gens 代）；返回不一致代数与最终网格。 */
async function compareChain(
  initial: CellGrid,
  plan: SymmetryPlan,
  rule: Rule,
  gens: number,
  opts: { yieldEvery?: number } = {},
): Promise<{ mismatches: number[]; finalExpanded: CellGrid; finalDense: CellGrid }> {
  let q = plan.initialReps.slice();
  let dense = initial.slice();
  const mismatches: number[] = [];
  for (let g = 1; g <= gens; g++) {
    q = stepQuotient(q, plan, rule, g).q;
    dense = stepDense(dense, plan.width, plan.height, rule, 'torus').grid;
    const expanded = expandQuotient(q, plan).grid;
    if (diffCount(expanded, dense) !== 0) mismatches.push(g);
    if (opts.yieldEvery && g % opts.yieldEvery === 0) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }
  return { mismatches, finalExpanded: expandQuotient(q, plan).grid, finalDense: dense };
}

/* ---------------- 各规定场景 ---------------- */

const caseDiagonal1000: SymCheckFn = () => {
  const W = 64;
  const H = 64;
  const initial = makeDiagonalStripeGrid(W, H, 8);
  const plan = buildSymmetryPlan(initial, W, H);
  const p = plan.proof;

  // 题目规定的结构性数字。
  assert(p.periodX === 8 && p.periodY === 8, `轴周期应为 8,8，实际 ${p.periodX},${p.periodY}`);
  assert(p.axisBlockReps === 64, `轴矩形基本块代表应为 64，实际 ${p.axisBlockReps}`);
  assert(plan.repCount === 8, `全平移商代表应为 8，实际 ${plan.repCount}`);
  assert(p.subgroupSize === 512, `保持子群 |G| 应为 512，实际 ${p.subgroupSize}`);
  assert(p.orbitSize === 512, `每轨道应 512 格，实际 ${p.orbitSize}`);
  assert(plan.compressed === true, '斜向样例必须标记 compressed');

  // 1) 独立逐格核对子群表中的每一个平移（512 个），且抽查若干非子群平移必须不保持。
  const flat = p.subgroupFlat;
  let checked = 0;
  for (let i = 0; i < flat.length; i += 2) {
    const dx = flat[i];
    const dy = flat[i + 1];
    assert(directPreserves(initial, W, H, dx, dy), `子群平移 (${dx},${dy}) 必须被逐格核对为保持`);
    checked++;
  }
  assert(checked === 512, `子群表应为 512 对，实际 ${checked}`);
  assert(!directPreserves(initial, W, H, 1, 0), '非保持平移 (1,0) 必须被独立核对为不保持');
  assert(!directPreserves(initial, W, H, 0, 1), '非保持平移 (0,1) 必须不保持');
  // checkTranslation 见证与独立循环一致。
  for (const w of p.witnesses) {
    assert(w.preserved === directPreserves(initial, W, H, w.dx, w.dy), `见证 (${w.dx},${w.dy}) 与独立核对矛盾`);
    if (w.preserved) assert(w.mismatches === 0 && w.cellsCompared === W * H, '关键见证必须完整比对全域且 0 差异');
  }

  // 2) 轨道独立核对：平移封闭、同值、等大、代表数。
  const repSet = new Set<number>();
  for (let i = 0; i < plan.cellRep.length; i++) repSet.add(plan.cellRep[i]);
  assert(repSet.size === 8, `cellRep 中不同代表数应为 8，实际 ${repSet.size}`);
  for (let k = 0; k < plan.repCount; k++) {
    assert(plan.repOrbitSize[k] === 512, `代表 #${k} 轨道大小应为 512`);
    const [rx, ry] = plan.repCoords[k];
    const rv = initial[ry * W + rx];
    for (let i = 0; i < W * H; i++) {
      if (plan.cellRep[i] !== k) continue;
      assert(initial[i] === rv, `轨道 #${k} 内格 idx=${i} 初值必须与代表相同`);
    }
  }
  for (let i = 0; i < W * H; i++) {
    const x = i % W;
    const y = (i / W) | 0;
    for (let t = 0; t < flat.length; t += 2) {
      const nx = modN(x + flat[t], W);
      const ny = modN(y + flat[t + 1], H);
      assert(plan.cellRep[ny * W + nx] === plan.cellRep[i], '子群平移必须把格映射到同一轨道代表');
    }
  }

  // 3) 邻接重数独立核对（逐槽，不去重）。
  for (let k = 0; k < plan.repCount; k++) {
    const expected = independentSlots(plan, k);
    const actual = Array.from({ length: 8 }, (_, s) => plan.adjSlots[k * 8 + s]);
    assert(expected.every((r, s) => r === actual[s]), `代表 #${k} 邻接槽映射与独立重算不一致`);
    const weightSum = plan.adjWeights[k].reduce((a, w) => a + w.count, 0);
    assert(weightSum === 8, `代表 #${k} 聚合权重之和必须为 8（保留八邻重数），实际 ${weightSum}`);
    assert(plan.adjSlotDetail[k].length === 8, '每代表必须有 8 个槽明细');
  }

  // 4) 1000 代逐代对照 + 成本记录（展开成本不隐去）。
  const cost: SymCost1000 = {
    generations: 1000, width: W, height: H,
    periodX: p.periodX, periodY: p.periodY, axisBlockReps: p.axisBlockReps,
    subgroupSize: p.subgroupSize, reps: plan.repCount,
    quotientMs: 0, denseMs: 0, expandMs: 0,
    quotientJudgedCells: 0, denseJudgedCells: 0, quotientSlots: 0, denseSlots: 0,
    expansionCells: 0, expansionRgbaBytes: 0, mismatchGenerations: [],
  };
  let q = plan.initialReps.slice();
  let dense = initial.slice();
  const tAll0 = performance.now();
  for (let g = 1; g <= 1000; g++) {
    const qr = stepQuotient(q, plan, CONWAY_RULE, g);
    q = qr.q;
    cost.quotientMs += qr.telemetry.elapsedMs;
    cost.quotientJudgedCells += qr.telemetry.repsJudged;
    cost.quotientSlots += qr.telemetry.neighborSlots;

    const dr = stepDense(dense, W, H, CONWAY_RULE, 'torus');
    dense = dr.grid;
    cost.denseMs += dr.telemetry.elapsedMs;
    cost.denseJudgedCells += dr.telemetry.cellsJudged;
    cost.denseSlots += dr.telemetry.neighborSlotsInspected;

    const er = expandQuotient(q, plan);
    cost.expandMs += er.elapsedMs;
    cost.expansionCells += er.cells;
    cost.expansionRgbaBytes += er.rgbaBytes;

    if (diffCount(er.grid, dense) !== 0) cost.mismatchGenerations.push(g);
  }
  const wallMs = performance.now() - tAll0;
  assert(cost.mismatchGenerations.length === 0, `1000 代中有不一致代：${cost.mismatchGenerations.slice(0, 10).join(',')}`);
  // 商链必须保持轨道均匀（展开后每个轨道成员同值）——由逐格相等已隐含，这里再显式断言终态。
  const finalExpanded = expandQuotient(q, plan).grid;
  assert(diffCount(finalExpanded, dense) === 0, '1000 代终态不一致');

  // 挂到 report（通过模块级变量由 runSymmetryChecks 取回）。
  lastCost1000 = cost;

  return (
    `64² 斜向 x−y≡0 mod8：轴最小周期 px=py=8（轴矩形块 64 代表）；完整保持子群 |G|=512，` +
    `全平移商 R=8（每轨道 512 格），生成元 ${p.generators.map(([x, y]) => `(${x},${y})`).join('、')}；` +
    `独立循环逐格复核全部 512 个平移保持、非子群 (1,0)/(0,1) 不保持；轨道/同值/等大与 8 槽邻接重数全部核对通过。` +
    `1000 代商→展开 vs dense 每代逐格一致（0 不一致代）；` +
    `商判代表 ${cost.quotientJudgedCells.toLocaleString()} 格次/${cost.quotientSlots.toLocaleString()} 槽次，` +
    `全域 dense 判 ${cost.denseJudgedCells.toLocaleString()} 格次/${cost.denseSlots.toLocaleString()} 槽次；` +
    `商计算 ${cost.quotientMs.toFixed(1)}ms、dense ${cost.denseMs.toFixed(1)}ms、逐代展开 ${cost.expandMs.toFixed(1)}ms` +
    `（展开 ${cost.expansionCells.toLocaleString()} 格次 = ${cost.expansionRgbaBytes.toLocaleString()} B RGBA，墙钟 ${wallMs.toFixed(0)}ms）。`
  );
};

let lastCost1000: SymCost1000 | undefined;

const caseAllAliveOneRep: SymCheckFn = () => {
  const W = 16;
  const H = 16;
  const initial = makeAllAliveGrid(W, H);
  const plan = buildSymmetryPlan(initial, W, H);
  assert(plan.repCount === 1, `全活环面商必须只有 1 代表，实际 ${plan.repCount}`);
  assert(plan.proof.subgroupSize === W * H, '全活时 G 必须是整个平移群');
  const slots = independentSlots(plan, 0);
  assert(slots.length === 8 && slots.every((r) => r === 0), '一代表的 8 个原邻位必须全部映射到代表 0');
  assert(plan.adjWeights[0][0].count === 8, '聚合权重必须是 8 次贡献而非去重为 1');
  const n = plan.adjSlots.reduce((acc, r) => acc + plan.initialReps[r], 0);
  assert(n === 8, `全活一代表的活邻计数必须为 8，实际 ${n}`);
  const q1 = stepQuotient(plan.initialReps, plan, CONWAY_RULE, 1);
  assert(q1.q[0] === 0, 'Conway 环面全活 n=8 不命中 S23，唯一代表下一代必须死');
  const d1 = stepDense(initial, W, H, CONWAY_RULE, 'torus');
  assert(diffCount(expandQuotient(q1.q, plan).grid, d1.grid) === 0, '全活 gen1 展开必须与 dense 逐格一致');
  assert(countOnes(d1.grid) === 0, '环面 Conway 全活 gen1 应全死');
  return '16² 全活环面：G=全平移群 256、R=1；独立重算 8 个邻槽全部→代表 0，权重重数=8（未去重），活邻计数 n=8；Conway gen1 唯一代表判死，展开 256 格与 stepDense 完全一致（全域全死）。';
};

const caseEmptyB0OneRepBirth: SymCheckFn = () => {
  const W = 16;
  const H = 16;
  const initial = makeAllEmptyGrid(W, H);
  const plan = buildSymmetryPlan(initial, W, H);
  assert(plan.repCount === 1, `全空初态也应只有 1 轨道代表，实际 ${plan.repCount}`);
  assert(plan.initialReps[0] === 0, '唯一代表初值必须为死');
  const q1 = stepQuotient(plan.initialReps, plan, B0_EMPTY_RULE, 1);
  assert(q1.q[0] === 1, 'B0 规则下全空一代表必须因 n=0 出生');
  assert(q1.telemetry.fullLiveAfter === W * H, '展开后第一代应全域 256 活');
  const d1 = stepDense(initial, W, H, B0_EMPTY_RULE, 'torus');
  assert(countOnes(d1.grid) === W * H, 'dense B0 全空 gen1 必须全活');
  assert(diffCount(expandQuotient(q1.q, plan).grid, d1.grid) === 0, 'B0 gen1 商展开与 dense 一致');
  const q2 = stepQuotient(q1.q, plan, B0_EMPTY_RULE, 2);
  assert(q2.q[0] === 0, 'B0/S∅ 第二代 S 空，唯一代表必须死亡');
  const d2 = stepDense(d1.grid, W, H, B0_EMPTY_RULE, 'torus');
  assert(diffCount(expandQuotient(q2.q, plan).grid, d2.grid) === 0 && countOnes(d2.grid) === 0, 'B0 gen2 一致且全死');
  return '16² 全空 + B0/S∅：R=1、q0=0；商引擎对唯一代表判 n=0 命中 B0 → q1=1，展开 256/256 全活，与 dense 逐格一致；gen2 因 S∅ 全死。证明 B0 在单代表商下同样完整生效。';
};

const caseSeededRandomNoSymmetry: SymCheckFn = async () => {
  const W = 64;
  const H = 64;
  const { grid, prng } = generateRandomGrid(W, H, BENCH_SEED, 0.5);
  const plan = buildSymmetryPlan(grid, W, H);
  // 固定种子的半活随机图几乎不可能有任何非平凡平移对称；这里如实记录检出结果，
  // 但正确性不依赖“必须无对称”：无论 R 多少都逐代对照。
  const chain = await compareChain(grid, plan, CONWAY_RULE, 40, { yieldEvery: 10 });
  assert(chain.mismatches.length === 0, `种子随机 40 代出现不一致：${chain.mismatches.join(',')}`);
  // 另一个种子 + 更小域，再压一次。
  const r2 = generateRandomGrid(32, 32, 987654321, 0.42).grid;
  const p2 = buildSymmetryPlan(r2, 32, 32);
  const c2 = await compareChain(r2, p2, { birth: [3, 6], survival: [2, 3] }, 24, { yieldEvery: 8 });
  assert(c2.mismatches.length === 0, `第二随机场景 24 代不一致：${c2.mismatches.join(',')}`);
  const trivial = plan.repCount === W * H;
  return (
    `mulberry32(seed=${prng.seed}, p=${prng.density}) 64² 半活：检出轴周期 ${plan.proof.periodX}×${plan.proof.periodY}、` +
    `子群 |G|=${plan.proof.subgroupSize}、代表 R=${plan.repCount}${trivial ? '（=全域 4096，压不动保全域代表，商路径退化为带重数八邻实映射）' : '（存在偶然对称，仍按商精确演化）'}；` +
    `40 代 quotient→展开 vs dense 0 不一致。另 seed=987654321 32² p=.42 + B36/S23 24 代 0 不一致。`
  );
};

const caseSingleCellBreak: SymCheckFn = () => {
  const W = 64;
  const H = 64;
  const diag = makeDiagonalStripeGrid(W, H, 8);
  const before = buildSymmetryPlan(diag, W, H);
  assert(before.repCount === 8, '破坏前应为 8 轨道');
  // 翻转唯一的 (0,0)（斜线上的活格），制造单格破坏。
  const broken = diag.slice();
  assert(broken[0] === 1, '(0,0) 在斜向样例中应为活');
  broken[0] = 0;
  // 旧生成元 (1,1) 必须已不再保持新图（(0,0) 被改而 (1,1) 仍活）。
  assert(!directPreserves(broken, W, H, 1, 1), '单格破坏后旧斜向生成元 (1,1) 必须失效');
  const plan = buildSymmetryPlan(broken, W, H);
  assert(plan.repCount > 8, `单格破坏后代表数必须多于 8，实际 ${plan.repCount}`);
  const chain = compareChainSync(broken, plan, CONWAY_RULE, 20);
  assert(chain.mismatches.length === 0, `单格破坏后 20 代不一致：${chain.mismatches.join(',')}`);
  return `翻转 (0,0) 单格破坏平铺：旧生成元 (1,1) 逐格核对立即失效；重新检出 px=${plan.proof.periodX} py=${plan.proof.periodY}、|G|=${plan.proof.subgroupSize}、R=${plan.repCount}（不再是 8）；新商计划 20 代展开与 dense 逐格一致。验证“任何修改后旧商不能继续套新图、重建即正确”。`;
};

/** 同步版逐代对照（单格破坏等小代数场景用）。 */
function compareChainSync(initial: CellGrid, plan: SymmetryPlan, rule: Rule, gens: number) {
  let q = plan.initialReps.slice();
  let dense = initial.slice();
  const mismatches: number[] = [];
  for (let g = 1; g <= gens; g++) {
    q = stepQuotient(q, plan, rule, g).q;
    dense = stepDense(dense, plan.width, plan.height, rule, 'torus').grid;
    if (diffCount(expandQuotient(q, plan).grid, dense) !== 0) mismatches.push(g);
  }
  return { mismatches };
}

const caseBulkAbort: SymCheckFn = async () => {
  const W = 64;
  const H = 64;
  const initial = makeDiagonalStripeGrid(W, H, 8);
  const plan = buildSymmetryPlan(initial, W, H);
  const run = new SymmetryRun(plan, CONWAY_RULE);
  const token = { cancelled: false };
  const result = await run.runTo({
    targetGeneration: 500,
    cancelToken: token,
    yieldEvery: 10,
    onProgress: (done) => {
      if (done >= 137) token.cancelled = true;
    },
  });
  assert(result.cancelled === true, '应报告已取消');
  assert(result.reachedGeneration === 137, `取消应在第 137 代代首生效，实际到达 ${result.reachedGeneration}`);
  assert(run.cursor === 137 && run.qHistory.length === 138, '取消后必须保留 gen0..137 共 138 个商快照');
  assert(run.status === 'aborted', '会话状态应为 aborted');
  // 已完成的 137 代必须与独立 dense 链一致。
  let dense = initial.slice();
  for (let g = 1; g <= 137; g++) dense = stepDense(dense, W, H, CONWAY_RULE, 'torus').grid;
  assert(diffCount(run.expandCurrent().grid, dense) === 0, '中止时游标代展开必须与 dense gen137 一致');
  // 中止后同一 undertake 继续跑到 160，结果仍正确（取消不损坏会话）。
  const cont = await run.runTo({ targetGeneration: 160, yieldEvery: 20 });
  assert(cont.cancelled === false && cont.reachedGeneration === 160, '中止后应能继续运行到 160');
  for (let g = 138; g <= 160; g++) dense = stepDense(dense, W, H, CONWAY_RULE, 'torus').grid;
  assert(diffCount(run.expandCurrent().grid, dense) === 0, '续算到 gen160 必须与 dense 一致');
  return `批量运行 500 代在进度回调第 137 代置取消令牌：循环代首退出，实际保留到 gen137（qHistory 138 快照，status=aborted），展开与 dense gen137 逐格一致；随后同一会话续算至 gen160 仍与 dense 一致。取消只丢未来、不产假结果。`;
};

const caseJsonReload: SymCheckFn = () => {
  const W = 64;
  const H = 64;
  const initial = makeDiagonalStripeGrid(W, H, 8);
  const plan = buildSymmetryPlan(initial, W, H);
  const run = new SymmetryRun(plan, CONWAY_RULE);
  for (let g = 0; g < 25; g++) run.stepOnce();
  assert(run.cursor === 25 && run.qHistory.length === 26, '25 步后游标=25、商历史 26 快照');
  const json = serializeSymmetryRun(run, { name: 'check-reload', exportedAt: '2026-12-05T00:00:00.000Z' });
  const restored = restoreSymmetryRun(json);
  assert(restored.cursor === 25 && restored.qHistory.length === 26, '重载后游标与商历史必须恢复');
  assert(restored.plan.repCount === 8, '重载重新检出的计划必须仍是 8 代表');
  let dense = initial.slice();
  for (let g = 1; g <= 25; g++) dense = stepDense(dense, W, H, CONWAY_RULE, 'torus').grid;
  assert(diffCount(restored.expandGeneration(25).grid, dense) === 0, '重载 gen25 展开必须与 dense 一致');
  restored.stepOnce();
  dense = stepDense(dense, W, H, CONWAY_RULE, 'torus').grid;
  const restoredCursor: number = restored.cursor;
  assert(restoredCursor === 26 && diffCount(restored.expandCurrent().grid, dense) === 0, '重载后续算 gen26 必须与 dense 一致');
  // 篡改导出证明中的轨道数 → 重载交叉核对必须拒绝。
  const tampered = JSON.parse(json) as Record<string, unknown>;
  (tampered.proof as Record<string, unknown>).orbitCount = 999;
  let rejected = false;
  try {
    restoreSymmetryRun(JSON.stringify(tampered));
  } catch {
    rejected = true;
  }
  assert(rejected, '篡改 orbitCount 的对称 JSON 必须被重载核对拒绝');
  return `导出 JSON（完整初态 base64 + 轴周期 8/8 + 生成元 + 轨道 R=8/|G|=512 + 26 代商历史 + 游标 25）→ restore 重新检出计划并交叉核对周期/规模/代表坐标/8 槽映射全部通过；恢复 gen25 与 dense 一致，续算 gen26 一致；篡改 orbitCount=999 被拒绝。`;
};

const CASES: Array<{ id: string; name: string; fn: SymCheckFn }> = [
  { id: 'sym-diagonal-1000', name: '斜向 64² x-y≡0 mod8：轴8×8/块64 vs 全商8代表 + 512平移逐格核对 + 1000代全域对照', fn: caseDiagonal1000 },
  { id: 'sym-all-alive-one-rep', name: '全活环面：商一代表却有 8 个活邻（邻接重数不去重）', fn: caseAllAliveOneRep },
  { id: 'sym-empty-b0-birth', name: '全空 B0/S∅：商一代表也能出生并展开为全域', fn: caseEmptyB0OneRepBirth },
  { id: 'sym-seeded-random', name: '给定种子随机图：正确性 + 压不动保全域代表', fn: caseSeededRandomNoSymmetry },
  { id: 'sym-single-cell-break', name: '单格修改破坏平铺：旧平移失效、重建商后逐代正确', fn: caseSingleCellBreak },
  { id: 'sym-bulk-abort', name: '批量计算中止：代首取消、已完成代保留且正确、可续算', fn: caseBulkAbort },
  { id: 'sym-json-reload', name: '对称 JSON 导出/重载：证明交叉核对、游标恢复、续算一致、篡改拒绝', fn: caseJsonReload },
];

/** 运行全部对称独立检查；任一失败收集为 passed=false（不抛出），便于面板/脚本渲染。 */
export async function runSymmetryChecks(
  onProgress?: (done: number, total: number, current: string) => void,
): Promise<SymmetryCheckerReport> {
  const startedAt = new Date().toISOString();
  const checks: SymCheckResult[] = [];
  lastCost1000 = undefined;

  for (let i = 0; i < CASES.length; i++) {
    const c = CASES[i];
    onProgress?.(i, CASES.length, c.name);
    const t0 = performance.now();
    try {
      const detail = await c.fn();
      checks.push({ id: c.id, name: c.name, passed: true, detail, durationMs: performance.now() - t0 });
    } catch (err) {
      checks.push({
        id: c.id,
        name: c.name,
        passed: false,
        detail: `失败：${(err as Error)?.message ?? String(err)}`,
        durationMs: performance.now() - t0,
      });
    }
    // 让浏览器/Node 有机会刷新进度。
    await new Promise((r) => setTimeout(r, 0));
  }
  onProgress?.(CASES.length, CASES.length, '完成');

  return {
    checks,
    allPassed: checks.every((c) => c.passed),
    startedAt,
    finishedAt: new Date().toISOString(),
    cost1000: lastCost1000,
  };
}

/** 格式化为 Markdown（scripts/verify-symmetry.ts 写 docs/SYMMETRY-VERIFICATION.md 用）。 */
export function formatSymmetryReportMarkdown(report: SymmetryCheckerReport): string {
  const lines: string[] = [];
  lines.push('# 环面对称压缩 · 独立检查器报告');
  lines.push('');
  lines.push(`- 开始时间：${report.startedAt}`);
  lines.push(`- 结束时间：${report.finishedAt ?? '-'}`);
  lines.push(`- 结论：${report.allPassed ? '**全部通过 ✅**' : '**存在失败 ❌**'}`);
  lines.push(`- 检查项：${report.checks.filter((c) => c.passed).length}/${report.checks.length} 通过`);
  lines.push('');
  lines.push('| # | 检查项 | 结果 | 耗时 | 证据 / 细节 |');
  lines.push('| --- | --- | --- | --- | --- |');
  report.checks.forEach((c, i) => {
    const detail = c.detail.replace(/\|/g, '\\|').replace(/\n/g, ' ');
    lines.push(`| ${i + 1} | ${c.name} | ${c.passed ? 'PASS' : 'FAIL'} | ${c.durationMs.toFixed(1)}ms | ${detail} |`);
  });
  if (report.cost1000) {
    const c = report.cost1000;
    lines.push('');
    lines.push('## 1000 代压缩计算成本（斜向 64²，R=8 商代表）');
    lines.push('');
    lines.push('| 口径 | 商压缩路径 | 直接全域 dense |');
    lines.push('| --- | --- | --- |');
    lines.push(`| 判格/判代表合计 | ${c.quotientJudgedCells.toLocaleString()} 代表格次（每代 R=${c.reps}） | ${c.denseJudgedCells.toLocaleString()} 格次（每代 ${c.width * c.height}） |`);
    lines.push(`| 邻位槽合计 | ${c.quotientSlots.toLocaleString()} 槽次（每代 R×8，重数保留） | ${c.denseSlots.toLocaleString()} 槽次 |`);
    lines.push(`| 计算耗时 | ${c.quotientMs.toFixed(1)} ms | ${c.denseMs.toFixed(1)} ms |`);
    lines.push(`| 逐代展开耗时 | ${c.expandMs.toFixed(1)} ms（展开 ${c.expansionCells.toLocaleString()} 格次 = ${c.expansionRgbaBytes.toLocaleString()} B RGBA） | — |`);
    lines.push(`| 逐代对照不一致代数 | ${c.mismatchGenerations.length} | — |`);
    lines.push('');
    lines.push('> 展开成本单列：压缩只省“演化判定”，每代把 R 个代表展开回 W×H 完整世界供画布/核对的' +
      `${c.width * c.height * 4} B RGBA 写入与逐格对照成本始终如实记录，不隐去。`);
  }
  lines.push('');
  return lines.join('\n');
}
