import { afterEach, describe, expect, it, vi } from "vitest";
import {
  htmlToMarkdown,
  webFetchTool,
} from "@tanyueran/agent-core/tools/builtin/web-fetch";

/**
 * 构造模拟响应
 * @param {object} options - 状态码、内容类型、正文与附加响应头
 * @param {boolean} [options.omitContentType] - 是否省略 content-type 响应头（模拟缺失）
 * @returns {Response} 模拟的 fetch Response
 */
function mockResponse(options: {
  body?: string;
  status?: number;
  contentType?: string;
  headers?: Record<string, string>;
  omitContentType?: boolean;
}): Response {
  const {
    body = "",
    status = 200,
    contentType = "text/html; charset=utf-8",
    headers = {},
    omitContentType = false,
  } = options;
  const bytes = new TextEncoder().encode(body);
  const headerEntries: Record<string, string> = omitContentType
    ? { ...headers }
    : { "content-type": contentType, ...headers };
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 404 ? "Not Found" : "",
    headers: new Headers(headerEntries),
    url: "",
    body: null,
    arrayBuffer: async () => bytes.slice().buffer,
  } as unknown as Response;
}

/**
 * 构造重定向响应
 * @param {string} location - 重定向目标
 * @returns {Response} 302 模拟响应
 */
function mockRedirect(location: string): Response {
  return mockResponse({
    status: 302,
    headers: { location },
  });
}

describe("htmlToMarkdown", () => {
  it("保留标题、列表、链接、强调与代码块并解码实体", () => {
    const markdown = htmlToMarkdown(
      `
      <html>
        <head>
          <title>示例标题</title>
          <style>body { color: red }</style>
        </head>
        <body>
          <h1>正文标题</h1>
          <p>这是 <strong>重点</strong> 与 <a href="/doc">链接</a>，还有 &amp; 符号。</p>
          <ul><li>第一项</li><li>第二项</li></ul>
          <pre><code class="language-js">const a = 1;</code></pre>
        </body>
      </html>
      `,
      "https://example.com/page",
    );

    expect(markdown).toContain("# 示例标题");
    expect(markdown).toContain("# 正文标题");
    expect(markdown).toContain("**重点**");
    expect(markdown).toContain("[链接](https://example.com/doc)");
    expect(markdown).toContain("& 符号");
    expect(markdown).toContain("- 第一项");
    expect(markdown).toContain("```js");
    expect(markdown).toContain("const a = 1;");
    expect(markdown).not.toContain("color: red");
  });

  it("纯文本内容不注入标题", () => {
    expect(htmlToMarkdown("hello world", "https://example.com")).toBe(
      "hello world",
    );
  });

  it("解码十进制与十六进制数字实体，未知命名实体原样保留", () => {
    const markdown = htmlToMarkdown(
      "<p>&#65;&#x41;&amp;&unknown;</p>",
      "https://example.com",
    );

    expect(markdown).toContain("AA&");
    expect(markdown).toContain("&unknown;");
  });

  it("超出 Unicode 范围的数字实体原样保留", () => {
    const markdown = htmlToMarkdown(
      "<p>&#x110000;&#999999999;</p>",
      "https://example.com",
    );

    expect(markdown).toContain("&#x110000;");
    expect(markdown).toContain("&#999999999;");
  });

  it("转换图片、强调、行内代码、无链接锚点与无语言代码块", () => {
    const markdown = htmlToMarkdown(
      `<p><img alt="图" src="/a.png"><img alt="无源">` +
        "<em>强调</em><code>a&amp;b</code><code></code>" +
        `<a name="anchor">无链接</a></p><pre>plain code</pre>`,
      "https://example.com/page",
    );

    expect(markdown).toContain("![图](https://example.com/a.png)");
    expect(markdown).toContain("*强调*");
    expect(markdown).toContain("`a&b`");
    expect(markdown).toContain("无链接");
    expect(markdown).not.toContain("![无源]");
    expect(markdown).toContain("```\nplain code");
  });

  it("只有标题时仅输出标题行", () => {
    expect(
      htmlToMarkdown(
        "<head><title>只有标题</title></head>",
        "https://example.com",
      ),
    ).toBe("# 只有标题");
  });

  it("页面地址无法解析时链接与锚点保留原文", () => {
    const markdown = htmlToMarkdown(
      `<p><a href=" ">空链接</a><a href="#top">锚点</a><a href="rel">相对</a></p>`,
      "not-a-url",
    );

    expect(markdown).toContain("[空链接]()");
    expect(markdown).toContain("[锚点](#top)");
    expect(markdown).toContain("[相对](rel)");
  });
});

