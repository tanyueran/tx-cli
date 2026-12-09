import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI_BIN = fileURLToPath(new URL("../bin/tx-cli", import.meta.url));
const PACKAGE_JSON = fileURLToPath(new URL("../package.json", import.meta.url));
const CLI_VERSION = (
  JSON.parse(readFileSync(PACKAGE_JSON, "utf8")) as { version: string }
).version;

let tempRoot: string;

/**
 * 使用当前 Node 执行真实构建的 CLI，并隔离 HOME 与工作目录
 * @param {string[]} args - 传给 CLI 的命令行参数
 * @returns {SpawnSyncReturns<string>} 包含退出码、标准输出与标准错误的进程结果
 */
function runCli(args: string[]): SpawnSyncReturns<string> {
  const home = join(tempRoot, "home");
  mkdirSync(home, { recursive: true });
  return spawnSync(process.execPath, [CLI_BIN, ...args], {
    cwd: tempRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      NO_COLOR: "1",
      FORCE_COLOR: "0",
    },
    input: "",
    timeout: 15_000,
  });
}

/**
 * 在当前测试的临时目录中写入文件，并自动创建父目录
 * @param {string} relativePath - 相对临时根目录的文件路径
 * @param {string} content - 要写入的文本内容
 * @returns {string} 写入文件的绝对路径
 */
function writeFixture(relativePath: string, content: string): string {
  const filePath = join(tempRoot, relativePath);
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content);
  return filePath;
}

beforeEach(() => {
  tempRoot = mkdtempSync(join(tmpdir(), "tx-cli-process-"));
});

afterEach(() => {
  rmSync(tempRoot, { recursive: true, force: true });
});

