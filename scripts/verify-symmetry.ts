/**
 * 环面对称压缩独立检查入口：npm run verify:sym
 *
 * 运行 src/core/symmetry-check.ts 的 7 个独立场景（保持性/轨道/邻接重数/逐代全域对照/
 * 斜向样例 1000 代成本/全活一代表/全空 B0/种子随机/单格破坏/中止/JSON 重载），
 * 打印逐项证据并生成 docs/SYMMETRY-VERIFICATION.md；任一失败以非零码退出。
 * 该脚本只依赖项目内纯 TypeScript 核心，不启动浏览器。
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSymmetryChecks, formatSymmetryReportMarkdown } from '../src/core/symmetry-check';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');

async function main(): Promise<number> {
  console.log('=== 环面对称压缩 · 独立检查器 ===');
  const report = await runSymmetryChecks((done, total, current) => {
    process.stdout.write(`\r[${done}/${total}] ${current.padEnd(52)}`);
  });
  process.stdout.write('\n\n');

  for (const c of report.checks) {
    console.log(`  [${c.passed ? 'PASS' : 'FAIL'}] ${c.id} (${c.durationMs.toFixed(1)}ms)`);
    console.log(`         ${c.detail}`);
  }

  if (report.cost1000) {
    const c = report.cost1000;
    console.log('\n--- 1000 代成本（斜向 64²，R=8）---');
    console.log(
      `  商路径: 判代表 ${c.quotientJudgedCells.toLocaleString()} 格次 / 槽 ${c.quotientSlots.toLocaleString()} / ` +
      `计算 ${c.quotientMs.toFixed(1)}ms`,
    );
    console.log(
      `  dense : 判格 ${c.denseJudgedCells.toLocaleString()} / 槽 ${c.denseSlots.toLocaleString()} / ` +
      `计算 ${c.denseMs.toFixed(1)}ms`,
    );
    console.log(
      `  展开 : ${c.expansionCells.toLocaleString()} 格次 = ${c.expansionRgbaBytes.toLocaleString()} B RGBA / ` +
      `${c.expandMs.toFixed(1)}ms；不一致代 ${c.mismatchGenerations.length}`,
    );
  }

  const md = formatSymmetryReportMarkdown(report);
  const docsDir = resolve(root, 'docs');
  mkdirSync(docsDir, { recursive: true });
  writeFileSync(resolve(docsDir, 'SYMMETRY-VERIFICATION.md'), md, 'utf8');
  console.log(`\n报告已写入 docs/SYMMETRY-VERIFICATION.md (${md.length} 字符)`);

  if (!report.allPassed) {
    console.error('\nSYMMETRY CHECK FAILED');
    return 1;
  }
  console.log('\nALL SYMMETRY CHECKS PASSED');
  return 0;
}

main().then((code) => process.exit(code)).catch((err) => {
  console.error('对称检查脚本异常:', err);
  process.exit(1);
});