describe("web_fetch", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("抓取 HTML 页面并回传来源与 Markdown", async () => {
    const fetchMock = vi.fn(async () =>
      mockResponse({
        body: "<html><body><h1>Hello</h1><p>World</p></body></html>",
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await webFetchTool.execute({
      url: "https://example.com/page",
    });

    expect(result.ok).toBe(true);
    expect(result.output).toContain("来源：https://example.com/page");
    expect(result.output).toContain("# Hello");
    expect(result.output).toContain("World");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://example.com/page",
      expect.objectContaining({ redirect: "manual" }),
    );
  });

  it("纯文本按原文返回", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        mockResponse({ body: "plain text", contentType: "text/plain" }),
      ),
    );

    const result = await webFetchTool.execute({
      url: "https://example.com/a.txt",
    });

    expect(result.ok).toBe(true);
    expect(result.output).toContain("plain text");
  });

  it("拒绝非 http/https 协议", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await webFetchTool.execute({ url: "ftp://example.com/file" });

    expect(result.ok).toBe(false);
    expect(result.output).toContain("仅支持 http/https");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("拒绝内网与本机地址", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    for (const url of [
      "http://127.0.0.1/admin",
      "http://192.168.1.1/",
      "http://localhost:8080/",
    ]) {
      const result = await webFetchTool.execute({ url });
      expect(result.ok).toBe(false);
      expect(result.output).toContain("禁止抓取内网或本机地址");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("重定向到内网地址时中止且不发起第二跳请求", async () => {
    const fetchMock = vi.fn(async () => mockRedirect("http://127.0.0.1/x"));
    vi.stubGlobal("fetch", fetchMock);

    const result = await webFetchTool.execute({
      url: "https://example.com/page",
    });

    expect(result.ok).toBe(false);
    expect(result.output).toContain("禁止抓取内网或本机地址");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("HTTP 错误转为失败输出", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => mockResponse({ status: 404, body: "not found" })),
    );

    const result = await webFetchTool.execute({
      url: "https://example.com/missing",
    });

    expect(result.ok).toBe(false);
    expect(result.output).toContain("HTTP 404");
  });

  it("不支持的内容类型直接拒绝", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        mockResponse({ body: "%PDF", contentType: "application/pdf" }),
      ),
    );

    const result = await webFetchTool.execute({
      url: "https://example.com/file.pdf",
    });

    expect(result.ok).toBe(false);
    expect(result.output).toContain("不支持的内容类型");
  });

  it("长正文按 maxChars 截断并提示 offset 续读", async () => {
    const body = "a".repeat(7000);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => mockResponse({ body, contentType: "text/plain" })),
    );

    const result = await webFetchTool.execute({
      url: "https://example.com/long",
    });

    expect(result.ok).toBe(true);
    expect(result.output).toContain("offset=6000");
    expect(result.output).toContain("全文共 7000 字符");
  });

  it("offset 续读时标注起始位置", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        mockResponse({ body: "a".repeat(7000), contentType: "text/plain" }),
      ),
    );

    const result = await webFetchTool.execute({
      url: "https://example.com/long",
      offset: 6000,
    });

    expect(result.ok).toBe(true);
    expect(result.output).toContain("续读：从第 6000 字符开始");
  });

  it("缺少 url 或 url 非字符串时返回参数错误", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    for (const args of [{}, { url: 123 }]) {
      const result = await webFetchTool.execute(args);
      expect(result.ok).toBe(false);
      expect(result.output).toContain("缺少必填参数 url");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("URL 格式无效时返回格式错误", async () => {
    const result = await webFetchTool.execute({ url: "not a url" });

    expect(result.ok).toBe(false);
    expect(result.output).toContain("URL 格式无效");
  });

  it("拒绝包含用户名或密码的 URL", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await webFetchTool.execute({
      url: "https://user:pass@example.com/",
    });

    expect(result.ok).toBe(false);
    expect(result.output).toContain("URL 不能包含用户名或密码");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("拒绝其他保留网段与 IPv6 链路本地地址", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    for (const url of [
      "http://0.0.0.0/",
      "http://10.0.0.1/",
      "http://100.64.0.1/",
      "http://169.254.1.1/",
      "http://172.20.0.1/",
      "http://192.168.0.1/",
      "http://224.0.0.1/",
      "http://[fe80::1]/",
      "http://[fd12:3456::1]/",
    ]) {
      const result = await webFetchTool.execute({ url });
      expect(result.ok).toBe(false);
      expect(result.output).toContain("禁止抓取内网或本机地址");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("重定向响应缺少 Location 时失败", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => mockResponse({ status: 302 })),
    );

    const result = await webFetchTool.execute({
      url: "https://example.com/page",
    });

    expect(result.ok).toBe(false);
    expect(result.output).toContain("重定向响应缺少 Location");
  });

  it("重定向次数超过上限时失败", async () => {
    const fetchMock = vi.fn(async () =>
      mockRedirect("https://example.com/next"),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await webFetchTool.execute({
      url: "https://example.com/page",
    });

    expect(result.ok).toBe(false);
    expect(result.output).toContain("重定向次数超过 5 次");
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it("HTTP 错误且无状态文本时仍给出状态码", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        mockResponse({ status: 500, body: "boom", contentType: "text/plain" }),
      ),
    );

    const result = await webFetchTool.execute({
      url: "https://example.com/error",
    });

    expect(result.ok).toBe(false);
    expect(result.output).toContain("抓取失败：HTTP 500（URL：");
  });

  it("缺少 content-type 时按文本识别并转换 HTML", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        mockResponse({
          body: "<html><body><h1>无类型</h1></body></html>",
          omitContentType: true,
        }),
      ),
    );

    const result = await webFetchTool.execute({
      url: "https://example.com/page",
    });

    expect(result.ok).toBe(true);
    expect(result.output).toContain("# 无类型");
  });

  it("正文为空时返回空内容提示", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => mockResponse({ body: "   ", contentType: "text/plain" })),
    );

    const result = await webFetchTool.execute({
      url: "https://example.com/empty",
    });

    expect(result.ok).toBe(true);
    expect(result.output).toContain("网页正文为空或无法提取内容");
  });

  it("响应体超过 2MB 时截断并提示", async () => {
    const body = "a".repeat(2 * 1024 * 1024 + 1);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => mockResponse({ body, contentType: "text/plain" })),
    );

    const result = await webFetchTool.execute({
      url: "https://example.com/huge",
    });

    expect(result.ok).toBe(true);
    expect(result.output).toContain("响应体超过 2MB");
  });

  it("请求超时转为超时提示", async () => {
    const timeoutError = new Error("timed out");
    timeoutError.name = "TimeoutError";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw timeoutError;
      }),
    );

    const result = await webFetchTool.execute({
      url: "https://example.com/slow",
    });

    expect(result.ok).toBe(false);
    expect(result.output).toContain("请求超时（25 秒）");
  });

  it("抛出非 Error 异常时按字符串展示原因", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw "boom";
      }),
    );

    const result = await webFetchTool.execute({
      url: "https://example.com/page",
    });

    expect(result.ok).toBe(false);
    expect(result.output).toContain("网页抓取失败：boom");
  });

  it("ruleKey 使用规范化后的最终 URL，非法输入保留原文", () => {
    const ruleKey = webFetchTool.permission?.ruleKey;
    expect(ruleKey).toBeDefined();
    if (!ruleKey) {
      return;
    }

    expect(ruleKey({ url: " https://example.com/a " })).toBe(
      "web_fetch(https://example.com/a)",
    );
    expect(ruleKey({ url: "not a url" })).toBe("web_fetch(not a url)");
    expect(ruleKey({ url: 123 })).toBe("web_fetch()");
  });
});
