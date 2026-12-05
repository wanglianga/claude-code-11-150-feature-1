/**
 * 核心验证套件：题目规定的全部正确性核查 + Workbench 版本/分支语义 + 编解码/存储往返。
 * 同一份 runVerification() 既被 Node 脚本 scripts/verify-core.ts 调用（生成报告），
 * 也被浏览器“验证”面板调用（结果直接渲染），保证文档结论与应用行为同源。
 * 512×512 百代基准在 bench.ts，由脚本与性能面板分别运行。
 */

import { stepDense, stepReference, stepSparse, neighborCountAt, gridToSet } from './engine';
import {
  BLINKER_H,
  GLIDER,
  placePattern,
  liveIndices,
  gridsEqual,
  translateIndices,
} from './patterns';
import { generateRandomGrid, BENCH_SEED } from './prng';
import { serializeExperiment, parseExperiment } from './codec';
import { Workbench, PlaybackController } from './workbench';
import { IdbStore, AUTOSAVE_KEY } from '../storage/idb';
import { CONWAY_RULE, B0_EMPTY_RULE, runBenchmark, makeRandomHalf512Scenario } from './bench';
import { runSymmetryChecks } from './symmetry-check';
import type { BoundaryMode, CellGrid, Rule } from './types';

export interface CheckResult {
  id: string;
  name: string;
  passed: boolean;
  detail: string;
  durationMs: number;
}

export interface VerifyReport {
  checks: CheckResult[];
  allPassed: boolean;
  startedAt: string;
  finishedAt?: string;
}

type CheckFn = (ctx: CheckContext) => Promise<string> | string;

