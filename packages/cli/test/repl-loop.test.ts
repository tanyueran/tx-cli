import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReplWaitOutcome } from "../src/conversation/repl/background";
import type { ReplState } from "../src/conversation/repl/state";
import { createMockChannels } from "./helpers/mock-channels";

const mocks = vi.hoisted(() => ({
  createReplState: vi.fn(),
  waitForInputOrBackground: vi.fn(),
  printReadyPanel: vi.fn(),
  printTurnUsage: vi.fn(),
  matchSlashCommand: vi.fn(),
  buildBackgroundNotice: vi.fn(),
  printTaskEventLines: vi.fn(),
  warnThinkingFallback: vi.fn(),
  createModelSwitcher: vi.fn(),
  sessionCreate: vi.fn(),
}));

vi.mock("../src/conversation/repl/state", () => ({
  createReplState: mocks.createReplState,
}));

vi.mock("../src/conversation/repl/background", () => ({
  waitForInputOrBackground: mocks.waitForInputOrBackground,
  MAX_AUTO_CONTINUE_TURNS: 3,
}));

vi.mock("../src/conversation/repl/panel", () => ({
  printReadyPanel: mocks.printReadyPanel,
  printTurnUsage: mocks.printTurnUsage,
}));

vi.mock("../src/conversation/repl/slash-commands", () => ({
  matchSlashCommand: mocks.matchSlashCommand,
}));

vi.mock("../src/conversation/model-switch", () => ({
  createModelSwitcher: mocks.createModelSwitcher,
}));

vi.mock("@tanyueran/agent-core", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanyueran/agent-core")>();
  return {
    ...actual,
    ConversationSession: { create: mocks.sessionCreate },
    buildBackgroundNotice: mocks.buildBackgroundNotice,
    printTaskEventLines: mocks.printTaskEventLines,
    warnThinkingFallback: mocks.warnThinkingFallback,
  };
});

import {
  runConversationRepl,
  runReplConversation,
} from "../src/conversation/repl/repl";

/**
 * 创建具备主循环所需字段的假会话
 * @returns {object} 假会话及其可断言的依赖桩
 */
function makeSession() {
  const session = {
    runTurn: vi.fn(),
    awaitBackgroundTasksOnExit: vi.fn().mockResolvedValue(undefined),
    drainBackgroundEvents: vi.fn((): unknown[] => []),
    ingestBackgroundEvents: vi.fn(),
    dispose: vi.fn().mockResolvedValue(undefined),
    thinkingLevel: "off",
    thinkingStyle: "none",
    usage: {
      current: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
      cost: { inputCost: 0.1, outputCost: 0.2, totalCost: 0.3 },
    },
    llmConfig: {
      apiKey: "sk-test",
      baseUrl: "https://example.com/v1",
      model: "test-model",
      pricing: undefined,
    },
    runtime: { assembly: { catalog: { size: 0 } } },
    subAgentDispatcher: undefined,
  };
  session.runTurn.mockResolvedValue({
    status: "completed",
    turnUsage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    turnCost: { inputCost: 0.01, outputCost: 0.02, totalCost: 0.03 },
  });
  return session;
}

/**
 * 构造 REPL 主循环共享状态
 * @param {ReturnType<typeof makeSession>} session - 假会话
 * @returns {{ state: ReplState; channels: ReturnType<typeof createMockChannels>; session: ReturnType<typeof makeSession> }} 状态、通道与会话
 */
function makeState(session: ReturnType<typeof makeSession>) {
  const channels = createMockChannels();
  const state = {
    options: { session, modeLabel: "对话模式", channels },
    inputHistory: [],
    autoTurnCount: 0,
    commands: [],
    skillSuggestions: [],
    backgroundWake: vi.fn(),
  } as unknown as ReplState;
  return { state, channels, session };
}

/**
 * 为输入等待桩依次注入结果
 * @param {ReplWaitOutcome[]} outcomes - 按顺序返回的等待结果
 * @returns {void}
 */
function queueWaits(outcomes: ReplWaitOutcome[]): void {
  for (const outcome of outcomes) {
    mocks.waitForInputOrBackground.mockResolvedValueOnce(outcome);
  }
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) {
    mock.mockReset();
  }
  mocks.matchSlashCommand.mockReturnValue(undefined);
  mocks.buildBackgroundNotice.mockReturnValue("后台通知");
});

