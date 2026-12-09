import { beforeEach, describe, expect, it, vi } from "vitest";
import { srtProvider } from "@tanyueran/agent-core/sandbox/providers/srt";
import {
  getProvider,
  listProviderNames,
} from "@tanyueran/agent-core/sandbox/providers/registry";
import { noopProvider } from "@tanyueran/agent-core/sandbox/providers/noop";
import type { TierConfig } from "@tanyueran/agent-core/sandbox/types";

/** sandbox-runtime SDK 的桩实现：所有静态方法均替换为可注入 mock */
const sandboxManager = vi.hoisted(() => ({
  isSupportedPlatform: vi.fn(),
  checkDependenciesAsync: vi.fn(),
  initialize: vi.fn(),
  wrapWithSandbox: vi.fn(),
  annotateStderrWithSandboxFailures: vi.fn(),
  getSandboxViolationStore: vi.fn(),
  reset: vi.fn(),
}));

vi.mock("@anthropic-ai/sandbox-runtime", () => ({
  SandboxManager: sandboxManager,
}));

/** 测试用档位配置 */
const tierConfig: TierConfig = {
  level: "workspace-write",
  denyRead: ["~/.ssh"],
  allowWrite: ["/workspace"],
  denyWrite: ["/workspace/.git"],
  allowedDomains: ["example.com"],
  deniedDomains: ["evil.com"],
};

beforeEach(() => {
  for (const mock of Object.values(sandboxManager)) {
    mock.mockReset();
  }
});

describe("srtProvider.isAvailable", () => {
  it("平台不受支持时返回 false 且不检查依赖", async () => {
    sandboxManager.isSupportedPlatform.mockReturnValue(false);

    await expect(srtProvider.isAvailable()).resolves.toBe(false);
    expect(sandboxManager.checkDependenciesAsync).not.toHaveBeenCalled();
  });

  it("平台受支持且依赖无错误时返回 true", async () => {
    sandboxManager.isSupportedPlatform.mockReturnValue(true);
    sandboxManager.checkDependenciesAsync.mockResolvedValue({ errors: [] });

    await expect(srtProvider.isAvailable()).resolves.toBe(true);
  });

  it("依赖检查存在错误时返回 false", async () => {
    sandboxManager.isSupportedPlatform.mockReturnValue(true);
    sandboxManager.checkDependenciesAsync.mockResolvedValue({
      errors: ["缺少 bwrap"],
    });

    await expect(srtProvider.isAvailable()).resolves.toBe(false);
  });
});

describe("srtProvider 生命周期", () => {
  it("initialize 把档位配置翻译为 runtime 配置", async () => {
    sandboxManager.initialize.mockResolvedValue(undefined);

    await srtProvider.initialize(tierConfig);

    expect(sandboxManager.initialize).toHaveBeenCalledWith({
      network: {
        allowedDomains: ["example.com"],
        deniedDomains: ["evil.com"],
      },
      filesystem: {
        denyRead: ["~/.ssh"],
        allowWrite: ["/workspace"],
        denyWrite: ["/workspace/.git"],
      },
    });
  });

  it("wrapCommand 透传命令与关联选项", async () => {
    sandboxManager.wrapWithSandbox.mockReturnValue("wrapped-command");

    const result = await srtProvider.wrapCommand("ls -la", {
      commandId: "cmd-1",
      commandText: "ls -la",
    });

    expect(result).toBe("wrapped-command");
    expect(sandboxManager.wrapWithSandbox).toHaveBeenCalledWith(
      "ls -la",
      undefined,
      undefined,
      undefined,
      { commandId: "cmd-1", commandText: "ls -la" },
    );
  });

  it("annotateStderr 附加违规说明并回传违规事件", async () => {
    sandboxManager.annotateStderrWithSandboxFailures.mockReturnValue(
      "stderr 原文\n沙箱违规说明",
    );
    sandboxManager.getSandboxViolationStore.mockReturnValue({
      getViolationsForCommand: () => [{ line: "违规 A" }, { line: "违规 B" }],
    });

    const result = await srtProvider.annotateStderr("cmd-1", "stderr 原文");

    expect(result).toEqual({
      annotatedStderr: "stderr 原文\n沙箱违规说明",
      events: ["违规 A", "违规 B"],
    });
    expect(
      sandboxManager.annotateStderrWithSandboxFailures,
    ).toHaveBeenCalledWith("cmd-1", "stderr 原文");
  });

  it("dispose 重置沙箱会话", async () => {
    sandboxManager.reset.mockResolvedValue(undefined);

    await srtProvider.dispose();

    expect(sandboxManager.reset).toHaveBeenCalledTimes(1);
  });
});

describe("Provider 注册表", () => {
  it("按名称返回已知 Provider", () => {
    expect(getProvider("srt")).toBe(srtProvider);
    expect(getProvider("noop")).toBe(noopProvider);
  });

  it("未知名称返回 undefined", () => {
    expect(getProvider("unknown")).toBeUndefined();
  });

  it("landlock 每次查找返回新实例，避免会话状态串味", () => {
    const first = getProvider("landlock");
    const second = getProvider("landlock");

    expect(first?.name).toBe("landlock");
    expect(second?.name).toBe("landlock");
    expect(first).not.toBe(second);
  });

  it("列出全部已注册名称", () => {
    expect(listProviderNames().sort()).toEqual(["landlock", "noop", "srt"]);
  });
});
