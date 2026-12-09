import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type http from "node:http";
import { CliError } from "@tanyueran/agent-common";
import { startServer } from "../src/services/server";
import { parsePort, parseHeader } from "../src/program/command/server-command";

/** 记录测试期间启动的服务器，用例结束后统一关闭 */
const servers: http.Server[] = [];

/**
 * 启动静态服务器并登记到清理列表
 * @param {Parameters<typeof startServer>[0]} options - 服务器配置项
 * @returns {Promise<{ server: http.Server; url: string }>} server 实例与访问地址
 */
async function launch(
  options: Parameters<typeof startServer>[0],
): Promise<{ server: http.Server; url: string }> {
  const result = await startServer(options);
  servers.push(result.server);
  return result;
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          // 关闭空闲的 keep-alive 连接，避免 close 一直等待
          server.closeAllConnections();
        }),
    ),
  );
});

// 对应 file-and-server.feature → 场景:静态服务器提供文件、自定义响应头和未找到响应
describe("startServer", () => {
  it("启动成功：返回访问地址，静态文件可访问并携带自定义响应头", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tx-cli-server-"));
    try {
      writeFileSync(join(dir, "hello.txt"), "hello tx-cli");
      // port=0 由系统分配空闲端口，避免与本地服务冲突
      const { server, url } = await launch({
        port: 0,
        host: "127.0.0.1",
        directory: dir,
        header: { "X-Test-Header": "tx-cli" },
      });

      const address = server.address();
      expect(address).not.toBeNull();

      const port = (address as { port: number }).port;
      expect(url).toBe(`http://127.0.0.1:${port}`);
      const response = await fetch(`${url}/hello.txt`);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("hello tx-cli");
      expect(response.headers.get("x-test-header")).toBe("tx-cli");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("路径不存在时返回 404 Not Found", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tx-cli-server-"));
    try {
      const { server } = await launch({
        port: 0,
        host: "127.0.0.1",
        directory: dir,
      });
      const port = (server.address() as { port: number }).port;
      const response = await fetch(`http://127.0.0.1:${port}/missing.txt`);
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("Not Found");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("监听失败（端口被占用）时 reject，且不泄漏服务器实例", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tx-cli-server-"));
    try {
      const { server } = await launch({
        port: 0,
        host: "127.0.0.1",
        directory: dir,
      });
      const port = (server.address() as { port: number }).port;

      await expect(
        startServer({ port, host: "127.0.0.1", directory: dir }),
      ).rejects.toMatchObject({ code: "EADDRINUSE" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// 对应 file-and-server.feature → 场景大纲:拒绝无效的服务器端口或响应头
describe("parsePort", () => {
  it("合法端口 1-65535 之间的整数正常返回数值", () => {
    expect(parsePort("8080")).toBe(8080);
    expect(parsePort("1")).toBe(1);
    expect(parsePort("65535")).toBe(65535);
  });

  it("端口号为 0 时抛出 CliError 提示端口号无效", () => {
    expect(() => parsePort("0")).toThrow(CliError);
    expect(() => parsePort("0")).toThrow(/端口号无效/);
  });

  it("端口号超上限 65536 时抛出 CliError 提示端口号无效", () => {
    expect(() => parsePort("65536")).toThrow(CliError);
    expect(() => parsePort("65536")).toThrow(/端口号无效/);
  });

  it("小数端口 1.5 时抛出 CliError 提示端口号无效", () => {
    expect(() => parsePort("1.5")).toThrow(CliError);
    expect(() => parsePort("1.5")).toThrow(/端口号无效/);
  });

  it("非数字端口 abc 时抛出 CliError 提示端口号无效", () => {
    expect(() => parsePort("abc")).toThrow(CliError);
    expect(() => parsePort("abc")).toThrow(/端口号无效/);
  });
});

// 对应 file-and-server.feature → 场景大纲:拒绝无效的服务器端口或响应头
describe("parseHeader", () => {
  it("合法 JSON 对象正常解析为键值对", () => {
    expect(parseHeader('{"X-Test":"hello"}')).toEqual({ "X-Test": "hello" });
    expect(parseHeader('{}')).toEqual({});
  });

  it("非合法 JSON 字符串时抛出 CliError 提示不是合法的JSON", () => {
    expect(() => parseHeader("not-json")).toThrow(CliError);
    expect(() => parseHeader("not-json")).toThrow(/不是合法的JSON/);
  });

  it("JSON 解析结果为数组时抛出 CliError 提示必须是一个JSON对象", () => {
    expect(() => parseHeader("[]")).toThrow(CliError);
    expect(() => parseHeader("[]")).toThrow(/必须是一个JSON对象/);
  });

  it("JSON 解析结果为字符串时抛出 CliError 提示必须是一个JSON对象", () => {
    expect(() => parseHeader('"hello"')).toThrow(CliError);
    expect(() => parseHeader('"hello"')).toThrow(/必须是一个JSON对象/);
  });

  it("JSON 解析结果为 null 时抛出 CliError 提示必须是一个JSON对象", () => {
    expect(() => parseHeader("null")).toThrow(CliError);
    expect(() => parseHeader("null")).toThrow(/必须是一个JSON对象/);
  });
});