// 对应 repl.feature → 场景:后台子任务完成时通知并保留用户草稿
describe("runConversationRepl 主循环", () => {
  it("采集普通输入后执行回合并展示本轮用量", async () => {
    const { state, channels, session } = makeState(makeSession());
    const turnResult = {
      status: "completed",
      turnUsage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      turnCost: { inputCost: 0.01, outputCost: 0.02, totalCost: 0.03 },
    };
    session.runTurn.mockResolvedValue(turnResult);
    mocks.createReplState.mockReturnValue(state);
    queueWaits([{ type: "input", value: "你好" }, { type: "exit" }]);

    await runConversationRepl(state.options, {});

    expect(mocks.printReadyPanel).toHaveBeenCalledWith(
      state.options,
      "off",
      state.commands,
      session.usage.current,
      session.usage.cost,
      channels.output,
    );
    expect(mocks.warnThinkingFallback).toHaveBeenCalledWith(
      "off",
      "none",
      channels.output,
    );
    expect(session.runTurn).toHaveBeenCalledWith("你好");
    expect(mocks.printTurnUsage).toHaveBeenCalledWith(
      turnResult.turnUsage,
      turnResult.turnCost,
      session.usage.current,
      session.usage.cost,
      session.llmConfig.pricing,
      channels.output,
    );
    expect(session.awaitBackgroundTasksOnExit).toHaveBeenCalledTimes(1);
  });

  it.each([
    { label: "handled", result: { kind: "handled" }, expectedTask: undefined },
    {
      label: "send",
      result: { kind: "send", task: "整理代码" },
      expectedTask: "整理代码",
    },
  ])(
    "斜杠命令 $label 时按分发结果决定是否进入回合",
    async ({ result, expectedTask }) => {
      const { state, session } = makeState(makeSession());
      const execute = vi.fn().mockResolvedValue(result);
      mocks.createReplState.mockReturnValue(state);
      mocks.matchSlashCommand.mockReturnValue({
        name: "/help",
        description: "查看帮助",
        available: true,
        execute,
      });
      queueWaits([{ type: "input", value: "/help" }, { type: "exit" }]);

      await runConversationRepl(state.options, {});

      expect(execute).toHaveBeenCalledWith("/help");
      if (expectedTask === undefined) {
        expect(session.runTurn).not.toHaveBeenCalled();
      } else {
        expect(session.runTurn).toHaveBeenCalledWith(expectedTask);
      }
    },
  );

  it("回合未正常完成时不展示用量", async () => {
    const { state, session } = makeState(makeSession());
    session.runTurn.mockResolvedValue({
      status: "failed",
      turnUsage: { inputTokens: 1, outputTokens: 0, totalTokens: 1 },
      turnCost: { inputCost: 0, outputCost: 0, totalCost: 0 },
    });
    mocks.createReplState.mockReturnValue(state);
    queueWaits([{ type: "input", value: "任务" }, { type: "exit" }]);

    await runConversationRepl(state.options, {});

    expect(session.runTurn).toHaveBeenCalledTimes(1);
    expect(mocks.printTurnUsage).not.toHaveBeenCalled();
  });

  it("后台事件到达时自动发起一轮并累加自动继续计数", async () => {
    const { state, channels, session } = makeState(makeSession());
    const event = { nodeId: "node-1", preview: "检索完成" };
    session.drainBackgroundEvents
      .mockReturnValueOnce([event])
      .mockReturnValue([]);
    mocks.createReplState.mockReturnValue(state);
    queueWaits([{ type: "background" }, { type: "exit" }]);

    await runConversationRepl(state.options, {});

    expect(mocks.printTaskEventLines).toHaveBeenCalledWith(
      [event],
      channels.output,
    );
    expect(mocks.buildBackgroundNotice).toHaveBeenCalledWith([event]);
    expect(session.runTurn).toHaveBeenCalledWith("后台通知");
    expect(state.autoTurnCount).toBe(1);
  });

  it("后台事件队列为空时继续等待输入", async () => {
    const { state, session } = makeState(makeSession());
    mocks.createReplState.mockReturnValue(state);
    queueWaits([{ type: "background" }, { type: "exit" }]);

    await runConversationRepl(state.options, {});

    expect(session.drainBackgroundEvents).toHaveBeenCalledTimes(1);
    expect(session.runTurn).not.toHaveBeenCalled();
  });

  it("连续自动继续达到上限时只注入事件并提示用户", async () => {
    const { state, channels, session } = makeState(makeSession());
    const event = { nodeId: "node-1", preview: "检索完成" };
    state.autoTurnCount = 3;
    session.drainBackgroundEvents.mockReturnValueOnce([event]);
    const warnSpy = vi.spyOn(channels.output, "warn");
    mocks.createReplState.mockReturnValue(state);
    queueWaits([{ type: "background" }, { type: "exit" }]);

    await runConversationRepl(state.options, {});

    expect(session.ingestBackgroundEvents).toHaveBeenCalledWith([event]);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("已连续自动继续 3 轮"),
    );
    expect(session.runTurn).not.toHaveBeenCalled();
  });

  it("真实用户输入会清零自动继续计数", async () => {
    const { state, session } = makeState(makeSession());
    state.autoTurnCount = 2;
    mocks.createReplState.mockReturnValue(state);
    queueWaits([{ type: "input", value: "继续" }, { type: "exit" }]);

    await runConversationRepl(state.options, {});

    expect(state.autoTurnCount).toBe(0);
    expect(session.runTurn).toHaveBeenCalledWith("继续");
  });
});