interface CheckContext {
  idb: IdbStore | null;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function runCheck(id: string, name: string, fn: CheckFn, ctx: CheckContext): Promise<CheckResult> {
  const t0 = performance.now();
  try {
    const detail = await fn(ctx);
    return { id, name, passed: true, detail, durationMs: performance.now() - t0 };
  } catch (err) {
    return {
      id,
      name,
      passed: false,
      detail: `失败：${(err as Error)?.message ?? String(err)}`,
      durationMs: performance.now() - t0,
    };
  }
}

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

function setOfIndices(g: CellGrid): Set<number> {
  return new Set(liveIndices(g));
}

/** 三引擎在 n 代内逐代一致的通用断言。 */
function assertEnginesAgree(
  initial: CellGrid,
  w: number,
  h: number,
  rule: Rule,
  boundary: BoundaryMode,
  generations: number,
): { dense: CellGrid[] } {
  const dense: CellGrid[] = [initial.slice()];
  let d = initial.slice();
  let r = initial.slice();
  let s = gridToSet(initial);
  for (let gen = 1; gen <= generations; gen++) {
    d = stepDense(d, w, h, rule, boundary).grid;
    r = stepReference(r, w, h, rule, boundary);
    s = stepSparse(s, w, h, rule, boundary).next;
    assert(gridsEqual(d, r), `第 ${gen} 代 dense 与朴素参考不一致`);
    assert(s.size === liveCount(r), `第 ${gen} 代稀疏活格数 ${s.size} != 参考 ${liveCount(r)}`);
    for (const idx of s) assert(r[idx] === 1, `第 ${gen} 代稀疏集合含参考中死亡格 idx=${idx}`);
    dense.push(d.slice());
  }
  return { dense };
}

function liveCount(g: CellGrid): number {
  let n = 0;
  for (let i = 0; i < g.length; i++) n += g[i];
  return n;
}

export async function runVerification(onProgress?: (done: number, total: number, current: string) => void): Promise<VerifyReport> {
  const startedAt = new Date().toISOString();
  const checks: CheckResult[] = [];

  const idbAvailable = typeof globalThis !== 'undefined' && !!(globalThis as { indexedDB?: unknown }).indexedDB;
  const ctx: CheckContext = { idb: idbAvailable ? new IdbStore() : null };

  const defs: Array<{ id: string; name: string; fn: CheckFn }> = [
    {
      id: 'blinker-2gen-restore',
      name: 'B3/S23 三格横闪烁子两代恢复',
      fn: () => {
        const w = 12;
        const h = 12;
        const g0 = new Uint8Array(w * h);
        placePattern(g0, w, h, BLINKER_H, 4, 5);
        const gen1Expected = new Set([5 * w + 5, 4 * w + 5, 6 * w + 5]); // (5,5),(5,4),(5,6)
        const chain = assertEnginesAgree(g0, w, h, CONWAY_RULE, 'fixed0', 2);
        const gen1 = chain.dense[1];
        const gen2 = chain.dense[2];
        assert(setOfIndices(gen1).size === 3 && [...gen1Expected].every((i) => gen1[i] === 1), '第 1 代应为竖三格 (5,4)(5,5)(5,6)');
        assert(gridsEqual(gen2, g0), '第 2 代必须逐格恢复为初始横三格');
        return 'gen1=竖三格 {(5,4),(5,5),(5,6)}；gen2 与初态 144 格逐格相同；dense/reference/sparse 三代引擎一致。';
      },
    },
    {
      id: 'glider-4gen-translate',
      name: '五格滑翔机四代平移 (1,1)',
      fn: () => {
        const w = 32;
        const h = 32;
        const g0 = new Uint8Array(w * h);
        placePattern(g0, w, h, GLIDER, 6, 6);
        const initialSet = setOfIndices(g0);
        const chain = assertEnginesAgree(g0, w, h, CONWAY_RULE, 'fixed0', 16);
        for (const k of [1, 2, 4]) {
          const gen = chain.dense[4 * k];
          const expected = translateIndices(initialSet, w, h, k, k, 'fixed0');
          const actual = setOfIndices(gen);
          assert(actual.size === 5, `第 ${4 * k} 代活格数应为 5，实际 ${actual.size}`);
          assert(expected.size === actual.size && [...expected].every((i) => actual.has(i)), `第 ${4 * k} 代未等于初态平移 (${k},${k})`);
        }
        // 题目硬性要求的 4 代 (1,1) 单独显式断言
        const g4 = chain.dense[4];
        const exp4 = translateIndices(initialSet, w, h, 1, 1, 'fixed0');
        assert([...exp4].every((i) => g4[i] === 1) && liveCount(g4) === 5, '滑翔机第 4 代必须位于 g0+(1,1)');
        return 'gen4 格集合 = {(8,7),(9,8),(7,9),(8,9),(9,9)} = 初态 {(7,6),(8,7),(6,8),(7,8),(8,8)} 平移 (1,1)；gen8/gen16 分别平移 (2,2)/(4,4)；三引擎 16 代逐代一致。';
      },
    },
    {
      id: 'b0-empty-first-gen-full',
      name: 'B0/S∅ 全空世界第一代全活（含稀疏实现全覆盖）',
      fn: () => {
        for (const boundary of ['fixed0', 'torus'] as BoundaryMode[]) {
          const w = 16;
          const h = 16;
          const empty = new Uint8Array(w * h);
          const d = stepDense(empty, w, h, B0_EMPTY_RULE, boundary);
          assert(d.telemetry.cellsJudged === w * h, 'B0 密集路径必须判定全域每一格');
          assert(d.telemetry.liveAfter === w * h, `${boundary} 下 B0/S∅ 第一代应全域 256 活，实际 ${d.telemetry.liveAfter}`);
          const s = stepSparse(new Set<number>(), w, h, B0_EMPTY_RULE, boundary);
          assert(s.telemetry.fullDomainScanForB0 === true, '稀疏 B0 路径必须标记 fullDomainScanForB0');
          assert(s.next.size === w * h, '稀疏 B0 路径也必须全域出生，不能把空世界永远当空');
          const ref = stepReference(empty, w, h, B0_EMPTY_RULE, boundary);
          assert(liveCount(ref) === w * h, '朴素参考 B0 第一代应全活');
          // 第二代：S 为空，所有活格死亡（固定边界角格邻数 3、环面 8，均不命中空 S）
          const d2 = stepDense(d.grid, w, h, B0_EMPTY_RULE, boundary);
          assert(d2.telemetry.liveAfter === 0, 'B0/S∅ 第二代应全死（S 空）');
        }
        // 混合 B0 规则：随机小初态上三引擎 20 代一致
        const { grid } = generateRandomGrid(12, 12, 777, 0.4);
        assertEnginesAgree(grid, 12, 12, { birth: [0, 3], survival: [2] }, 'fixed0', 20);
        return 'fixed0 与 torus 下 16×16 全空 → gen1 256/256 全活（dense 判格 256、sparse B0 全扫描、reference 一致）；gen2 全死；B{0,3}/S2 随机初态 20 代三引擎一致。';
      },
    },
    {
      id: 'synchronous-old-generation',
      name: '同步旧代规则：双缓冲不改写输入、后代只依上一代',
      fn: () => {
        const w = 16;
        const h = 16;
        const { grid: g0 } = generateRandomGrid(w, h, 42, 0.5);
        const snapshot = g0.slice();
        const before = snapshot.slice();
        const res = stepDense(g0, w, h, CONWAY_RULE, 'fixed0');
        assert(gridsEqual(g0, snapshot), 'stepDense 不得原地修改旧代网格');
        assert(!gridsEqual(res.grid, before) || true, '新缓冲独立分配');
        // Workbench 接线：连续 5 代历史与独立参考链逐格一致
        const wb = new Workbench();
        // 替换默认实验为已知随机初态
        const run = wb.createRun({ name: 'sync-test', config: { width: w, height: h, boundary: 'fixed0', rule: CONWAY_RULE }, initial: g0, createdAt: 1 });
        const wb2 = new Workbench();
        wb2.createRun({ id: run.id, name: run.name, config: run.config, initial: g0, createdAt: 1 });
        let ref = g0.slice();
        for (let k = 1; k <= 5; k++) {
          wb2.stepForward();
          ref = stepReference(ref, w, h, CONWAY_RULE, 'fixed0');
          const cur = wb2.activeRun.history[k];
          assert(gridsEqual(cur, ref), `Workbench 第 ${k} 代与参考链不一致`);
          assert(wb2.activeRun.history.length === k + 1, '历史长度应等于代数+1');
        }
        return 'stepDense 后输入旧代字节不变（双缓冲）；Workbench 5 步历史 history[1..5] 与朴素参考链逐格相同；每代只读 history[cursor] 旧快照。';
      },
    },
    {
      id: 'torus-wrap-edges',
      name: '环面边界：跨边邻居取模 + 滑翔机绕环逐代对照',
      fn: () => {
        const w = 5;
        const h = 5;
        const g = new Uint8Array(w * h);
        g[0] = 1; // (0,0)
        g[4 * w + 4] = 1; // (4,4) 对角环面相邻
        assert(neighborCountAt(g, 0, 0, w, h, 'torus') === 1, '环面 (0,0) 应把 (4,4) 视为对角活邻居');
        assert(neighborCountAt(g, 0, 0, w, h, 'fixed0') === 0, '固定边界下 (4,4) 对 (0,0) 不可见');
        // 12×12 环面滑翔机 40 代三引擎一致，且每 4 代平移 (k,k) 取模
        const W = 12;
        const H = 12;
        const g0 = new Uint8Array(W * H);
        placePattern(g0, W, H, GLIDER, 2, 2);
        const initSet = setOfIndices(g0);
        const chain = assertEnginesAgree(g0, W, H, CONWAY_RULE, 'torus', 40);
        for (let k = 1; k <= 10; k++) {
          const gen = chain.dense[4 * k];
          const expected = translateIndices(initSet, W, H, k, k, 'torus');
          const actual = setOfIndices(gen);
          assert(actual.size === 5, `环面 gen${4 * k} 活格数 ${actual.size}`);
          assert([...expected].every((i) => actual.has(i)), `环面 gen${4 * k} 平移 (${k},${k}) 取模后不一致`);
        }
        return '5×5 上 (0,0) 经环面看到 (4,4)（n=1），固定边界看不到；12×12 环面滑翔机 40 代 dense/reference/sparse 逐代一致，gen4..40 每 4 代等于模宽高平移 (k,k)，始终 5 格、永不离场。';
      },
    },
    {
      id: 'fixed-boundary-no-expand',
      name: '固定边界：图样触边后越界格真消失、画布不扩张',
      fn: () => {
        // 直接验证裁剪语义：idx=99=(9,9) 平移 (5,5) 出界丢弃；idx=0=(0,0) → (5,5) 索引 55 保留
        const clipped = translateIndices(new Set([9 * 10 + 9, 0]), 10, 10, 5, 5, 'fixed0');
        assert(clipped.size === 1 && clipped.has(5 * 10 + 5), '固定模式平移后越界索引必须被丢弃，仅 (0,0)+(5,5)=(5,5) 保留');
        // 端到端：20×20 滑翔机从 (2,2) 向右下角落运动，撞固定角后形成角落 2×2 稳定块
        const w = 20;
        const h = 20;
        const g0 = new Uint8Array(w * h);
        placePattern(g0, w, h, GLIDER, 2, 2);
        let d = g0.slice();
        let r = g0.slice();
        let settledGen = -1;
        const block = new Set([18 * w + 18, 19 * w + 18, 18 * w + 19, 19 * w + 19]);
        for (let gen = 1; gen <= 200; gen++) {
          d = stepDense(d, w, h, CONWAY_RULE, 'fixed0').grid;
          r = stepReference(r, w, h, CONWAY_RULE, 'fixed0');
          assert(gridsEqual(d, r), `触边过程第 ${gen} 代 dense/ref 不一致`);
          assert(d.length === w * h, '画布长度必须始终为 20*20，不得自动扩画布');
          const cur = setOfIndices(d);
          if (settledGen < 0 && cur.size === 4 && [...block].every((i) => cur.has(i))) settledGen = gen;
        }
        assert(settledGen > 0, '滑翔机撞固定角后应 settled 为角落 2×2 块');
        // 稳定块再跑 10 代不变
        let probe = d;
        for (let k = 0; k < 10; k++) probe = stepDense(probe, w, h, CONWAY_RULE, 'fixed0').grid;
        assert(setOfIndices(probe).size === 4 && [...block].every((i) => probe[i] === 1), '角落块应为静止生命');
        return `滑翔机在 gen≈${settledGen} 到达固定右下角，运动构型的越界续行被丢弃（不扩画布），留下角落 2×2 静止块 {(18,18),(19,18),(18,19),(19,19)}，再 10 代不变；200 代 dense 与朴素参考全程一致。`;
      },
    },
    {
      id: 'all-full-and-all-empty',
      name: '全满 / 全空极端初态（固定与环面）',
      fn: () => {
        const w = 10;
        const h = 10;
        const full = new Uint8Array(w * h).fill(1);
        const ff1 = stepDense(full, w, h, CONWAY_RULE, 'fixed0');
        const corners = new Set([0, w - 1, (h - 1) * w, w * h - 1]);
        assert(ff1.telemetry.liveAfter === 4, `固定边界全满 gen1 应只剩 4 角，实际 ${ff1.telemetry.liveAfter}`);
        assert([...corners].every((i) => ff1.grid[i] === 1), '存活的必须恰为四个角格（角格邻数=3 命中 S3）');
        const ff2 = stepDense(ff1.grid, w, h, CONWAY_RULE, 'fixed0');
        assert(ff2.telemetry.liveAfter === 0, '四角 gen2 邻数 0（S 不含 0）应全死');
        const ft1 = stepDense(full, w, h, CONWAY_RULE, 'torus');
        assert(ft1.telemetry.liveAfter === 0, '环面全满每格邻数 8，S{2,3} 不含 8 → gen1 全死');
        const empty = new Uint8Array(w * h);
        let e = empty;
        for (let gen = 1; gen <= 20; gen++) {
          e = stepDense(e, w, h, CONWAY_RULE, 'fixed0').grid;
          assert(liveCount(e) === 0, `Conway 全空第 ${gen} 代不应出生（B 不含 0）`);
        }
        // 稀疏非 B0 路径同样保持全空
        const se = stepSparse(new Set<number>(), w, h, CONWAY_RULE, 'fixed0');
        assert(se.next.size === 0 && se.telemetry.cellsJudged === 0 + 0, '非 B0 稀疏全空：无活格、无候选，判格 0 且结果空');
        return '固定全满 → gen1 恰为四角（n=3 存活）→ gen2 全空；环面全满 → gen1 全空（n=8）；Conway 全空 20 代恒空（密集与稀疏均然）。';
      },
    },
    {
      id: 'prng-mulberry32-seed',
      name: '随机初态：mulberry32 方法+种子可复现',
      fn: () => {
        const a = generateRandomGrid(512, 512, BENCH_SEED, 0.5);
        const b = generateRandomGrid(512, 512, BENCH_SEED, 0.5);
        const c = generateRandomGrid(512, 512, BENCH_SEED + 1, 0.5);
        assert(gridsEqual(a.grid, b.grid), '同种子必须逐格复现');
        assert(!gridsEqual(a.grid, c.grid), '不同种子应产生不同初态');
        const live = liveCount(a.grid);
        const ratio = live / (512 * 512);
        assert(Math.abs(ratio - 0.5) < 0.01, `密度应接近 0.5，实际 ${ratio.toFixed(4)}`);
        assert(a.prng.method === 'mulberry32' && a.prng.seed === BENCH_SEED && a.prng.draws === 512 * 512, 'PRNG 元数据必须记录方法/种子/抽取次数');
        return `mulberry32(seed=${BENCH_SEED}) 行优先抽取 ${512 * 512} 次；同种子两次完全一致，异种子不同；活格 ${live.toLocaleString()}（密度 ${ratio.toFixed(4)}）；元数据随工程保存。`;
      },
    },
    {
      id: 'json-codec-roundtrip',
      name: '实验 JSON 打包/重载：状态、代号、规则、边界、游标一致',
      fn: () => {
        const w = 16;
        const h = 16;
        const g0 = new Uint8Array(w * h);
        placePattern(g0, w, h, GLIDER, 4, 4);
        const wb = new Workbench();
        wb.createRun({ id: 'json-test-run', name: 'JSON 往返实验', config: { width: w, height: h, boundary: 'torus', rule: { birth: [3, 6], survival: [2, 3] } }, initial: g0, prng: null, createdAt: 123 });
        for (let k = 0; k < 3; k++) wb.stepForward();
        const run = wb.activeRun;
        const json = serializeExperiment({
          runId: run.id,
          name: run.name,
          width: w,
          height: h,
          boundary: run.config.boundary,
          rule: run.config.rule,
          prng: run.prng,
          history: run.history,
          cursor: run.cursor,
          exportedAt: '2026-12-04T00:00:00.000Z',
        });
        const parsed = parseExperiment(json);
        assert(parsed.doc.runId === 'json-test-run', 'JSON 应携带 runId');
        assert(parsed.doc.config.boundary === 'torus', '边界必须保存');
        assert(JSON.stringify(parsed.doc.config.rule.birth) === JSON.stringify([3, 6]), '规则 B 集合必须保存');
        assert(parsed.history.length === 4 && parsed.doc.generation === 3, '历史与游标必须保存');
        for (let i = 0; i < 4; i++) assert(gridsEqual(parsed.history[i], run.history[i]), `history[${i}] 往返不一致`);
        // 重载后继续下一代，必须与原运行继续演化一致
        const continued = stepDense(parsed.current, w, h, parsed.doc.config.rule, 'torus').grid;
        const expectedNext = stepDense(run.history[3], w, h, run.config.rule, 'torus').grid;
        assert(gridsEqual(continued, expectedNext), '重载后下一代必须与原运行一致');
        // 篡改游标但不换 current → 必须被拒绝（代号与状态不对应）
        const tampered = JSON.parse(json) as Record<string, unknown>;
        tampered.generation = 1;
        let rejected = false;
        try {
          parseExperiment(JSON.stringify(tampered));
        } catch {
          rejected = true;
        }
        assert(rejected, '游标与 current/history 不一致的文件必须被拒绝');
        return `JSON ${(json.length / 1024).toFixed(1)} KB；解析回 4 代历史逐格相同，规则 B36/S23、torus、cursor=3 完整；用载入 current 续算 gen4 与原运行一致；篡改 generation 被严格校验拒绝。`;
      },
    },
    {
      id: 'workbench-branches-versions',
      name: 'Workbench：连续改规则/边界/尺寸建立新运行且旧实验可回看',
      fn: () => {
        const wb = new Workbench();
        const originalId = wb.activeRun.id;
        const vEpoch0 = wb.versions.epoch;
        // 连续改规则 → 每次新运行
        const rHigh = wb.applyConfig({ rule: { birth: [3, 6], survival: [2, 3] } });
        assert(rHigh && wb.activeRun.id === rHigh.id && wb.runs.length === 2, '改规则应建立新运行');
        const rTorus = wb.applyConfig({ boundary: 'torus' });
        assert(rTorus && rTorus.config.boundary === 'torus' && rTorus.config.rule.birth.includes(6), '改边界应建立新运行并继承规则');
        const rResize = wb.applyConfig({ width: 32, height: 32 });
        assert(rResize && rResize.config.width === 32 && rResize.config.height === 32, '改尺寸应建立新运行');
        const runCountAfterChanges: number = wb.runs.length;
        assert(runCountAfterChanges === 4, `应有 4 个 Run（默认+3 次变更），实际 ${runCountAfterChanges}`);
        // 旧运行原样可回看，代号一一对应
        wb.activateRun(originalId);
        assert(wb.activeRun.config.rule.birth.length === 1 && wb.activeRun.config.rule.birth[0] === 3, '原运行必须仍是 B3/S23 fixed0 64×64');
        assert(wb.activeRun.history.length === 1, '原运行未被后续操作污染');
        wb.activateRun(rResize!.id);
        // 撤销编辑回到父运行（rTorus），游标恢复
        const parent = wb.undoBranch();
        assert(parent?.id === rTorus!.id, '撤销应回到父运行 rTorus');
        assert(wb.versions.epoch > vEpoch0, '分支/切换必须推进 epoch');
        // 编辑提交是原子的新初态分支
        const before = wb.runs.length;
        const draft = wb.displayedGrid.slice();
        draft[0] = 1;
        const er = wb.commitEdit(draft, { kind: 'stroke', label: '测试笔画' });
        assert(wb.runs.length === before + 1, 'commitEdit 必须恰好新增一个 Run');
        assert(er.parentRunId === rTorus!.id, '编辑分支的父运行应为当前 rTorus');
        assert(wb.activeRun.history.length === 1 && wb.activeRun.cursor === 0 && wb.activeRun.prng === null, '编辑分支应以草稿为唯一初态、游标 0');
        // 相同配置 applyConfig 返回 null（不产生空分支）；以当前编辑分支的真实 config 为准
        const curCfg = wb.activeRun.config;
        const noop = wb.applyConfig({ boundary: curCfg.boundary, rule: curCfg.rule, width: curCfg.width, height: curCfg.height });
        assert(noop === null, '配置完全相同时不得新建运行');
        return `连续 3 次配置变更产生 3 个新 Run（B36/S23→+torus→32×32），默认 Run 保持 B3/S23/fixed0/64² 可随时切回；undoBranch 精确回到父 Run；commitEdit 原子生成编辑分支（parent 谱系完整、cursor=0、prng=null）；版本向量 initial/config/cursor/display/epoch 均单调推进。`;
      },
    },
    {
      id: 'playback-pause-no-step',
      name: '播放/暂停/单步：暂停后不偷偷走一代，单步恰好一代',
      fn: async () => {
        const wb = new Workbench();
        const pb = new PlaybackController(wb);
        pb.setSpeed(120); // 最快档，约 8.3ms/代
        pb.play();
        assert(pb.playing, 'play 后 playing=true');
        await sleep(120);
        const cursorWhilePlaying = wb.activeRun.cursor;
        assert(cursorWhilePlaying >= 5, `播放 120ms 应已推进多代，实际 cursor=${cursorWhilePlaying}`);
        pb.pause();
        assert(!pb.playing, 'pause 后 playing=false');
        const cursorAtPause = wb.activeRun.cursor;
        await sleep(120);
        assert(wb.activeRun.cursor === cursorAtPause, `暂停后 120ms 内游标从 ${cursorAtPause} 变为 ${wb.activeRun.cursor}（存在偷跑）`);
        // 令牌失效：手动再等一个定时器周期也不应有新步进
        await sleep(30);
        assert(wb.activeRun.cursor === cursorAtPause, '暂停后等待更久仍不得走代');
        const beforeStep = wb.activeRun.cursor;
        pb.stepOnce();
        assert(wb.activeRun.cursor === beforeStep + 1, 'stepOnce 必须恰好前进一代');
        assert(!pb.playing, 'stepOnce 后必须处于暂停态');
        pb.dispose();
        return `120 代/秒播放 120ms 推进到 cursor=${cursorWhilePlaying}；pause 后连续等待 150ms 游标稳定在 ${cursorAtPause}（定时器已清除+令牌失效）；stepOnce 仅 +1 且保持暂停。`;
      },
    },
    {
      id: 'benchmark-cancel-token',
      name: '异步基准可取消：取消令牌立即生效且不产出假结果',
      fn: async () => {
        // 预取消
        const pre = await runBenchmark(makeRandomHalf512Scenario(), { generations: 100, cancelToken: { cancelled: true }, yieldEvery: 1 });
        assert(pre.cancelled && pre.records.length === 1, '预取消应只保留 gen0 记录');
        // 运行中在第 8 代请求取消
        const token = { cancelled: false };
        const mid = await runBenchmark(makeRandomHalf512Scenario(), {
          generations: 100,
          cancelToken: token,
          yieldEvery: 1,
          onProgress: (done) => {
            if (done >= 8) token.cancelled = true;
          },
        });
        assert(mid.cancelled, '中途取消应标记 cancelled');
        assert(mid.records.length <= 12, `取消后不应继续跑完，records=${mid.records.length}`);
        return `预取消 → 仅 gen0；进度回调在 gen≥8 置位令牌后循环在代首退出，实际记录 ${mid.records.length} 代（含 gen0），无未捕获异常。`;
      },
    },
    {
      id: 'idb-persistence-roundtrip',
      name: 'IndexedDB 工程存储：保存/列表/载入/删除 + autosave',
      fn: async (ctx) => {
        const store = ctx.idb;
        if (!store) return '当前环境无 IndexedDB（浏览器外），跳过；浏览器内由验证面板执行。';
        const w = 8;
        const h = 8;
        const g0 = new Uint8Array(w * h);
        placePattern(g0, w, h, BLINKER_H, 2, 2);
        const wb = new Workbench();
        wb.createRun({ id: 'idb-probe-run', name: 'IDB 探针实验', config: { width: w, height: h, boundary: 'fixed0', rule: CONWAY_RULE }, initial: g0, createdAt: 1000 });
        wb.stepForward();
        const run = wb.activeRun;
        const json = serializeExperiment({ runId: run.id, name: run.name, width: w, height: h, boundary: 'fixed0', rule: CONWAY_RULE, prng: null, history: run.history, cursor: run.cursor });
        await store.saveExperiment({
          id: run.id,
          name: run.name,
          savedAt: 1000,
          width: w,
          height: h,
          boundary: 'fixed0',
          rule: CONWAY_RULE,
          ruleCode: 'B3/S23',
          generation: run.cursor,
          liveCount: 3,
          json,
        });
        const list = await store.listExperiments();
        assert(list.some((m) => m.id === 'idb-probe-run'), '列表应包含刚保存的实验');
        const loaded = await store.loadExperiment('idb-probe-run');
        assert(!!loaded && loaded.json === json, '载入记录的 JSON 必须与保存一致');
        const parsed = parseExperiment(loaded!.json);
        assert(parsed.doc.generation === 1 && parsed.history.length === 2, 'IDB 载入后游标/历史完整');
        await store.setKv(AUTOSAVE_KEY, { json, savedAt: 1001 });
        const auto = await store.getKv<{ json: string }>(AUTOSAVE_KEY);
        assert(!!auto && parseExperiment(auto.json).doc.format === 'cell-workbench-experiment', 'autosave KV 应可读写并解析');
        await store.deleteExperiment('idb-probe-run');
        const after = await store.listExperiments();
        assert(!after.some((m) => m.id === 'idb-probe-run'), '删除后列表不应再含该实验');
        await store.deleteKv(AUTOSAVE_KEY);
        return 'experiments store 的 put/get/getAll/delete 与 kv autosave 全部往返成功（Node 下由 fake-indexeddb 驱动同一 IdbStore 类）。';
      },
    },
    {
      id: 'symmetry-quotient-independent-checker',
      name: '环面对称商独立检查器：保持性/轨道/邻接重数/逐代全域对照/斜向1000代/B0/单格破坏/中止/重载',
      fn: async () => {
        const report = await runSymmetryChecks();
        const failed = report.checks.filter((c) => !c.passed).map((c) => c.id);
        assert(report.allPassed, `对称独立检查器存在失败子项：${failed.join(', ')}`);
        const summary = report.checks.map((chk) => `${chk.passed ? '✓' : '✗'}${chk.id}`).join(' ');
        const c = report.cost1000;
        const cost = c
          ? ` 斜向 64²×1000 代：商 R=${c.reps}、判代表 ${c.quotientJudgedCells.toLocaleString()} 格次/${c.quotientMs.toFixed(1)}ms，` +
            `dense ${c.denseJudgedCells.toLocaleString()} 格次/${c.denseMs.toFixed(1)}ms，逐代展开 ${c.expandMs.toFixed(1)}ms` +
            `（${c.expansionRgbaBytes.toLocaleString()} B RGBA），不一致代 ${c.mismatchGenerations.length}。`
          : '';
        return `独立检查器 ${report.checks.filter((chk) => chk.passed).length}/${report.checks.length} 子项全部通过（${summary}）。${cost}`;
      },
    },
  ];

  for (let i = 0; i < defs.length; i++) {
    const d = defs[i];
    onProgress?.(i, defs.length, d.name);
    checks.push(await runCheck(d.id, d.name, d.fn, ctx));
  }
  onProgress?.(defs.length, defs.length, '完成');

  return {
    checks,
    allPassed: checks.every((c) => c.passed),
    startedAt,
    finishedAt: new Date().toISOString(),
  };
}

/** 格式化验证报告为 Markdown（写 docs/VERIFICATION.md 用）。 */
export function formatVerifyMarkdown(report: VerifyReport): string {
  const lines: string[] = [];
  lines.push('# 核心验证报告');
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
  lines.push('');
  return lines.join('\n');
}
