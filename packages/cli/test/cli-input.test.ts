import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CancelError } from "@tanyueran/agent-common";
import { InputAbortedError } from "@tanyueran/agent-core";
import {
  CliInputChannel,
  isTerminalTty,
} from "../src/channels/cli-input";

/** readline 模块的桩：createInterface 返回可控的假接口 */
const { readlineMock } = vi.hoisted(() => ({
  readlineMock: {
    createInterface: vi.fn(),
    emitKeypressEvents: vi.fn(),
    moveCursor: vi.fn(),
    cursorTo: vi.fn(),
    clearScreenDown: vi.fn(),
  },
}));

vi.mock("node:readline", () => ({
  default: readlineMock,
  ...readlineMock,
}));

/** 可控的 readline 接口：按脚本回答 question，null 表示输入流关闭（EOF） */
class FakeReadline extends EventEmitter {
  /** question 的提示文案调用记录 */
  readonly questionCalls: string[] = [];
  /** 预设回答序列（null 表示 EOF） */
  answers: Array<string | null> = [];

  /**
   * 模拟 question：按脚本异步回调或触发 close
   * @param {string} message - 提示文案
   * @param {(answer: string) => void} callback - 回答回调
   * @returns {void}
   */
  question(message: string, callback: (answer: string) => void): void {
    this.questionCalls.push(message);
    const next = this.answers.shift();
    if (next === null || next === undefined) {
      queueMicrotask(() => this.emit("close"));
      return;
    }
    queueMicrotask(() => callback(next));
  }

  /**
   * 关闭接口：触发 close 事件
   * @returns {void}
   */
  close(): void {
    this.emit("close");
  }
}

/**
 * 临时覆盖 process.stdin / process.stdout 的 isTTY 值
 * @param {boolean} value - 目标 TTY 状态
 * @returns {() => void} 恢复函数
 */
function forceTty(value: boolean): () => void {
  const stdinDescriptor = Object.getOwnPropertyDescriptor(
    process.stdin,
    "isTTY",
  );
  const stdoutDescriptor = Object.getOwnPropertyDescriptor(
    process.stdout,
    "isTTY",
  );
  Object.defineProperty(process.stdin, "isTTY", {
    value,
    configurable: true,
  });
  Object.defineProperty(process.stdout, "isTTY", {
    value,
    configurable: true,
  });
  return () => {
    Object.defineProperty(process.stdin, "isTTY", {
      value: stdinDescriptor?.value,
      configurable: true,
    });
    Object.defineProperty(process.stdout, "isTTY", {
      value: stdoutDescriptor?.value,
      configurable: true,
    });
  };
}

/**
 * 安装假 readline 接口
 * @param {string[] | Array<string | null>} answers - 预设回答序列
 * @returns {FakeReadline} 安装的假接口
 */
function installReadline(answers: Array<string | null>): FakeReadline {
  const fake = new FakeReadline();
  fake.answers = [...answers];
  readlineMock.createInterface.mockReturnValue(fake);
  return fake;
}