// 对应 command-line.feature → 场景:总帮助列出全部已注册命令
// 对应 command-line.feature → 场景大纲:查看当前版本
// 对应 command-line.feature → 场景大纲:拒绝无法识别的命令或选项
// 对应 command-line.feature → 场景大纲:缺少必填位置参数时停止执行
// 对应 command-line.feature → 场景大纲:选项缺值或枚举值非法时提前失败
// 对应 conversation-entry.feature → 场景大纲:非法思考档位在装载配置前失败
// 对应 file-and-server.feature → 场景:覆盖确认后复制并排除匹配内容
// 对应 command-line.feature → 场景:用户主动取消覆盖属于正常退出
// 对应 file-and-server.feature → 场景大纲:拒绝无效的服务器端口或响应头
describe("真实构建产物的 CLI 进程行为", () => {
  it("--help 正常退出并列出主要命令", () => {
    const result = runCli(["--help"]);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Usage: tx-cli");
    for (const command of [
      "create",
      "add",
      "copy",
      "server",
      "git-rename",
      "commit-fix",
      "chat",
      "agent",
    ]) {
      expect(result.stdout).toMatch(
        new RegExp(`^\\s+${command}(?:\\s|$)`, "m"),
      );
    }
  });

  it("--version 正常退出并输出包版本", () => {
    const result = runCli(["--version"]);

    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(CLI_VERSION);
    expect(result.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("未知命令退出 1，标准错误可读且不包含堆栈", () => {
    const result = runCli(["not-a-real-command"]);

    expect(result.status).toBe(1);
    expect(result.stderr.trim()).not.toBe("");
    expect(result.stderr).toContain("unknown command");
    expect(result.stderr).toContain("not-a-real-command");
    expect(result.stderr).not.toMatch(/^\s*at\s+/m);
    expect(result.stderr).not.toContain("node:internal");
  });

  it("copy 缺少位置参数时退出 1", () => {
    const result = runCli(["copy"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("missing required argument");
    expect(result.stderr).toContain("src");
  });

  it("agent 收到非法 --sandbox 时退出 1，且不进入配置引导", () => {
    const result = runCli(["agent", "--sandbox", "not-a-sandbox"]);
    const output = `${result.stdout}\n${result.stderr}`;

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("--sandbox");
    expect(result.stderr).toContain("not-a-sandbox");
    expect(output).not.toContain("首次使用需要配置大模型服务");
    expect(output).not.toContain("API Key");
    expect(existsSync(join(tempRoot, ".tx-cli", "config.json"))).toBe(false);
    expect(existsSync(join(tempRoot, "home", ".tx-cli", "config.json"))).toBe(
      false,
    );
  });

  it("chat 收到非法 --think 时退出 1，且不进入配置引导", () => {
    const result = runCli(["chat", "--think", "extreme"]);
    const output = `${result.stdout}\n${result.stderr}`;

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("无法识别的思考档位");
    expect(result.stderr).toContain("extreme");
    expect(output).not.toContain("首次使用需要配置大模型服务");
    expect(output).not.toContain("API Key");
    expect(existsSync(join(tempRoot, ".tx-cli", "config.json"))).toBe(false);
    expect(existsSync(join(tempRoot, "home", ".tx-cli", "config.json"))).toBe(
      false,
    );
  });

  it("copy --force 真实复制目录，重复 --filter 均生效且输出统计准确", () => {
    const source = join(tempRoot, "source");
    const destination = join(tempRoot, "destination");
    const target = join(destination, "source");
    writeFixture("source/keep.txt", "新内容");
    writeFixture("source/drop.log", "应排除");
    writeFixture("source/nested/keep.md", "保留嵌套文件");
    writeFixture("source/nested/drop.tmp", "也应排除");
    writeFixture("destination/source/keep.txt", "旧内容");

    const result = runCli([
      "copy",
      source,
      destination,
      "--force",
      "--filter",
      "**/*.log",
      "--filter",
      "**/*.tmp",
    ]);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`复制完成：${source} -> ${target}`);
    expect(result.stdout).toContain("复制 2 个文件，跳过 2 项");
    expect(readFileSync(join(target, "keep.txt"), "utf8")).toBe("新内容");
    expect(readFileSync(join(target, "nested/keep.md"), "utf8")).toBe(
      "保留嵌套文件",
    );
    expect(existsSync(join(target, "drop.log"))).toBe(false);
    expect(existsSync(join(target, "nested/drop.tmp"))).toBe(false);
  });

  it("copy 目标已存在且无 --force 时：非交互环境下默认拒绝覆盖，以退出码 0 正常结束，文件保持不变", () => {
    writeFixture("source.txt", "新内容");
    writeFixture("target.txt", "旧内容");

    // stdin 空字符串时 prompts 在 EOF 后触发 onCancel → CancelError → 正常退出
    const result = runCli(["copy", "source.txt", "target.txt"]);
    const output = `${result.stdout}${result.stderr}`;

    // 取消流程最终退出码为 0（CancelError 被 index.ts 捕获后正常返回）
    expect(result.status).toBe(0);
    // 输出中应包含取消相关的提示文本
    expect(output).toMatch(/取消|覆盖|未做|confirm|cancel/i);
    expect(readFileSync(join(tempRoot, "target.txt"), "utf8")).toBe("旧内容");
  });

  it("server --port 0 退出 1，且不启动服务器", () => {
    const result = runCli(["server", "--port", "0"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("端口号无效");
    expect(result.stderr).toContain("0");
  });

  it("server --port 65536 退出 1，且不启动服务器", () => {
    const result = runCli(["server", "--port", "65536"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("端口号无效");
  });

  it("server --port abc 退出 1，且不启动服务器", () => {
    const result = runCli(["server", "--port", "abc"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("端口号无效");
  });

  it("server --header 非 JSON 退出 1，且不启动服务器", () => {
    const result = runCli(["server", "--header", "not-json"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("不是合法的JSON");
  });

  it("server --header 数组退出 1，且不启动服务器", () => {
    const result = runCli(["server", "--header", "[]"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("必须是一个JSON对象");
  });
});
