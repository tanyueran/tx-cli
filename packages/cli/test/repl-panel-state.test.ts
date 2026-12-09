import { describe, expect, it, vi } from "vitest";
import { SkillCatalog } from "@tanyueran/agent-core";
import type {
  ConversationSession,
  ThinkingLevel,
  ThinkingStyle,
  TokenUsage,
  UsageCost,
} from "@tanyueran/agent-core";
import {
  createReplState,
  type ReplOptions,
} from "../src/conversation/repl/state";
import {
  printReadyPanel,
  printTurnUsage,
} from "../src/conversation/repl/panel";
import type { SlashCommand } from "../src/conversation/repl/slash-commands";
import { createMockChannels } from "./helpers/mock-channels";

/** 构造测试用量 */
function makeUsage(inputTokens: number, outputTokens: number): TokenUsage {
  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    cachedTokens: 0,
    reasoningTokens: 0,
  };
}

/** 空费用 */
const emptyCost: UsageCost = { byCurrency: {}, unpricedTokens: 0 };

/** 构造带一个项目级技能的目录 */
function makeCatalog(): SkillCatalog {
  return new SkillCatalog([
    {
      name: "demo",
      description: "示例技能",
      source: "project",
      path: "/tmp/skills/demo/SKILL.md",
      requires: [],
    },
  ]);
}

/** 构造终端会话桩：只实现 REPL 面板与斜杠命令桥接需要的最小面 */
function makeSession(options: {
  catalog?: SkillCatalog;
  mcpSummary?: {
    okCount: number;
    totalCount: number;
    toolCount: number;
    elapsedMs: number;
  };
  bootWarnings?: string[];
  scanWarnings?: string[];
} = {}) {
  const catalog = options.catalog ?? new SkillCatalog([]);
  return {
    llmConfig: {
      apiKey: "sk-test",
      baseUrl: "https://api.example.com/v1",
      model: "demo-model",
    },
    thinkingStyle: "thinking" as ThinkingStyle,
    thinkingLevel: "medium" as ThinkingLevel,
    setThinkingLevel: vi.fn(),
    clear: vi.fn(() => 2),
    exportSession: vi.fn(async () => "/tmp/session.md"),
    runtime: {
      sandbox: undefined,
      mcpSummary: options.mcpSummary,
      bootWarnings: options.bootWarnings ?? [],
      assembly: {
        bashEnabled: true,
        todoHandle: undefined,
        catalog,
        scanWarnings: options.scanWarnings ?? [],
      },
    },
  };
}

/**
 * 构造 REPL 启动参数
 * @param {ReturnType<typeof makeSession>} session - 会话桩
 * @param {ReturnType<typeof createMockChannels>} channels - 会话通道
 * @param {ReplOptions["modelSwitcher"]} [modelSwitcher] - 模型切换能力
 * @returns {ReplOptions} 启动参数
 */
function makeOptions(
  session: ReturnType<typeof makeSession>,
  channels: ReturnType<typeof createMockChannels>,
  modelSwitcher?: ReplOptions["modelSwitcher"],
): ReplOptions {
  return {
    session: session as unknown as ConversationSession,
    modeLabel: "对话模式",
    channels,
    modelSwitcher,
  };
}

