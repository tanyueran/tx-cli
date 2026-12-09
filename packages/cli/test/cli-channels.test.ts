import { describe, it, expect, vi, afterEach } from "vitest";
import { CliOutputChannel } from "../src/channels/cli-output";

/** 捕获 console.log 的输出行 */
function captureLogs(): { lines: string[]; restore: () => void } {
  const lines: string[] = [];
  const spy = vi
    .spyOn(console, "log")
    .mockImplementation((...args: unknown[]) => {
      lines.push(args.map((a) => String(a)).join(" "));
    });
  return { lines, restore: () => spy.mockRestore() };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("CliOutputChannel.toolCall", () => {
  it("无自定义渲染时打印工具名与原始参数", () => {
    const { lines, restore } = captureLogs();
    try {
      const channel = new CliOutputChannel();
      channel.toolCall({
        name: "read_file",
        arguments: '{"path":"a.ts"}',
      });
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("read_file");
      expect(lines[0]).toContain('{"path":"a.ts"}');
    } finally {
      restore();
    }
  });

  it("带自定义渲染时分两行输出", () => {
    const { lines, restore } = captureLogs();
    try {
      const channel = new CliOutputChannel();
      channel.toolCall({
        name: "write_todos",
        arguments: "{}",
        renderedCall: "清单视图",
      });
      expect(lines).toHaveLength(2);
      expect(lines[0]).toContain("write_todos");
      expect(lines[1]).toContain("清单视图");
    } finally {
      restore();
    }
  });
});

describe("CliOutputChannel.usage", () => {
  it("用量展示输出表格", () => {
    const { lines, restore } = captureLogs();
    try {
      const channel = new CliOutputChannel();
      channel.usage({
        rows: [
          {
            label: "本次",
            usage: {
              inputTokens: 100,
              outputTokens: 20,
              totalTokens: 120,
              cachedTokens: 0,
              reasoningTokens: 0,
            },
            emphasis: true,
          },
        ],
      });
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("本次");
      expect(lines[0]).toContain("100");
      expect(lines[0]).toContain("20");
    } finally {
      restore();
    }
  });
});

describe("CliOutputChannel 流式状态", () => {
  it("正文增量后 ensureNewline 结束当前行", () => {
    const writeSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    try {
      const channel = new CliOutputChannel();
      channel.streamToken("答");
      channel.ensureNewline();
      expect(writeSpy.mock.calls.flat().join("")).toContain("答");
      expect(writeSpy.mock.calls.flat().join("")).toContain("\n");
    } finally {
      writeSpy.mockRestore();
    }
  });
});

/**
 * 临时覆盖 process.stdout.isTTY
 * @param {boolean} value - 目标 TTY 状态
 * @returns {() => void} 恢复函数
 */
function forceStdoutTty(value: boolean): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  Object.defineProperty(process.stdout, "isTTY", {
    value,
    configurable: true,
  });
  return () => {
    Object.defineProperty(process.stdout, "isTTY", {
      value: descriptor?.value,
      configurable: true,
    });
  };
}

/**
 * 捕获 stdout.write 的输出文本
 * @returns {{ output: () => string; restore: () => void }} 输出读取与恢复函数
 */
function captureWrites(): { output: () => string; restore: () => void } {
  const spy = vi
    .spyOn(process.stdout, "write")
    .mockImplementation(() => true);
  return {
    output: () => spy.mock.calls.flat().join(""),
    restore: () => spy.mockRestore(),
  };
}

describe("CliOutputChannel 非 TTY 流式降级", () => {
  it("思考增量暗色全量输出，结束思考补换行", () => {
    const restoreTty = forceStdoutTty(false);
    const writes = captureWrites();
    try {
      const channel = new CliOutputChannel();
      channel.streamThinking("思考");
      channel.streamThinking("继续");
      channel.endThinking();

      const output = writes.output();
      expect(output).toContain("…… ");
      expect(output).toContain("思考");
      expect(output).toContain("继续");
      expect(output.endsWith("\n")).toBe(true);
    } finally {
      writes.restore();
      restoreTty();
    }
  });

  it("正文增量后结束思考不补换行，startLoading/stopLoading 无输出", () => {
    const restoreTty = forceStdoutTty(false);
    const writes = captureWrites();
    try {
      const channel = new CliOutputChannel();
      channel.streamToken("正文");
      channel.endThinking();
      channel.startLoading();
      channel.stopLoading();

      const output = writes.output();
      expect(output).toContain("正文");
      expect(output).not.toContain("\n");
    } finally {
      writes.restore();
      restoreTty();
    }
  });
});

describe("CliOutputChannel TTY 状态行", () => {
  it("startLoading 幂等，思考字数随增量更新并折叠为摘要", () => {
    const restoreTty = forceStdoutTty(true);
    const writes = captureWrites();
    try {
      const channel = new CliOutputChannel();
      channel.startLoading();
      channel.startLoading();
      channel.streamThinking("abc");
      expect(writes.output()).toContain("已思考 3 字");

      channel.streamToken("回答");
      const output = writes.output();
      expect(output).toContain("思考了 3 字");
      expect(output).toContain("回答");

      channel.ensureNewline();
      channel.stopLoading();
    } finally {
      writes.restore();
      restoreTty();
    }
  });

  it("正文未换行时收到思考先补换行", () => {
    const restoreTty = forceStdoutTty(true);
    const writes = captureWrites();
    try {
      const channel = new CliOutputChannel();
      channel.streamToken("正文");
      channel.streamThinking("想法");

      expect(writes.output()).toContain("\n");
      channel.stopLoading();
    } finally {
      writes.restore();
      restoreTty();
    }
  });

  it("状态行未展示时 endThinking 不产生输出", () => {
    const restoreTty = forceStdoutTty(true);
    const writes = captureWrites();
    try {
      const channel = new CliOutputChannel();
      channel.endThinking();

      expect(writes.output()).toBe("");
    } finally {
      writes.restore();
      restoreTty();
    }
  });
});

describe("CliOutputChannel 文本渲染", () => {
  it("error/warn 输出到 stderr，system/success/dim/text 输出到 stdout", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const channel = new CliOutputChannel();
      channel.error("错误");
      channel.warn("警告");
      channel.system("系统");
      channel.success("成功");
      channel.dim("次要");
      channel.text("普通");

      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("错误"));
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("警告"));
      const logged = logSpy.mock.calls.flat().join("\n");
      expect(logged).toContain("系统");
      expect(logged).toContain("成功");
      expect(logged).toContain("次要");
      expect(logged).toContain("普通");
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("toolResult 为占位无输出", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const channel = new CliOutputChannel();
      channel.toolResult("read_file", true, "摘要");

      expect(logSpy).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
    }
  });

  it("自定义渲染文本按行首符号着色后输出", () => {
    const { lines, restore } = captureLogs();
    try {
      const channel = new CliOutputChannel();
      channel.toolCall({
        name: "write_todos",
        arguments: "{}",
        renderedCall: "☑ 已完成\n◐ 进行中\n普通行",
      });

      expect(lines).toHaveLength(2);
      expect(lines[1]).toContain("☑ 已完成");
      expect(lines[1]).toContain("◐ 进行中");
      expect(lines[1]).toContain("普通行");
    } finally {
      restore();
    }
  });
});
