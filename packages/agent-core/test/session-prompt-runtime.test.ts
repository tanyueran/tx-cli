import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildSystemPrompt } from "@tanyueran/agent-core/conversation/session/prompt";
import {
  createConversationRuntime,
  disposeConversationRuntime,
} from "@tanyueran/agent-core/conversation/session/runtime";
import type { ConversationRuntime } from "@tanyueran/agent-core/conversation/session/runtime";
import type { SkillMeta } from "@tanyueran/agent-core/skills";
import { createMockChannels } from "./helpers/mock-channels";

/** 沙箱、MCP 与会话装配的桩函数 */
const {
  createSandboxContextMock,
  connectMcpServersMock,
  buildMcpRootsMock,
  assembleMock,
} = vi.hoisted(() => ({
  createSandboxContextMock: vi.fn(),
  connectMcpServersMock: vi.fn(),
  buildMcpRootsMock: vi.fn(),
  assembleMock: vi.fn(),
}));

vi.mock("@tanyueran/agent-core/sandbox", () => ({
  createSandboxContext: createSandboxContextMock,
}));

vi.mock("@tanyueran/agent-core/mcp", () => ({
  connectMcpServers: connectMcpServersMock,
  buildMcpRoots: buildMcpRootsMock,
}));

vi.mock("@tanyueran/agent-core/conversation/session/session-assembly", () => ({
  assembleSessionContext: assembleMock,
}));

/** 测试用的会话装配结果 */
const fakeAssembly = {
  systemPrompt: "系统提示",
  tools: [],
  advertisedTools: [],
  catalog: { list: () => [] },
};

beforeEach(() => {
  vi.clearAllMocks();
  buildMcpRootsMock.mockReturnValue([]);
});

describe("buildSystemPrompt", () => {
  it("无技能时仅返回基础人设", () => {
    expect(buildSystemPrompt("基础人设", [])).toBe("基础人设");
  });

  it("有技能时追加 load_skill 清单段", () => {
    const skills = [
      { name: "demo", description: "示例技能" },
    ] as unknown as SkillMeta[];

    const prompt = buildSystemPrompt("基础人设", skills);

    expect(prompt.startsWith("基础人设")).toBe(true);
    expect(prompt).toContain("load_skill");
    expect(prompt).toContain("- demo: 示例技能");
  });
});

describe("createConversationRuntime", () => {
  it("装配成功时汇总沙箱与 MCP 警告，沙箱缺省时补充写工具警告", async () => {
    const manager = { closeAll: vi.fn() };
    createSandboxContextMock.mockResolvedValue({
      sandbox: undefined,
      bashEnabled: false,
      warnings: ["沙箱警告"],
    });
    connectMcpServersMock.mockResolvedValue({
      manager,
      tools: [],
      summary: { okCount: 1, totalCount: 1, toolCount: 2, elapsedMs: 5 },
      warnings: ["MCP 警告"],
    });
    assembleMock.mockReturnValue(fakeAssembly);

    const runtime = await createConversationRuntime("基础人设", {
      mcpEnabled: true,
      channels: createMockChannels(),
    });

    expect(runtime.mcpManager).toBe(manager);
    expect(runtime.mcpSummary).toEqual({
      okCount: 1,
      totalCount: 1,
      toolCount: 2,
      elapsedMs: 5,
    });
    expect(runtime.bootWarnings).toEqual([
      "沙箱警告",
      "MCP 警告",
      expect.stringContaining("沙箱未启用"),
    ]);
    expect(connectMcpServersMock).toHaveBeenCalledWith(true, []);
    expect(buildMcpRootsMock).toHaveBeenCalledWith(undefined, process.cwd());
  });

  it("沙箱已启用且显式关闭写工具时不追加无隔离警告", async () => {
    const sandbox = { dispose: vi.fn() };
    createSandboxContextMock.mockResolvedValue({
      sandbox,
      bashEnabled: true,
      warnings: [],
    });
    connectMcpServersMock.mockResolvedValue({
      manager: undefined,
      tools: [],
      summary: undefined,
      warnings: [],
    });
    assembleMock.mockReturnValue(fakeAssembly);

    const runtime = await createConversationRuntime("基础人设", {
      mcpEnabled: false,
      writeToolsEnabled: false,
      channels: createMockChannels(),
    });

    expect(runtime.bootWarnings).toEqual([]);
    expect(runtime.sandbox).toBe(sandbox);
    expect(runtime.mcpManager).toBeUndefined();
    expect(connectMcpServersMock).toHaveBeenCalledWith(false, []);
  });

  it("会话装配失败时按相反顺序释放已建立的 MCP 与沙箱并上抛", async () => {
    const sandbox = { dispose: vi.fn() };
    const manager = { closeAll: vi.fn() };
    createSandboxContextMock.mockResolvedValue({
      sandbox,
      bashEnabled: true,
      warnings: [],
    });
    connectMcpServersMock.mockResolvedValue({
      manager,
      tools: [],
      summary: undefined,
      warnings: [],
    });
    assembleMock.mockImplementation(() => {
      throw new Error("装配失败");
    });

    await expect(
      createConversationRuntime("基础人设", {
        mcpEnabled: true,
        channels: createMockChannels(),
      }),
    ).rejects.toThrow("装配失败");

    expect(manager.closeAll).toHaveBeenCalledTimes(1);
    expect(sandbox.dispose).toHaveBeenCalledTimes(1);
  });
});

// 对应 session.feature → 场景:会话资源被完整且幂等地释放
describe("disposeConversationRuntime", () => {
  it("先关闭 MCP 连接再释放沙箱", async () => {
    const order: string[] = [];
    const mcpManager = {
      closeAll: vi.fn(async () => {
        order.push("mcp");
      }),
    };
    const sandbox = {
      dispose: vi.fn(async () => {
        order.push("sandbox");
      }),
    };

    await disposeConversationRuntime({
      mcpManager,
      sandbox,
    } as unknown as ConversationRuntime);

    expect(order).toEqual(["mcp", "sandbox"]);
  });

  it("无 MCP 与沙箱时安全返回", async () => {
    await expect(
      disposeConversationRuntime({} as ConversationRuntime),
    ).resolves.toBeUndefined();
  });
});