// 对应 repl.feature → 场景:帮助与补全面板只展示当前可用能力
// 对应 repl.feature → 场景:查看和切换思考档位
// 对应 repl.feature → 场景:清空会话并保留多轮交互
// 对应 repl.feature → 场景:导出当前会话并处理空会话
describe("createReplState", () => {
  it("初始化终端状态并按目录构建技能建议", () => {
    const channels = createMockChannels();
    const state = createReplState(makeOptions(makeSession(), channels));

    expect(state.inputHistory).toEqual([]);
    expect(state.autoTurnCount).toBe(0);
    expect(state.commands.length).toBeGreaterThan(0);
    expect(state.skillSuggestions).toEqual([]);
  });

  it("技能建议附带来源标注", () => {
    const channels = createMockChannels();
    const state = createReplState(
      makeOptions(makeSession({ catalog: makeCatalog() }), channels),
    );

    expect(state.skillSuggestions).toEqual([
      {
        name: "demo",
        description: "示例技能（项目级）",
        group: "skill",
      },
    ]);
  });

  it("模型切换能力决定 /model 是否进入广告位", () => {
    const channels = createMockChannels();
    const withoutSwitcher = createReplState(
      makeOptions(makeSession(), channels),
    );
    const switcher = {
      listAll: () => [{ provider: "p1", model: "m1" }],
      current: () => ({ provider: "p1", model: "m1" }),
      switchTo: vi.fn(),
    };
    const withSwitcher = createReplState(
      makeOptions(makeSession(), channels, switcher),
    );

    expect(
      withoutSwitcher.commands.find((command) => command.name === "/model")
        ?.available,
    ).toBe(false);
    expect(
      withSwitcher.commands.find((command) => command.name === "/model")
        ?.available,
    ).toBe(true);
  });

  it("/think 切换档位经桥接写回会话", async () => {
    const channels = createMockChannels();
    const session = makeSession();
    const state = createReplState(makeOptions(session, channels));
    const think = state.commands.find((command) => command.name === "/think")!;

    await think.execute("/think high");

    expect(session.setThinkingLevel).toHaveBeenCalledWith("high");
  });

  it("/clear 清空会话同时重置输入历史", async () => {
    const channels = createMockChannels();
    const session = makeSession();
    const state = createReplState(makeOptions(session, channels));
    state.inputHistory.push("旧输入");
    const clear = state.commands.find((command) => command.name === "/clear")!;

    await clear.execute("/clear");

    expect(session.clear).toHaveBeenCalledTimes(1);
    expect(state.inputHistory).toEqual([]);
    expect(channels.output.texts.join("\n")).toContain("已清空会话历史");
  });

  it("/export 桥接会话存档并展示路径", async () => {
    const channels = createMockChannels();
    const session = makeSession();
    const state = createReplState(makeOptions(session, channels));
    const exportCommand = state.commands.find(
      (command) => command.name === "/export",
    )!;

    await exportCommand.execute("/export");

    expect(session.exportSession).toHaveBeenCalledTimes(1);
    expect(channels.output.texts.join("\n")).toContain("/tmp/session.md");
  });
});

describe("printTurnUsage", () => {
  it("本轮无用量时不输出表格", () => {
    const channels = createMockChannels();

    printTurnUsage(
      makeUsage(0, 0),
      emptyCost,
      makeUsage(0, 0),
      emptyCost,
      undefined,
      channels.output,
    );

    expect(channels.output.records).toEqual([]);
  });

  it("本轮有用量时输出本轮与累计两行", () => {
    const channels = createMockChannels();

    printTurnUsage(
      makeUsage(100, 20),
      emptyCost,
      makeUsage(300, 60),
      emptyCost,
      undefined,
      channels.output,
    );

    const usageRecord = channels.output.records.find(
      (record) => record.usage !== undefined,
    );
    expect(usageRecord?.usage?.rows.map((row) => row.label)).toEqual([
      "本轮",
      "累计",
    ]);
    expect(channels.output.texts).toContain("");
  });
});

// 对应 repl.feature → 场景:帮助与补全面板只展示当前可用能力
// 对应 repl.feature → 场景大纲:查看任务清单与沙箱权限状态
describe("printReadyPanel", () => {
  it("展示模式、模型、用量、技能、MCP 与命令提示，并缩进装配警告", () => {
    const channels = createMockChannels();
    const session = makeSession({
      catalog: makeCatalog(),
      mcpSummary: { okCount: 1, totalCount: 2, toolCount: 3, elapsedMs: 1800 },
      bootWarnings: ["沙箱降级"],
      scanWarnings: ["技能告警"],
    });
    const commands: SlashCommand[] = [
      {
        name: "/think",
        description: "思考档位",
        available: true,
        execute: () => ({ kind: "handled" }),
      },
      {
        name: "/model",
        description: "模型",
        available: false,
        execute: () => ({ kind: "handled" }),
      },
    ];

    printReadyPanel(
      makeOptions(session, channels),
      "medium",
      commands,
      makeUsage(0, 0),
      emptyCost,
      channels.output,
    );

    const text = channels.output.texts.join("\n");
    expect(text).toContain("对话模式");
    expect(text).toContain("demo-model");
    expect(text).toContain("思考 medium");
    expect(text).toContain("技能");
    expect(text).toContain("1 个");
    expect(text).toContain("1/2 已连接 · 3 个工具 · 1.8s");
    expect(text).toContain("/think");
    expect(text).not.toContain("/model");
    expect(text).toContain("exit 或 Ctrl+C 退出");
    expect(text).toContain("技能告警");
    expect(text).toContain("沙箱降级");
  });

  it("累计用量非零时展示累计口径", () => {
    const channels = createMockChannels();

    printReadyPanel(
      makeOptions(makeSession(), channels),
      "low",
      [],
      makeUsage(200, 40),
      { byCurrency: { "¥": 1 }, unpricedTokens: 0 },
      channels.output,
    );

    expect(channels.output.texts.join("\n")).toContain("累计");
  });
});
