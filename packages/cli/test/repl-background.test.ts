import { describe, expect, it, vi } from "vitest";
import { CancelError } from "@tanyueran/agent-common";
import { InputAbortedError } from "@tanyueran/agent-core";
import type {
  InputChannel,
  InputRequest,
  SubAgentDispatcher,
} from "@tanyueran/agent-core";
import {
  MAX_AUTO_CONTINUE_TURNS,
  waitForInputOrBackground,
} from "../src/conversation/repl/background";
import type { ReplState } from "../src/conversation/repl/state";
import { MockOutputChannel, MockPromptChannel } from "./helpers/mock-channels";

/** 可脚本化的输入通道：按顺序返回预设结果，或等待中断信号后抛出 InputAbortedError */
class ScriptedInputChannel implements InputChannel {
  /** 收到的输入请求 */
  readonly requests: InputRequest[] = [];

  /**
   * @param {object} [options] - 交互状态、预设脚本与中断行为
   * @param {boolean} [options.interactive] - 是否模拟可交互终端
   * @param {Array<string | Error>} [options.script] - 依次返回的输入或抛出的错误
   * @param {boolean} [options.abortable] - 是否等待中断信号
   * @param {string} [options.abortDraft] - 中断时携带的草稿
   */
  constructor(
    private readonly options: {
      interactive?: boolean;
      script?: Array<string | Error>;
      abortable?: boolean;
      abortDraft?: string;
    } = {},
  ) {}

  /**
   * 返回预设的可交互状态
   * @returns {boolean} 可交互时为 true
   */
  isInteractive(): boolean {
    return this.options.interactive ?? true;
  }

  /**
   * 关闭输入通道（测试桩无状态）
   * @returns {void}
   */
  close(): void {}

  /**
   * 读取一行输入：脚本模式直接返回，中断模式等待 signal
   * @param {string | InputRequest} [request] - 提示文案或完整输入请求
   * @returns {Promise<string>} 输入文本
   */
  async readLine(request?: string | InputRequest): Promise<string> {
    const inputRequest: InputRequest =
      typeof request === "object" && request !== null
        ? request
        : { message: String(request ?? "") };
    this.requests.push(inputRequest);
    if (this.options.abortable) {
      return new Promise<string>((_resolve, reject) => {
        inputRequest.signal?.addEventListener(
          "abort",
          () => {
            reject(
              new InputAbortedError(
                this.options.abortDraft ?? inputRequest.initialInput ?? "",
              ),
            );
          },
          { once: true },
        );
      });
    }
    const next = this.options.script?.shift();
    if (next instanceof Error) {
      throw next;
    }
    return next ?? "";
  }
}

/**
 * 构造后台调度器桩
 * @param {Partial<SubAgentDispatcher>} [overrides] - 需要覆盖的调度器行为
 * @returns {SubAgentDispatcher} 调度器桩
 */
function makeDispatcher(
  overrides: Partial<SubAgentDispatcher> = {},
): SubAgentDispatcher {
  return {
    dispatch: vi.fn(),
    list: vi.fn(() => []),
    get: vi.fn(),
    requestStop: vi.fn(() => false),
    drainEvents: vi.fn(() => []),
    hasPendingEvents: vi.fn(() => false),
    hasRunning: vi.fn(() => true),
    waitForAll: vi.fn(async () => undefined),
    ...overrides,
  } as unknown as SubAgentDispatcher;
}

/**
 * 构造输入等待所需的 REPL 状态
 * @param {object} options - 输入通道、调度器、输入历史与草稿
 * @returns {{ state: ReplState; output: MockOutputChannel }} 状态与输出通道
 */
function makeState(options: {
  input: InputChannel;
  dispatcher?: SubAgentDispatcher;
  history?: string[];
  pendingDraft?: string;
}): { state: ReplState; output: MockOutputChannel } {
  const output = new MockOutputChannel();
  const state = {
    options: {
      session: { subAgentDispatcher: options.dispatcher },
      modeLabel: "对话模式",
      channels: {
        input: options.input,
        output,
        prompt: new MockPromptChannel(),
      },
    },
    inputHistory: options.history ?? [],
    pendingDraft: options.pendingDraft,
    autoTurnCount: 0,
    commands: [],
    skillSuggestions: [],
  } as unknown as ReplState;
  return { state, output };
}

