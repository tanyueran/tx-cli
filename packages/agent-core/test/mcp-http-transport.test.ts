import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHttpTransport } from "@tanyueran/agent-core/mcp/http/transport";

/** SDK 传输桩捕获的构造参数（按调用顺序） */
const { captured } = vi.hoisted(() => ({
  captured: [] as Array<{ url: URL; options: unknown }>,
}));

vi.mock("@modelcontextprotocol/sdk/client/streamableHttp.js", () => ({
  // 测试桩：只记录构造参数，不建立真实网络连接
  StreamableHTTPClientTransport: class {
    /**
     * 记录 URL 与选项供断言
     * @param {URL} url - 服务器地址
     * @param {unknown} [options] - 传输选项
     */
    constructor(url: URL, options?: unknown) {
      captured.push({ url, options });
    }
  },
}));

beforeEach(() => {
  captured.length = 0;
});

describe("createHttpTransport", () => {
  it("无 headers 时只传递服务器地址", async () => {
    await createHttpTransport({
      type: "http",
      url: "https://example.com/mcp",
    });

    expect(captured).toHaveLength(1);
    expect(captured[0].url.href).toBe("https://example.com/mcp");
    expect(captured[0].options).toEqual({});
  });

  it("配置 headers 时随请求下发", async () => {
    await createHttpTransport({
      type: "http",
      url: "https://example.com/mcp",
      headers: { Authorization: "Bearer token" },
    });

    expect(captured).toHaveLength(1);
    expect(captured[0].options).toEqual({
      requestInit: { headers: { Authorization: "Bearer token" } },
    });
  });
});
