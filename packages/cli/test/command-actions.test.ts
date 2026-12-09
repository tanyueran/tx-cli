import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadLlmRuntimeConfig } from "@tanyueran/agent-core/llm";
import { runOneShotChat } from "@tanyueran/agent-core/conversation/chat";
import { runOneShotAgent } from "@tanyueran/agent-core/conversation/agent";
import { runReplChat } from "@tanyueran/cli/conversation/chat";
import { runReplAgent } from "@tanyueran/cli/conversation/agent";
import { runChatAction } from "@tanyueran/cli/program/command/chat-command";
import {
  buildSandboxOptions,
  runAgentAction,
} from "@tanyueran/cli/program/command/agent-command";
import type { LlmConfig } from "@tanyueran/agent-core/llm/types";

// loadLlmRuntimeConfig 保留真实签名但替换实现（真实实现会读取用户配置并可能进入交互向导），
// parseThinkingLevel 等保持真实逻辑
vi.mock("@tanyueran/agent-core/llm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanyueran/agent-core/llm")>();
  return {
    ...actual,
    loadLlmRuntimeConfig: vi.fn(),
  };
});

// 会话层整体替换：命令执行体只负责分流，conversation 层行为不属于本文件测试范围
// 单次入口在 core，多轮入口已迁至 CLI 本地模块（Task 3.2 包边界收口）
vi.mock("@tanyueran/agent-core/conversation/chat", () => ({
  runOneShotChat: vi.fn(),
}));

vi.mock("@tanyueran/agent-core/conversation/agent", () => ({
  runOneShotAgent: vi.fn(),
}));

vi.mock("@tanyueran/cli/conversation/chat", () => ({
  runReplChat: vi.fn(),
}));

vi.mock("@tanyueran/cli/conversation/agent", () => ({
  runReplAgent: vi.fn(),
}));

/**
 * 构造一份最小可用的 LLM 配置，作为 loadLlmConfig 的替身返回值
 * @param {Partial<LlmConfig>} overrides - 需要覆盖的字段
 * @returns {LlmConfig} 完整的 LLM 配置
 */
function makeLlmConfig(overrides: Partial<LlmConfig> = {}): LlmConfig {
  return {
    apiKey: "sk-test",
    baseUrl: "https://api.example.com/v1",
    model: "test-model",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadLlmRuntimeConfig).mockResolvedValue({
    llmConfig: makeLlmConfig(),
    baseLlmConfig: makeLlmConfig(),
    registry: undefined,
  });
});

// 对应 conversation-entry.feature → 场景大纲:非空文本触发单次处理
// 对应 conversation-entry.feature → 场景大纲:未传文本或纯空白文本进入多轮模式
// 对应 conversation-entry.feature → 场景大纲:未配置思考档位时使用命令默认档位
describe("runChatAction", () => {
  it("传入问题走单次问答：多个词以空格合并，思考档位透传", async () => {
    const llmConfig = makeLlmConfig();

    await runChatAction(["解释", "一下", "这段代码"], { think: "high" });

    expect(runOneShotChat).toHaveBeenCalledTimes(1);
    expect(runOneShotChat).toHaveBeenCalledWith({
      llmConfig,
      question: "解释 一下 这段代码",
      thinkingLevel: "high",
      channels: expect.anything(),
    });
    expect(runReplChat).not.toHaveBeenCalled();
  });

  it("未传参进入多轮对话模式", async () => {
    const llmConfig = makeLlmConfig();

    await runChatAction([], {});

    expect(runReplChat).toHaveBeenCalledTimes(1);
    expect(runReplChat).toHaveBeenCalledWith(
      llmConfig,
      undefined,
      expect.anything(),
      undefined,
      makeLlmConfig(),
    );
    expect(runOneShotChat).not.toHaveBeenCalled();
  });

  it("空白问题（空串或纯空格）按未传参处理进入多轮对话", async () => {
    await runChatAction([""], {});
    await runChatAction(["  "], {});
    // join(" ") 后整体 trim：多个纯空格词合并后仍为空白
    await runChatAction([" ", "   "], {});

    expect(runReplChat).toHaveBeenCalledTimes(3);
    expect(runOneShotChat).not.toHaveBeenCalled();
  });

  it("未指定 --think 时档位为 undefined（由会话层按模式兜底）", async () => {
    await runChatAction(["问题"], {});

    expect(runOneShotChat).toHaveBeenCalledWith({
      llmConfig: makeLlmConfig(),
      question: "问题",
      thinkingLevel: undefined,
      channels: expect.anything(),
    });
  });
});