// 对应 repl.feature → 场景:后台子任务完成时通知并保留用户草稿
// 对应 repl.feature → 场景大纲:从输入提示符正常退出会话
describe("waitForInputOrBackground", () => {
  it("自动继续上限为 3 轮", () => {
    expect(MAX_AUTO_CONTINUE_TURNS).toBe(3);
  });

  it("没有子 Agent 调度器时直接读取输入并记录历史", async () => {
    const input = new ScriptedInputChannel({ script: ["你好"] });
    const { state } = makeState({ input });

    await expect(waitForInputOrBackground(state)).resolves.toEqual({
      type: "input",
      value: "你好",
    });
    expect(state.inputHistory).toEqual(["你好"]);
  });

  it("非交互终端不参与后台事件竞速，直接读取输入", async () => {
    const input = new ScriptedInputChannel({
      interactive: false,
      script: ["管道输入"],
    });
    const { state } = makeState({
      input,
      dispatcher: makeDispatcher(),
    });

    await expect(waitForInputOrBackground(state)).resolves.toEqual({
      type: "input",
      value: "管道输入",
    });
    expect(input.requests[0].signal).toBeUndefined();
  });

  it("队列已有后台事件时直接唤醒，不读取输入", async () => {
    const input = new ScriptedInputChannel({ script: ["不会被读取"] });
    const { state } = makeState({
      input,
      dispatcher: makeDispatcher({
        hasPendingEvents: vi.fn(() => true),
        hasRunning: vi.fn(() => false),
      }),
    });

    await expect(waitForInputOrBackground(state)).resolves.toEqual({
      type: "background",
    });
    expect(input.requests).toHaveLength(0);
  });

  it("没有运行中的后台任务时纯输入等待", async () => {
    const input = new ScriptedInputChannel({ script: ["普通输入"] });
    const { state } = makeState({
      input,
      dispatcher: makeDispatcher({ hasRunning: vi.fn(() => false) }),
    });

    await expect(waitForInputOrBackground(state)).resolves.toEqual({
      type: "input",
      value: "普通输入",
    });
  });

  it("输入先落定时按输入处理并清除唤醒槽", async () => {
    const input = new ScriptedInputChannel({ script: ["先输入"] });
    const { state } = makeState({
      input,
      dispatcher: makeDispatcher({ hasRunning: vi.fn(() => true) }),
    });

    await expect(waitForInputOrBackground(state)).resolves.toEqual({
      type: "input",
      value: "先输入",
    });
    expect(state.backgroundWake).toBeUndefined();
  });

  it("后台事件先到时不抛出未处理拒绝并还原已有草稿", async () => {
    const input = new ScriptedInputChannel({
      abortable: true,
      abortDraft: "",
    });
    const { state } = makeState({
      input,
      dispatcher: makeDispatcher({ hasRunning: vi.fn(() => true) }),
      pendingDraft: "旧草稿",
    });

    const waiting = waitForInputOrBackground(state);
    await new Promise((resolve) => setTimeout(resolve, 0));
    state.backgroundWake?.();

    await expect(waiting).resolves.toEqual({ type: "background" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(state.pendingDraft).toBe("旧草稿");
  });

  it("后台事件打断时保存用户已键入的草稿", async () => {
    const input = new ScriptedInputChannel({
      abortable: true,
      abortDraft: "用户草稿",
    });
    const { state } = makeState({
      input,
      dispatcher: makeDispatcher({ hasRunning: vi.fn(() => true) }),
    });

    const waiting = waitForInputOrBackground(state);
    await new Promise((resolve) => setTimeout(resolve, 0));
    state.backgroundWake?.();

    await expect(waiting).resolves.toEqual({ type: "background" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(state.pendingDraft).toBe("用户草稿");
  });

  it("exit/quit 指令退出会话并记入历史", async () => {
    const input = new ScriptedInputChannel({ script: ["QUIT"] });
    const { state, output } = makeState({ input });

    await expect(waitForInputOrBackground(state)).resolves.toEqual({
      type: "exit",
    });
    expect(state.inputHistory).toEqual(["QUIT"]);
    expect(output.texts).toContain("已退出对话");
  });

  it("Ctrl+C 取消输入按正常退出处理", async () => {
    const input = new ScriptedInputChannel({ script: [new CancelError()] });
    const { state, output } = makeState({ input });

    await expect(waitForInputOrBackground(state)).resolves.toEqual({
      type: "exit",
    });
    expect(output.texts).toContain("已退出对话");
  });

  it("输入提交后清空待还原草稿", async () => {
    const input = new ScriptedInputChannel({ script: ["提交内容"] });
    const { state } = makeState({ input, pendingDraft: "旧草稿" });

    await waitForInputOrBackground(state);

    expect(state.pendingDraft).toBeUndefined();
  });

  it("输入历史超过 200 条时丢弃最旧一条", async () => {
    const history = Array.from({ length: 200 }, (_, index) => `h${index + 1}`);
    const input = new ScriptedInputChannel({ script: ["new"] });
    const { state } = makeState({ input, history });

    await waitForInputOrBackground(state);

    expect(state.inputHistory).toHaveLength(200);
    expect(state.inputHistory[0]).toBe("h2");
    expect(state.inputHistory.at(-1)).toBe("new");
  });
});
