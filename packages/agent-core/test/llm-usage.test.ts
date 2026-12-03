import { describe, it, expect } from "vitest";
import {
  addUsage,
  createEmptyUsage,
  createUsageAccumulator,
  estimateCost,
  formatCost,
  formatTokenCount,
  formatUsageCost,
  formatUsageSummary,
  formatUsageSummaryWithCost,
  isEmptyUsage,
} from "@tanyueran/agent-core/llm/usage";
import type { LlmPricing, TokenUsage } from "@tanyueran/agent-core/llm/types";

/**
 * 构造测试用量
 * @param {number} inputTokens - 输入 token
 * @param {number} outputTokens - 输出 token
 * @returns {TokenUsage} 用量对象
 */
function makeUsage(inputTokens: number, outputTokens: number): TokenUsage {
  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    cachedTokens: 0,
    reasoningTokens: 0,
  };
}

describe("token 用量工具", () => {
  it("零值用量被判定为空", () => {
    expect(isEmptyUsage(createEmptyUsage())).toBe(true);
    expect(isEmptyUsage(makeUsage(1, 0))).toBe(false);
  });

  it("累加用量且不修改入参", () => {
    const base = makeUsage(100, 20);
    const delta = makeUsage(200, 30);

    const total = addUsage(base, delta);

    expect(total).toEqual(makeUsage(300, 50));
    expect(base).toEqual(makeUsage(100, 20));
  });

  it("大数值使用 k / M 紧凑单位并去掉小数尾零", () => {
    expect(formatTokenCount(0)).toBe("0");
    expect(formatTokenCount(999)).toBe("999");
    expect(formatTokenCount(1234)).toBe("1.2k");
    expect(formatTokenCount(1200.6)).toBe("1.2k");
    // 999.95k 四舍五入进位为 M，不出现「1000k」
    expect(formatTokenCount(999_950)).toBe("1M");
    expect(formatTokenCount(1_500_000)).toBe("1.5M");
    expect(formatTokenCount(2_000_000)).toBe("2M");
  });

  it("未配置单价时不估算费用", () => {
    const usage = makeUsage(1000, 500);

    expect(estimateCost(usage, undefined)).toBeUndefined();
    expect(formatUsageSummary(usage)).toBe("输入 1k · 输出 500");
  });

  it("按每百万 token 单价估算并展示费用", () => {
    const usage = makeUsage(1_000_000, 500_000);
    const pricing: LlmPricing = {
      inputPerMillion: 2,
      outputPerMillion: 4,
      currency: "¥",
    };

    expect(estimateCost(usage, pricing)).toBe(4);
    expect(formatUsageSummary(usage, pricing)).toBe(
      "输入 1M · 输出 500k · 约 ¥4.00",
    );
  });

  it("小额费用保留四位小数，支持自定义币种", () => {
    const usage = makeUsage(1000, 0);
    const pricing: LlmPricing = { inputPerMillion: 2, currency: "$" };

    expect(formatCost(0.002, "$")).toBe("$0.0020");
    expect(formatUsageSummary(usage, pricing)).toBe(
      "输入 1k · 输出 0 · 约 $0.0020",
    );
  });

  it("累计费用按每次用量发生时的单价记录，切换 Provider 后不重算历史", () => {
    const accumulator = createUsageAccumulator();
    const usage = makeUsage(1_000_000, 0);

    accumulator.add(usage, { inputPerMillion: 2, currency: "¥" });
    // 模拟 /model 切换到另一 Provider，新单价高出 10 倍
    accumulator.add(usage, { inputPerMillion: 20, currency: "$" });

    expect(accumulator.current).toEqual(makeUsage(2_000_000, 0));
    expect(accumulator.cost).toEqual({ byCurrency: { "¥": 2, $: 20 }, unpricedTokens: 0 });
    expect(formatUsageSummaryWithCost(accumulator.current, accumulator.cost)).toBe(
      "输入 2M · 输出 0 · ¥2.00 + $20.00",
    );
  });

  it("无单价的用量计入未计价 token，不混入金额", () => {
    const accumulator = createUsageAccumulator();

    accumulator.add(makeUsage(1000, 0));
    accumulator.add(makeUsage(1_000_000, 0), { inputPerMillion: 3, currency: "¥" });

    expect(accumulator.cost).toEqual({ byCurrency: { "¥": 3 }, unpricedTokens: 1000 });
    expect(formatUsageCost(accumulator.cost)).toBe("¥3.00（含未计价用量）");
    expect(
      formatUsageSummaryWithCost(accumulator.current, accumulator.cost),
    ).toBe("输入 1M · 输出 0 · 约 ¥3.00（含未计价用量）");
  });

  it("reset 同时清零用量与累计费用", () => {
    const accumulator = createUsageAccumulator();
    accumulator.add(makeUsage(1_000_000, 0), { inputPerMillion: 2, currency: "¥" });

    accumulator.reset();

    expect(accumulator.current).toEqual(createEmptyUsage());
    expect(accumulator.cost).toEqual({ byCurrency: {}, unpricedTokens: 0 });
    expect(formatUsageCost(accumulator.cost)).toBeUndefined();
  });

  it("非法单价字段按未配置处理", () => {
    const usage = makeUsage(1000, 500);
    const pricing = {
      inputPerMillion: Number.NaN,
      outputPerMillion: -1,
    } as LlmPricing;

    expect(estimateCost(usage, pricing)).toBeUndefined();
  });
});
