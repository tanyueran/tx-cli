import { describe, expect, it } from "vitest";
import {
  buildBackgroundNotice,
  formatElapsed,
  printTaskEventLines,
} from "@tanyueran/agent-core/conversation/session/background-events";
import type { SubAgentNodeEvent } from "@tanyueran/agent-core/conversation/sub-agent/dispatcher";
import { createMockChannels } from "./helpers/mock-channels";

/**
 * 构造后台节点终态事件
 * @param {Partial<SubAgentNodeEvent> & Pick<SubAgentNodeEvent, "kind" | "nodeId">} overrides - 必填与可选字段
 * @returns {SubAgentNodeEvent} 完整事件
 */
function makeEvent(
  overrides: Partial<SubAgentNodeEvent> &
    Pick<SubAgentNodeEvent, "kind" | "nodeId">,
): SubAgentNodeEvent {
  return {
    runId: "run-1",
    preview: "调研任务",
    elapsedMs: 800,
    ...overrides,
  };
}

describe("formatElapsed", () => {
  it("不足 1 秒显示毫秒整数", () => {
    expect(formatElapsed(820)).toBe("820ms");
  });

  it("达到 1 秒显示保留一位小数的秒", () => {
    expect(formatElapsed(1000)).toBe("1.0s");
    expect(formatElapsed(1840)).toBe("1.8s");
  });
});

describe("buildBackgroundNotice", () => {
  it("完成事件携带结论与耗时", () => {
    const notice = buildBackgroundNotice([
      makeEvent({
        kind: "completed",
        nodeId: "n1",
        elapsedMs: 820,
        output: "结论全文",
      }),
    ]);

    expect(notice).toContain("[后台任务通知]");
    expect(notice).toContain("n1「调研任务」已完成（820ms），结论：");
    expect(notice).toContain("结论全文");
  });

  it("结论超长时截断并提示可用 task_status 收割全文", () => {
    const output = "长".repeat(4_100);
    const notice = buildBackgroundNotice([
      makeEvent({ kind: "completed", nodeId: "n1", output }),
    ]);

    expect(notice).toContain("结论已截断，全文 4100 字，可用 task_status 收割全文");
    expect(notice).toContain("长".repeat(4_000));
    expect(notice).not.toContain("长".repeat(4_001));
  });

  it("完成但无结论时按已停止处理", () => {
    const notice = buildBackgroundNotice([
      makeEvent({ kind: "completed", nodeId: "n1" }),
    ]);

    expect(notice).toContain("n1「调研任务」已停止，没有产出");
  });

  it("失败事件展示原因，缺省时回退未知原因", () => {
    const withError = buildBackgroundNotice([
      makeEvent({ kind: "failed", nodeId: "n1", error: "模型超时" }),
    ]);
    const withoutError = buildBackgroundNotice([
      makeEvent({ kind: "failed", nodeId: "n2" }),
    ]);

    expect(withError).toContain("n1「调研任务」失败（800ms）：模型超时");
    expect(withoutError).toContain("n2「调研任务」失败（800ms）：未知原因");
  });

  it("停止事件说明没有产出", () => {
    const notice = buildBackgroundNotice([
      makeEvent({ kind: "stopped", nodeId: "n1" }),
    ]);

    expect(notice).toContain("n1「调研任务」已停止，没有产出");
  });
});

describe("printTaskEventLines", () => {
  it("完成走 system，失败与停止走 warn，并前后留空行", () => {
    const channels = createMockChannels();

    printTaskEventLines(
      [
        makeEvent({
          kind: "completed",
          nodeId: "n1",
          elapsedMs: 820,
          output: "结论全文",
        }),
        makeEvent({ kind: "failed", nodeId: "n2", error: "模型超时" }),
        makeEvent({ kind: "stopped", nodeId: "n3" }),
      ],
      channels.output,
    );

    expect(channels.output.texts).toEqual([
      "",
      "✓ 后台任务 n1 完成（820ms）：调研任务 —— 结论 4 字，将自动带入对话",
      "✗ 后台任务 n2 失败（800ms）：模型超时",
      "■ 后台任务 n3 已停止（800ms）：调研任务",
      "",
    ]);
  });
});
