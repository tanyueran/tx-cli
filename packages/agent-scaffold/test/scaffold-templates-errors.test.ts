import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "@tanyueran/agent-common";
import { loadTemplates } from "@tanyueran/agent-scaffold/scaffold/templates";

/** 模板根目录的可注入路径（测试用临时目录） */
const state = vi.hoisted(() => ({ root: "" }));

vi.mock("@tanyueran/agent-common", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanyueran/agent-common")>();
  return { ...actual, findNearestDirUp: () => state.root };
});

/**
 * 写入一个模板目录及其 template.json
 * @param {string} kind - 模板种类目录
 * @param {string} name - 模板相对目录
 * @param {unknown} manifest - template.json 内容
 * @returns {string} 模板目录绝对路径
 */
function writeTemplate(kind: string, name: string, manifest: unknown): string {
  const dir = join(state.root, "template", kind, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "template.json"), JSON.stringify(manifest));
  return dir;
}

beforeEach(() => {
  state.root = mkdtempSync(join(tmpdir(), "tx-template-errors-"));
});

afterEach(() => {
  rmSync(state.root, { recursive: true, force: true });
});

describe("loadTemplates 异常与边界", () => {
  it("模板根目录不存在时抛出明确错误", () => {
    mkdirSync(join(state.root, "template"), { recursive: true });

    expect(() => loadTemplates("project")).toThrow(CliError);
    expect(() => loadTemplates("project")).toThrow(/模板目录不存在/);
  });

  it("template.json 解析失败时抛出带路径的错误", () => {
    const dir = join(state.root, "template", "project", "bad");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "template.json"), "{ not-json");

    expect(() => loadTemplates("project")).toThrow(/模板配置解析失败/);
  });

  it("label 缺失或非字符串时抛出错误", () => {
    writeTemplate("project", "no-label", {});
    expect(() => loadTemplates("project")).toThrow(/缺少有效的 label/);

    rmSync(join(state.root, "template", "project", "no-label"), {
      recursive: true,
      force: true,
    });
    writeTemplate("project", "blank-label", { label: "  " });
    expect(() => loadTemplates("project")).toThrow(/缺少有效的 label/);
  });

  it("目录存在但没有可用模板时抛出错误", () => {
    mkdirSync(join(state.root, "template", "project"), { recursive: true });

    expect(() => loadTemplates("project")).toThrow(/没有可用的模板/);
  });

  it("递归收集模板、跳过普通文件并按 value 排序", () => {
    writeTemplate("project", "vue/b-app", { label: "B 模板" });
    writeTemplate("project", "vue/a-app", { label: "A 模板" });
    writeTemplate("project", "react/app", { label: "React 模板" });
    // 根目录下的普通文件应被跳过（statSync(...).isDirectory() 为 false 分支）
    writeFileSync(join(state.root, "template", "project", "README.md"), "#");

    const templates = loadTemplates("project");

    expect(templates.map((template) => template.value)).toEqual([
      "react/app",
      "vue/a-app",
      "vue/b-app",
    ]);
    expect(templates.map((template) => template.label)).toEqual([
      "React 模板",
      "A 模板",
      "B 模板",
    ]);
    expect(templates.every((template) => template.path.startsWith("/"))).toBe(
      true,
    );
  });
});
