import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { srtProvider } from "@tanyueran/agent-core/sandbox/providers/srt";
import {
  getProvider,
  listProviderNames,
} from "@tanyueran/agent-core/sandbox/providers/registry";
import { noopProvider } from "@tanyueran/agent-core/sandbox/providers/noop";
import type { TierConfig } from "@tanyueran/agent-core/sandbox/types";

/** 显式指定 landlock helper 路径的环境变量（与源码保持一致） */
const HELPER_ENV = "TX_SANDBOX_LANDLOCK_HELPER";

/**
 * 临时切换 process.platform 并在结束后恢复
 * @param {NodeJS.Platform} platform - 目标平台
 * @param {() => Promise<T>} fn - 在目标平台下执行的异步逻辑
 * @returns {Promise<T>} 回调结果
 */
async function withPlatform<T>(
  platform: NodeJS.Platform,
  fn: () => Promise<T>,
): Promise<T> {
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", {
    value: platform,
    configurable: true,
  });
  try {
    return await fn();
  } finally {
    if (descriptor) {
      Object.defineProperty(process, "platform", descriptor);
    }
  }
}

/**
 * 恢复环境变量
 * @param {string} name - 变量名
 * @param {string | undefined} value - 原值
 * @returns {void}
 */
function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}

/**
 * 在目录下创建可执行的 helper 文件
 * @param {string} dir - 目标目录
 * @returns {string} helper 绝对路径
 */
function makeExecutableHelper(dir: string): string {
  const helper = join(dir, "landlock-exec");
  writeFileSync(helper, "#!/bin/sh\nexit 0\n");
  chmodSync(helper, 0o755);
  return helper;
}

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

// 对应 sandbox-permission.feature → 场景大纲:沙箱 Provider 不可用时按显式缺失策略处置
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

// 对应 sandbox-permission.feature → 场景大纲:沙箱 Provider 不可用时按显式缺失策略处置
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

// 对应 sandbox-permission.feature → 场景大纲:沙箱 Provider 不可用时按显式缺失策略处置
describe("landlockProvider 可用性与生命周期", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tx-landlock-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("显式 helper 路径可执行时可用", async () => {
    const helper = makeExecutableHelper(dir);
    const prev = process.env[HELPER_ENV];
    process.env[HELPER_ENV] = helper;
    try {
      await expect(getProvider("landlock")!.isAvailable()).resolves.toBe(true);
    } finally {
      restoreEnv(HELPER_ENV, prev);
    }
  });

  it("显式 helper 路径不可执行时不可用", async () => {
    const prev = process.env[HELPER_ENV];
    process.env[HELPER_ENV] = join(dir, "missing-helper");
    try {
      await expect(getProvider("landlock")!.isAvailable()).resolves.toBe(false);
    } finally {
      restoreEnv(HELPER_ENV, prev);
    }
  });

  it("非 Linux 平台且未显式指定时不可用", async () => {
    const prev = process.env[HELPER_ENV];
    delete process.env[HELPER_ENV];
    try {
      await withPlatform("darwin", async () => {
        await expect(getProvider("landlock")!.isAvailable()).resolves.toBe(
          false,
        );
      });
    } finally {
      restoreEnv(HELPER_ENV, prev);
    }
  });

  it("Linux 下从 PATH 找到 helper 时可用", async () => {
    const prevHelper = process.env[HELPER_ENV];
    const prevPath = process.env.PATH;
    makeExecutableHelper(dir);
    delete process.env[HELPER_ENV];
    process.env.PATH = dir;
    try {
      await withPlatform("linux", async () => {
        await expect(getProvider("landlock")!.isAvailable()).resolves.toBe(
          true,
        );
      });
    } finally {
      restoreEnv(HELPER_ENV, prevHelper);
      restoreEnv("PATH", prevPath);
    }
  });

  it("Linux 下 PATH 中没有 helper 时不可用", async () => {
    const prevHelper = process.env[HELPER_ENV];
    const prevPath = process.env.PATH;
    const emptyDir = join(dir, "empty");
    mkdirSync(emptyDir);
    delete process.env[HELPER_ENV];
    process.env.PATH = emptyDir;
    try {
      await withPlatform("linux", async () => {
        await expect(getProvider("landlock")!.isAvailable()).resolves.toBe(
          false,
        );
      });
    } finally {
      restoreEnv(HELPER_ENV, prevHelper);
      restoreEnv("PATH", prevPath);
    }
  });

  it("按档位包装命令，dispose 后清空档位配置", async () => {
    const helper = makeExecutableHelper(dir);
    const prev = process.env[HELPER_ENV];
    process.env[HELPER_ENV] = helper;
    try {
      const provider = getProvider("landlock")!;
      await provider.initialize({
        ...tierConfig,
        level: "workspace-write",
        allowWrite: ["/workspace"],
      });
      const writable = await provider.wrapCommand("ls", {
        commandId: "cmd-1",
        commandText: "ls",
      });
      expect(writable).toContain("--rw-paths");
      expect(writable).toContain("/workspace");

      await provider.initialize({ ...tierConfig, level: "read-only" });
      const readOnly = await provider.wrapCommand("pwd", {
        commandId: "cmd-2",
        commandText: "pwd",
      });
      expect(readOnly).toContain("--ro-paths");
      expect(readOnly).not.toContain("--rw-paths");

      await provider.dispose();
      const afterDispose = await provider.wrapCommand("ls", {
        commandId: "cmd-3",
        commandText: "ls",
      });
      expect(afterDispose).toContain("--rw-paths");
      expect(afterDispose).not.toContain("/workspace");
    } finally {
      restoreEnv(HELPER_ENV, prev);
    }
  });
});