// 对应 repl.feature → 场景:后台子任务完成时通知并保留用户草稿
describe("runReplConversation 入口", () => {
  /**
   * 构造入口测试所需的启动参数
   * @param {object} session - 假会话
   * @returns {object} 传给 runReplConversation 的参数
   */
  function makeOptions(session: ReturnType<typeof makeSession>) {
    return {
      llmConfig: session.llmConfig,
      modeConfig: { modeLabel: "对话模式", basePrompt: "系统提示" },
      channels: createMockChannels(),
      providerRegistry: {},
      baseLlmConfig: session.llmConfig,
    } as unknown as Parameters<typeof runReplConversation>[0];
  }

  it("装配会话、模型切换并在结束后释放会话", async () => {
    const session = makeSession();
    const { state } = makeState(session);
    const switcher = { listAll: () => [], current: () => undefined, switchTo: vi.fn() };
    mocks.createReplState.mockReturnValue(state);
    mocks.sessionCreate.mockResolvedValue(session);
    mocks.createModelSwitcher.mockReturnValue(switcher);
    mocks.waitForInputOrBackground.mockResolvedValueOnce({ type: "exit" });
    const options = makeOptions(session);

    await runReplConversation(options);

    expect(mocks.sessionCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        llmConfig: options.llmConfig,
        onBackgroundEvent: expect.any(Function),
      }),
    );
    expect(mocks.createModelSwitcher).toHaveBeenCalledWith({
      registry: options.providerRegistry,
      baseLlmConfig: options.baseLlmConfig,
      session,
      channels: options.channels,
    });
    expect(mocks.createReplState).toHaveBeenCalledWith(
      expect.objectContaining({
        session,
        modeLabel: "对话模式",
        channels: options.channels,
        modelSwitcher: switcher,
      }),
    );
    expect(session.dispose).toHaveBeenCalledTimes(1);
  });

  it("未提供多 provider 注册表时不装配模型切换", async () => {
    const session = makeSession();
    const { state } = makeState(session);
    mocks.createReplState.mockReturnValue(state);
    mocks.sessionCreate.mockResolvedValue(session);
    mocks.waitForInputOrBackground.mockResolvedValueOnce({ type: "exit" });
    const options = makeOptions(session);
    options.providerRegistry = undefined;

    await runReplConversation(options);

    expect(mocks.createModelSwitcher).not.toHaveBeenCalled();
    expect(mocks.createReplState).toHaveBeenCalledWith(
      expect.objectContaining({ modelSwitcher: undefined }),
    );
  });

  it("主循环异常时仍释放会话并向上抛出", async () => {
    const session = makeSession();
    const { state } = makeState(session);
    mocks.createReplState.mockReturnValue(state);
    mocks.sessionCreate.mockResolvedValue(session);
    mocks.waitForInputOrBackground.mockRejectedValueOnce(
      new Error("循环失败"),
    );
    const options = makeOptions(session);

    await expect(runReplConversation(options)).rejects.toThrow("循环失败");
    expect(session.dispose).toHaveBeenCalledTimes(1);
  });

  it("会话后台事件回调唤醒输入等待槽", async () => {
    const session = makeSession();
    const { state } = makeState(session);
    mocks.createReplState.mockReturnValue(state);
    mocks.sessionCreate.mockResolvedValue(session);
    let resolveWait!: (outcome: ReplWaitOutcome) => void;
    mocks.waitForInputOrBackground.mockImplementation(
      () =>
        new Promise<ReplWaitOutcome>((resolve) => {
          resolveWait = resolve;
        }),
    );
    const options = makeOptions(session);

    const running = runReplConversation(options);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const createArg = mocks.sessionCreate.mock.calls[0][0] as {
      onBackgroundEvent?: () => void;
    };
    createArg.onBackgroundEvent?.();

    expect(state.backgroundWake).toHaveBeenCalledTimes(1);

    resolveWait({ type: "exit" });
    await running;
  });
});