// 对应 conversation-entry.feature → 场景大纲:非空文本触发单次处理
// 对应 conversation-entry.feature → 场景大纲:未传文本或纯空白文本进入多轮模式
describe("runAgentAction", () => {
  it("传入任务走单次执行：MCP 缺省开启，沙箱选项为空对象走配置默认", async () => {
    const llmConfig = makeLlmConfig();

    await runAgentAction(["修复", "这个", "bug"], {});

    expect(runOneShotAgent).toHaveBeenCalledTimes(1);
    expect(runOneShotAgent).toHaveBeenCalledWith({
      llmConfig,
      task: "修复 这个 bug",
      thinkingLevel: undefined,
      mcpEnabled: true,
      cliSandboxOptions: {},
      channels: expect.anything(),
    });
    expect(runReplAgent).not.toHaveBeenCalled();
  });

  it("未传参进入多轮任务模式", async () => {
    const llmConfig = makeLlmConfig();

    await runAgentAction([], {});

    expect(runReplAgent).toHaveBeenCalledTimes(1);
    expect(runReplAgent).toHaveBeenCalledWith({
      llmConfig,
      thinkingLevel: undefined,
      mcpEnabled: true,
      cliSandboxOptions: {},
      channels: expect.anything(),
      baseLlmConfig: makeLlmConfig(),
    });
    expect(runOneShotAgent).not.toHaveBeenCalled();
  });

  it("--no-mcp 显式关闭 MCP 服务器", async () => {
    await runAgentAction(["任务"], { mcp: false });

    expect(runOneShotAgent).toHaveBeenCalledWith({
      llmConfig: makeLlmConfig(),
      task: "任务",
      thinkingLevel: undefined,
      mcpEnabled: false,
      cliSandboxOptions: {},
      channels: expect.anything(),
    });
  });

  it("执行类选项完整映射到沙箱 CLI 选项并透传", async () => {
    await runAgentAction(["任务"], {
      think: "low",
      mcp: false,
      sandbox: "workspace-write",
      approval: "never",
      bash: false,
      sandboxMissing: "allow",
    });

    expect(runOneShotAgent).toHaveBeenCalledWith({
      llmConfig: makeLlmConfig(),
      task: "任务",
      thinkingLevel: "low",
      mcpEnabled: false,
      cliSandboxOptions: {
        level: "workspace-write",
        approval: "never",
        bashEnabled: false,
        missingAction: "allow",
      },
      channels: expect.anything(),
    });
  });

  it("空白任务按未传参处理进入多轮任务模式", async () => {
    await runAgentAction([""], {});
    await runAgentAction(["  ", " "], {});

    expect(runReplAgent).toHaveBeenCalledTimes(2);
    expect(runOneShotAgent).not.toHaveBeenCalled();
  });
});

describe("buildSandboxOptions", () => {
  it("未指定任何沙箱相关项时返回空对象（走配置文件默认）", () => {
    expect(buildSandboxOptions({})).toEqual({});
  });

  it("bash 显式开启（缺省 true）时不置位 bashEnabled", () => {
    expect(buildSandboxOptions({ bash: true })).toEqual({});
  });

  it("bash 为 false（--no-bash）时才置位 bashEnabled", () => {
    expect(buildSandboxOptions({ bash: false })).toEqual({
      bashEnabled: false,
    });
  });

  it("沙箱档位、审批策略与不可用处置逐一映射", () => {
    expect(
      buildSandboxOptions({
        sandbox: "read-only",
        approval: "on-failure",
        sandboxMissing: "deny",
      }),
    ).toEqual({
      level: "read-only",
      approval: "on-failure",
      missingAction: "deny",
    });
  });

  it("未指定的字段不出现在结果中（与配置默认的合并交给装配层）", () => {
    const result = buildSandboxOptions({ sandbox: "danger-full-access" });
    expect(result).toEqual({ level: "danger-full-access" });
    expect(Object.keys(result)).toEqual(["level"]);
  });
});
