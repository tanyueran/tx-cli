/**
 * 按包校验覆盖率：全局阈值会掩盖某个包的短板（例如 core 很高时 CLI 很低仍能通过），
 * 因此对每个包分别设置最低门槛。需在 vitest 生成 coverage/coverage-summary.json 后运行。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SUMMARY_PATH = resolve(REPO_ROOT, "coverage/coverage-summary.json");

/** 各包最低覆盖率门槛（百分比） */
const THRESHOLDS = {
  "agent-common": { lines: 90, branches: 80, functions: 95 },
  "agent-core": { lines: 85, branches: 80, functions: 85 },
  "agent-scaffold": { lines: 85, branches: 78, functions: 85 },
  cli: { lines: 60, branches: 55, functions: 58 },
};

/** 覆盖率指标在汇总中的字段名 */
const METRICS = ["lines", "branches", "functions"];

/**
 * 从覆盖率汇总中按包聚合已覆盖行数与总行数
 * @param {Record<string, any>} summary - vitest 输出的 coverage-summary.json
 * @returns {Record<string, Record<string, { covered: number; total: number }>>} 包 -> 指标 -> 覆盖统计
 */
function aggregateByPackage(summary) {
  const packages = {};
  for (const [filePath, metrics] of Object.entries(summary)) {
    if (filePath === "total") {
      continue;
    }
    const matched = filePath.match(/packages\/([^/]+)\/src\//);
    if (!matched) {
      continue;
    }
    const packageName = matched[1];
    packages[packageName] ??= {};
    for (const metric of METRICS) {
      packages[packageName][metric] ??= { covered: 0, total: 0 };
      packages[packageName][metric].covered += metrics[metric].covered;
      packages[packageName][metric].total += metrics[metric].total;
    }
  }
  return packages;
}

/**
 * 计算百分比并保留两位小数
 * @param {{ covered: number; total: number }} item - 覆盖统计
 * @returns {number} 百分比；分母为 0 时返回 100
 */
function percentOf(item) {
  return item.total === 0 ? 100 : (item.covered / item.total) * 100;
}

const summary = JSON.parse(readFileSync(SUMMARY_PATH, "utf8"));
const packages = aggregateByPackage(summary);
const failures = [];

for (const [packageName, thresholds] of Object.entries(THRESHOLDS)) {
  const metrics = packages[packageName];
  if (!metrics) {
    failures.push(`${packageName}: 未在覆盖率报告中找到该包`);
    continue;
  }
  const parts = [];
  for (const metric of METRICS) {
    const actual = percentOf(metrics[metric]);
    const required = thresholds[metric];
    parts.push(`${metric} ${actual.toFixed(2)}% (要求 ≥${required}%)`);
    if (actual < required) {
      failures.push(`${packageName}: ${metric} ${actual.toFixed(2)}% < ${required}%`);
    }
  }
  console.log(`${packageName}: ${parts.join("，")}`);
}

if (failures.length > 0) {
  console.error("\n按包覆盖率未达标：");
  for (const failure of failures) {
    console.error(`- ${failure}`);
  }
  process.exit(1);
}

console.log("\n按包覆盖率检查通过");