beforeEach(() => {
  readlineMock.createInterface.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("CliInputChannel 非 TTY 回退", () => {
  it("逐行读取、忽略空输入并提交 trim 后的值", async () => {
    const fake = installReadline(["   ", "  你好  "]);
    const channel = new CliInputChannel();

    await expect(channel.readLine("请输入> ")).resolves.toBe("你好");
    expect(fake.questionCalls).toEqual(["请输入> ", "请输入> "]);
  });

  it("输入流关闭（EOF）时以 CancelError 取消", async () => {
    installReadline([null]);
    const channel = new CliInputChannel();

    await expect(
      channel.readLine({ message: "请输入" }),
    ).rejects.toBeInstanceOf(CancelError);
  });

  it("中断信号已触发时直接抛 InputAbortedError 并携带草稿", async () => {
    const controller = new AbortController();
    controller.abort();
    const channel = new CliInputChannel();

    const promise = channel.readLine({
      message: "请输入",
      suggest: () => [],
      signal: controller.signal,
      initialInput: "半句话",
    });

    await expect(promise).rejects.toBeInstanceOf(InputAbortedError);
    await expect(promise).rejects.toMatchObject({ draft: "半句话" });
    expect(readlineMock.createInterface).not.toHaveBeenCalled();
  });

  it("close 为无资源释放的空操作", () => {
    const channel = new CliInputChannel();

    expect(() => channel.close()).not.toThrow();
  });
});

describe("CliInputChannel.isInteractive", () => {
  it("TTY 且无 CI/headless 标记时可交互", () => {
    const restoreTty = forceTty(true);
    const prevCI = process.env.CI;
    const prevHeadless = process.env.TX_SANDBOX_HEADLESS;
    delete process.env.CI;
    delete process.env.TX_SANDBOX_HEADLESS;
    try {
      const channel = new CliInputChannel();

      expect(isTerminalTty()).toBe(true);
      expect(channel.isInteractive()).toBe(true);

      process.env.CI = "1";
      expect(channel.isInteractive()).toBe(false);
      delete process.env.CI;

      process.env.TX_SANDBOX_HEADLESS = "1";
      expect(channel.isInteractive()).toBe(false);
    } finally {
      restoreTty();
      if (prevCI === undefined) {
        delete process.env.CI;
      } else {
        process.env.CI = prevCI;
      }
      if (prevHeadless === undefined) {
        delete process.env.TX_SANDBOX_HEADLESS;
      } else {
        process.env.TX_SANDBOX_HEADLESS = prevHeadless;
      }
    }
  });

  it("非 TTY 时不可交互", () => {
    const restoreTty = forceTty(false);
    try {
      expect(isTerminalTty()).toBe(false);
      expect(new CliInputChannel().isInteractive()).toBe(false);
    } finally {
      restoreTty();
    }
  });
});

/** 假 TTY 输入流：记录 raw mode 与暂停/恢复调用 */
class FakeStdin extends EventEmitter {
  /** 是否 TTY */
  readonly isTTY = true;
  /** raw mode 调用序列 */
  readonly rawModeCalls: boolean[] = [];
  /** resume 调用次数 */
  resumeCount = 0;
  /** pause 调用次数 */
  pauseCount = 0;

  /**
   * 记录 raw mode 开关
   * @param {boolean} value - 目标状态
   * @returns {void}
   */
  setRawMode(value: boolean): void {
    this.rawModeCalls.push(value);
  }

  /** 记录恢复输入流 */
  resume(): void {
    this.resumeCount++;
  }

  /** 记录暂停输入流 */
  pause(): void {
    this.pauseCount++;
  }
}

/** 假 TTY 输出流：记录写入内容并支持 resize 事件 */
class FakeStdout extends EventEmitter {
  /** 是否 TTY */
  readonly isTTY = true;
  /** 终端列数 */
  columns = 80;
  /** 写入的内容片段 */
  readonly chunks: string[] = [];

  /**
   * 记录写入内容
   * @param {string} chunk - 写入片段
   * @returns {boolean} 恒为 true
   */
  write(chunk: string): boolean {
    this.chunks.push(chunk);
    return true;
  }
}

/**
 * 用假 TTY 流替换 process.stdin / process.stdout
 * @param {FakeStdin} stdin - 假输入流
 * @param {FakeStdout} stdout - 假输出流
 * @returns {() => void} 恢复函数
 */
function withFakeStreams(stdin: FakeStdin, stdout: FakeStdout): () => void {
  const stdinDescriptor = Object.getOwnPropertyDescriptor(process, "stdin");
  const stdoutDescriptor = Object.getOwnPropertyDescriptor(process, "stdout");
  Object.defineProperty(process, "stdin", {
    value: stdin,
    configurable: true,
  });
  Object.defineProperty(process, "stdout", {
    value: stdout,
    configurable: true,
  });
  return () => {
    if (stdinDescriptor) {
      Object.defineProperty(process, "stdin", stdinDescriptor);
    }
    if (stdoutDescriptor) {
      Object.defineProperty(process, "stdout", stdoutDescriptor);
    }
  };
}

/**
 * 在假 TTY 环境下启动一次输入等待
 * @param {{ signal?: AbortSignal; initialInput?: string }} [overrides] - 覆盖的请求参数
 * @returns {{ stdin: FakeStdin; stdout: FakeStdout; restore: () => void; promise: Promise<string> }} 假流与输入结果
 */
function startTtyRead(
  overrides: { signal?: AbortSignal; initialInput?: string } = {},
): {
  stdin: FakeStdin;
  stdout: FakeStdout;
  restore: () => void;
  promise: Promise<string>;
} {
  const stdin = new FakeStdin();
  const stdout = new FakeStdout();
  const restore = withFakeStreams(stdin, stdout);
  const channel = new CliInputChannel();
  const promise = channel.readLine({
    message: "> ",
    suggest: () => [],
    ...overrides,
  });
  return { stdin, stdout, restore, promise };
}

describe("CliInputChannel TTY 编排", () => {
  it("按键输入回车提交并恢复终端状态", async () => {
    const { stdin, stdout, restore, promise } = startTtyRead();
    try {
      stdin.emit("keypress", "h", { name: "h", sequence: "h" });
      stdin.emit("keypress", "i", { name: "i", sequence: "i" });
      stdin.emit("keypress", "\r", { name: "return", sequence: "\r" });

      await expect(promise).resolves.toBe("hi");
      expect(stdin.rawModeCalls).toEqual([true, false]);
      expect(stdin.resumeCount).toBe(1);
      expect(stdin.pauseCount).toBe(1);
      const written = stdout.chunks.join("");
      expect(written).toContain("\x1b[?2004h");
      expect(written).toContain("\x1b[?2004l");
    } finally {
      restore();
    }
  });

  it("窗口尺寸变化触发重绘", async () => {
    const { stdin, stdout, restore, promise } = startTtyRead();
    try {
      const before = stdout.chunks.length;
      stdout.emit("resize");
      expect(stdout.chunks.length).toBeGreaterThan(before);

      stdin.emit("keypress", "x", { name: "x", sequence: "x" });
      stdin.emit("keypress", "\r", { name: "return", sequence: "\r" });
      await expect(promise).resolves.toBe("x");
    } finally {
      restore();
    }
  });

  it("Ctrl+C 取消输入", async () => {
    const { stdin, restore, promise } = startTtyRead();
    try {
      stdin.emit("keypress", "\u0003", { name: "c", ctrl: true });

      await expect(promise).rejects.toBeInstanceOf(CancelError);
    } finally {
      restore();
    }
  });

  it("空输入时 Ctrl+D 视为 EOF 取消", async () => {
    const { stdin, restore, promise } = startTtyRead();
    try {
      stdin.emit("keypress", "\u0004", { name: "d", ctrl: true });

      await expect(promise).rejects.toBeInstanceOf(CancelError);
    } finally {
      restore();
    }
  });

  it("外部中断以 InputAbortedError 拒绝并携带当前草稿", async () => {
    const controller = new AbortController();
    const { stdin, restore, promise } = startTtyRead({
      signal: controller.signal,
      initialInput: "草",
    });
    try {
      stdin.emit("keypress", "稿", { name: "稿", sequence: "稿" });
      controller.abort();

      await expect(promise).rejects.toMatchObject({ draft: "草稿" });
    } finally {
      restore();
    }
  });
});
