import { beforeEach, describe, expect, it, vi } from "vitest";
import { runOneShotConversation } from "@tanyueran/agent-core/conversation/one-shot";
import type { ConversationRuntime } from "@tanyueran/agent-core/conversation/session/runtime";
import type { LlmConfig, TokenUsage } from "@tanyueran/agent-core/llm/types";
import { createMockChannels } from "./helpers/mock-channels";

/** 会话运行时、子 Agent 装配与回合执行的桩函数 */
const {
  createRuntimeMock,
  disposeRuntimeMock,
  attachMock,
  executeTurnMock,
} = vi.hoisted(() => ({
  createRuntimeMock: vi.fn(),
  disposeRuntimeMock: vi.fn(),
  attachMock: vi.fn(),
  executeTurnMock: vi.fn(),
}));

vi.mock("@tanyueran/agent-core/conversation/session/runtime", () => ({
  createConversationRuntime: createRuntimeMock,
  disposeConversationRuntime: disposeRuntimeMock,
}));

vi.mock("@tanyueran/agent-core/conversation/sub-agent/attach", () => ({
  attachSubAgentIfEnabled: attachMock,
}));

vi.mock("@tanyueran/agent-core/conversation/loop/execute-turn", () => ({
  executeConversationTurn: executeTurnMock,
}));

/** 最小 LLM 配置 */
const llmConfig: LlmConfig = {
  apiKey: "sk-test",
  baseUrl: "https://api.example.com/v1",
  model: "test-model",
};

/** 单次会话模式配置 */
const modeConfig = {
  basePrompt: "基础人设",
  modeLabel: "对话模式",
  defaultThinkingLevel: "medium",
  subAgentEnabled: false,
} as const;

/** 构造模拟用量 */
function makeUsage(inputTokens: number, outputTokens: number): TokenUsage {
  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    cachedTokens: 0,
    reasoningTokens: 0,
  };
}

/** 构造会话运行时桩 */
function makeRuntime(): ConversationRuntime {
  return {
    mcpManager: undefined,
    sandbox: undefined,
    assembly: {
      systemPrompt: "系统提示",
      tools: [],
      advertisedTools: [],
      catalog: { list: () => [] },
      scanWarnings: ["扫描警告"],
    },
    mcpSummary: undefined,
    bootWarnings: ["引导警告"],
  } as unknown as ConversationRuntime;
}

beforeEach(() => {
  vi.clearAllMocks();
  disposeRuntimeMock.mockResolvedValue(undefined);
  attachMock.mockReturnValue({});
  createRuntimeMock.mockResolvedValue(makeRuntime());
  executeTurnMock.mockImplementation(
    async (options: { onUsage?: (usage: TokenUsage) => void }) => {
      options.onUsage?.(makeUsage(100, 20));
      return "回答";
    },
  );
});

describe("runOneShotConversation", () => {
  it("输出装配警告与本次用量后释放运行时", async () => {
    const channels = createMockChannels();

    await runOneShotConversation({
      llmConfig,
      modeConfig,
      userInput: "你好",
      channels,
    });

    expect(channels.output.texts).toEqual(
      expect.arrayContaining(["扫描警告", "引导警告"]),
    );
    const usageRecord = channels.output.records.find(
      (record) => record.usage !== undefined,
    );
    expect(usageRecord?.usage?.rows[0]?.label).toBe("本次");
    expect(usageRecord?.usage?.rows[0]?.usage).toEqual(makeUsage(100, 20));
    expect(disposeRuntimeMock).toHaveBeenCalledTimes(1);
    expect(attachMock).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false, backgroundEnabled: false }),
    );
  });

  it("无有效用量时不输出用量表格，但仍补换行释放运行时", async () => {
    executeTurnMock.mockImplementation(async () => "回答");
    const channels = createMockChannels();

    await runOneShotConversation({
      llmConfig,
      modeConfig,
      userInput: "你好",
      channels,
    });

    expect(
      channels.output.records.some((record) => record.usage !== undefined),
    ).toBe(false);
    expect(disposeRuntimeMock).toHaveBeenCalledTimes(1);
  });

  it("回合执行失败时异常上抛且仍释放运行时", async () => {
    executeTurnMock.mockRejectedValue(new Error("模型调用失败"));
    const channels = createMockChannels();

    await expect(
      runOneShotConversation({
        llmConfig,
        modeConfig,
        userInput: "你好",
        channels,
      }),
    ).rejects.toThrow("模型调用失败");

    expect(disposeRuntimeMock).toHaveBeenCalledTimes(1);
  });

  it("启用子 Agent 时注册用量上报器", async () => {
    const setUsageReporter = vi.fn();
    attachMock.mockReturnValue({ handle: { setUsageReporter } });
    const channels = createMockChannels();

    await runOneShotConversation({
      llmConfig,
      modeConfig: { ...modeConfig, subAgentEnabled: true },
      userInput: "派生任务",
      channels,
    });

    expect(attachMock).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: true }),
    );
    expect(setUsageReporter).toHaveBeenCalledWith(expect.any(Function));
    expect(setUsageReporter).toHaveBeenCalledTimes(1);
  });
});
