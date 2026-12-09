import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Tool } from "@tanyueran/agent-core/tools/types";
import type { McpServerConfig, McpServerStatus } from "@tanyueran/agent-core/mcp/types";

/** 可注入的配置加载结果、连接结果与管理器实例记录 */
const state = vi.hoisted(() => ({
  servers: new Map<string, unknown>(),
  loadWarnings: [] as string[],
  statuses: [] as unknown[],
  tools: [] as unknown[],
  toolWarnings: [] as string[],
  instances: [] as Array<{ servers: unknown; options: unknown }>,
}));

vi.mock("@tanyueran/agent-core/mcp/config", () => ({
  loadMcpServers: () => ({
    servers: state.servers,
    warnings: [...state.loadWarnings],
  }),
}));

vi.mock("@tanyueran/agent-core/mcp/manager", () => ({
  // 测试桩：连接结果与工具列表全部由 state 注入
  McpManager: class {
    /**
     * 记录构造参数供断言
     * @param {unknown} servers - 服务器配置表
     * @param {unknown} [options] - 管理器选项
     */
    constructor(servers: unknown, options?: unknown) {
      state.instances.push({ servers, options });
    }

    /**
     * 返回预置的连接状态
     * @returns {Promise<unknown[]>} 连接状态列表
     */
    async connectAll(): Promise<unknown[]> {
      return state.statuses;
    }

    /**
     * 返回预置的工具与告警
     * @returns {{ tools: unknown[]; warnings: string[] }} 工具列表与告警
     */
    listTools(): { tools: unknown[]; warnings: string[] } {
      return { tools: state.tools, warnings: [...state.toolWarnings] };
    }

    /**
     * 关闭为空操作
     * @returns {Promise<void>}
     */
    async closeAll(): Promise<void> {}
  },
}));

const { connectMcpServers } = await import(
  "@tanyueran/agent-core/mcp/setup"
);

beforeEach(() => {
  state.servers = new Map<string, unknown>();
  state.loadWarnings = [];
  state.statuses = [];
  state.tools = [];
  state.toolWarnings = [];
  state.instances = [];
});

describe("connectMcpServers", () => {
  it("禁用 MCP 时直接返回空结果，不加载配置", async () => {
    const result = await connectMcpServers(false);

    expect(result).toEqual({
      manager: undefined,
      tools: [],
      summary: undefined,
      warnings: [],
    });
    expect(state.instances).toHaveLength(0);
  });

  it("未配置服务器时返回配置加载警告且不创建管理器", async () => {
    state.loadWarnings = ["配置文件损坏"];

    const result = await connectMcpServers(true);

    expect(result.manager).toBeUndefined();
    expect(result.tools).toEqual([]);
    expect(result.summary).toBeUndefined();
    expect(result.warnings).toEqual(["配置文件损坏"]);
    expect(state.instances).toHaveLength(0);
  });

  it("部分服务器连接失败时汇总状态与警告，并透传 roots 选项", async () => {
    state.servers = new Map<string, unknown>([
      ["ok", { type: "http", url: "https://a.example.com" }],
      ["bad", { type: "http", url: "https://b.example.com" }],
    ]);
    state.loadWarnings = ["配置警告"];
    state.statuses = [
      { name: "ok", type: "http", ok: true, toolCount: 2 },
      { name: "bad", type: "http", ok: false, error: "连接超时", toolCount: 0 },
    ] satisfies McpServerStatus[];
    state.tools = [{}];
    state.toolWarnings = ["工具重名"];
    const roots = [{ uri: "file:///workspace", name: "workspace" }];

    const result = await connectMcpServers(true, roots);

    expect(result.manager).toBeDefined();
    expect(result.tools).toEqual(state.tools as Tool[]);
    expect(result.summary).toMatchObject({
      okCount: 1,
      totalCount: 2,
      toolCount: 2,
    });
    expect(result.summary?.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(result.warnings).toEqual([
      "配置警告",
      "MCP 服务器 bad 连接失败：连接超时",
      "工具重名",
    ]);
    expect(state.instances).toHaveLength(1);
    expect(state.instances[0].options).toEqual({ roots });
  });

  it("全部服务器连接成功时警告仅来自配置与工具列举", async () => {
    state.servers = new Map<string, McpServerConfig>([
      ["ok", { type: "stdio", command: "demo" }],
    ]);
    state.statuses = [
      { name: "ok", type: "stdio", ok: true, toolCount: 1 },
    ] satisfies McpServerStatus[];

    const result = await connectMcpServers(true);

    expect(result.warnings).toEqual([]);
    expect(result.summary).toMatchObject({
      okCount: 1,
      totalCount: 1,
      toolCount: 1,
    });
    expect(state.instances[0].options).toEqual({ roots: undefined });
  });
});
