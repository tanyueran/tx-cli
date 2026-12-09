import { afterEach, describe, expect, it, vi } from "vitest";
import { webSearchTool } from "@tanyueran/agent-core/tools/builtin/web-search";

/**
 * 构造仅包含 web-search 所需字段的假响应
 * @param {object} options - 状态码与响应正文
 * @param {string} options.body - 响应正文
 * @param {number} [options.status] - HTTP 状态码，缺省 200
 * @returns {Response} 模拟的 fetch Response
 */
function mockResponse(options: { body: string; status?: number }): Response {
  const { body, status = 200 } = options;
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => body,
  } as unknown as Response;
}

/**
 * 读取第 n 次 fetch 调用中的 JSON-RPC 请求体
 * @param {ReturnType<typeof vi.fn>} fetchMock - fetch 的 mock 对象
 * @param {number} [index] - 调用序号，缺省 0
 * @returns {Record<string, any>} 解析后的请求体
 */
function readRequestBody(
  fetchMock: ReturnType<typeof vi.fn>,
  index = 0,
): Record<string, any> {
  const init = fetchMock.mock.calls[index]?.[1] as RequestInit | undefined;
  return JSON.parse(String(init?.body)) as Record<string, any>;
}

/** 单条 JSON-RPC 成功响应：包含两个文本块与一个非文本块 */
const SUCCESS_RPC = {
  jsonrpc: "2.0",
  id: 1,
  result: {
    content: [
      { type: "text", text: "标题 A" },
      { type: "text", text: "摘要 B" },
      { type: "image", data: "ignored" },
    ],
  },
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("webSearchTool.execute", () => {
  it("缺少或空白 query 时直接失败，不发起网络请求", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");

    await expect(webSearchTool.execute({})).resolves.toEqual({
      ok: false,
      output: "缺少必填参数 query（搜索关键词）",
    });
    await expect(
      webSearchTool.execute({ query: "   " }),
    ).resolves.toEqual({
      ok: false,
      output: "缺少必填参数 query（搜索关键词）",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("解析 JSON 响应并拼接文本块，query 去除首尾空格", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        mockResponse({ body: JSON.stringify(SUCCESS_RPC) }),
      );

    const result = await webSearchTool.execute({ query: "  天气  " });

    expect(result).toEqual({ ok: true, output: "标题 A\n摘要 B" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("https://mcp.exa.ai/mcp");
    const body = readRequestBody(fetchMock);
    expect(body.method).toBe("tools/call");
    expect(body.params.name).toBe("web_search_exa");
    expect(body.params.arguments).toMatchObject({
      query: "天气",
      type: "auto",
      numResults: 8,
      livecrawl: "fallback",
    });
  });

  it("解析 SSE 响应中的 JSON-RPC 结果", async () => {
    const sseBody = [
      "event: message",
      `data: ${JSON.stringify(SUCCESS_RPC)}`,
      "",
      "event: done",
      "data: {}",
      "",
    ].join("\n");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      mockResponse({ body: sseBody }),
    );

    await expect(webSearchTool.execute({ query: "新闻" })).resolves.toEqual({
      ok: true,
      output: "标题 A\n摘要 B",
    });
  });

  it.each([
    { label: "0 钳制到 1", input: 0, expected: 1 },
    { label: "超过上限钳制到 10", input: 99, expected: 10 },
    { label: "小数截断", input: 3.9, expected: 3 },
    { label: "字符串回退默认值", input: "5", expected: 8 },
    { label: "NaN 回退默认值", input: Number.NaN, expected: 8 },
  ])("numResults $label", async ({ input, expected }) => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        mockResponse({ body: JSON.stringify(SUCCESS_RPC) }),
      );

    await webSearchTool.execute({ query: "天气", numResults: input });

    const body = readRequestBody(fetchMock);
    expect(body.params.arguments.numResults).toBe(expected);
  });

  it("HTTP 非 2xx 时回传状态码与响应摘要", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      mockResponse({
        status: 503,
        body: "服务暂时不可用，请稍后重试",
      }),
    );

    const result = await webSearchTool.execute({ query: "天气" });

    expect(result.ok).toBe(false);
    expect(result.output).toContain("HTTP 503");
    expect(result.output).toContain("服务暂时不可用");
  });

  it("JSON-RPC error 时回传服务端错误信息", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      mockResponse({
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          error: { message: "配额不足" },
        }),
      }),
    );

    await expect(webSearchTool.execute({ query: "天气" })).resolves.toEqual({
      ok: false,
      output: "搜索服务报错: 配额不足",
    });
  });

  it("结果中没有有效文本块时返回未搜索到结果", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      mockResponse({
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { content: [{ type: "image" }] },
        }),
      }),
    );

    await expect(webSearchTool.execute({ query: "天气" })).resolves.toEqual({
      ok: true,
      output: "未搜索到相关结果（关键词：天气）",
    });
  });

  it("网络异常时转为失败输出", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("network down"),
    );

    const result = await webSearchTool.execute({ query: "天气" });

    expect(result.ok).toBe(false);
    expect(result.output).toContain("网页搜索失败: network down");
    expect(result.output).toContain("关键词：天气");
  });

  it("SSE 中没有 JSON-RPC 结果时按失败处理", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      mockResponse({
        body: "event: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":1}\n\n",
      }),
    );

    const result = await webSearchTool.execute({ query: "天气" });

    expect(result.ok).toBe(false);
    expect(result.output).toContain("SSE 响应中未找到 JSON-RPC 结果");
  });

  it("SSE data 行不是合法 JSON 时按失败处理", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      mockResponse({ body: "event: message\ndata: not-json\n\n" }),
    );

    const result = await webSearchTool.execute({ query: "天气" });

    expect(result.ok).toBe(false);
    expect(result.output).toContain("网页搜索失败");
  });
});
