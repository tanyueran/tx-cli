import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  loadLlmConfig,
  loadLlmProviderRegistry,
  saveProviderRegistry,
} from "@tanyueran/agent-core/llm/config";
import {
  inferProviderName,
  migrateLlmConfig,
  normalizeMultiProviderConfig,
} from "@tanyueran/agent-core/llm/provider-config";
import { createMockChannels } from "./helpers/mock-channels";

/** 测试用临时目录 */
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tx-cli-provider-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("inferProviderName", () => {
  it("按常见服务地址推断 provider 名称", () => {
    expect(inferProviderName("https://api.openai.com/v1")).toBe("openai");
    expect(inferProviderName("https://api.deepseek.com/v1")).toBe("deepseek");
    expect(inferProviderName("https://example.com/v1")).toBe("custom");
  });
});

describe("migrateLlmConfig", () => {
  it("旧格式迁移为按地址推断名称的单 provider 配置", () => {
    const channels = createMockChannels();

    const config = migrateLlmConfig(
      {
        baseUrl: "https://api.deepseek.com/v1",
        apiKey: "sk-ds",
        model: "deepseek-chat",
      },
      channels,
    );

    expect(config).toEqual({
      providers: {
        deepseek: {
          baseUrl: "https://api.deepseek.com/v1",
          apiKey: "sk-ds",
          models: ["deepseek-chat"],
        },
      },
      defaultProvider: "deepseek",
      defaultModel: "deepseek-chat",
    });
  });

  it("新格式缺省项回退为第一个 provider 与模型", () => {
    const channels = createMockChannels();

    const config = normalizeMultiProviderConfig(
      {
        providers: {
          openai: {
            baseUrl: "https://api.openai.com/v1",
            apiKey: "sk-1",
            models: ["gpt-4o", "gpt-4o-mini"],
          },
          deepseek: {
            baseUrl: "https://api.deepseek.com/v1",
            apiKey: "sk-2",
            models: ["deepseek-chat"],
          },
        },
      },
      channels,
    );

    expect(config?.defaultProvider).toBe("openai");
    expect(config?.defaultModel).toBe("gpt-4o");
  });

  it("非法 provider 被忽略并告警，可回退旧格式字段", () => {
    const channels = createMockChannels();

    const config = migrateLlmConfig(
      {
        providers: {
          broken: { baseUrl: "https://broken.example.com/v1" },
        },
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-openai",
        model: "gpt-4o",
      },
      channels,
    );

    expect(config?.defaultProvider).toBe("openai");
    expect(channels.output.texts.join("\n")).toContain("已忽略");
  });
});

describe("loadLlmConfig 多 provider", () => {
  it("按默认 provider 与模型解析为扁平配置", async () => {
    const globalPath = join(dir, "global.json");
    const projectPath = join(dir, "none.json");
    writeFileSync(
      globalPath,
      JSON.stringify({
        llm: {
          providers: {
            openai: {
              baseUrl: "https://api.openai.com/v1",
              apiKey: "sk-openai",
              models: ["gpt-4o", "gpt-4o-mini"],
            },
            deepseek: {
              baseUrl: "https://api.deepseek.com/v1",
              apiKey: "sk-deepseek",
              models: ["deepseek-chat"],
            },
          },
          defaultProvider: "deepseek",
          defaultModel: "deepseek-chat",
          thinkingLevel: "low",
          context: { maxContextTokens: 128_000 },
        },
      }),
    );

    const config = await loadLlmConfig(
      createMockChannels(),
      globalPath,
      projectPath,
    );

    expect(config).toEqual({
      apiKey: "sk-deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      thinkingLevel: "low",
      context: { maxContextTokens: 128_000 },
    });
  });

  it("项目级 providers 覆盖全局同名 provider 与默认模型", async () => {
    const globalPath = join(dir, "global.json");
    const projectPath = join(dir, "project.json");
    writeFileSync(
      globalPath,
      JSON.stringify({
        llm: {
          providers: {
            openai: {
              baseUrl: "https://api.openai.com/v1",
              apiKey: "sk-global",
              models: ["gpt-4o"],
            },
          },
          defaultProvider: "openai",
          defaultModel: "gpt-4o",
        },
      }),
    );
    writeFileSync(
      projectPath,
      JSON.stringify({
        llm: {
          providers: {
            openai: {
              baseUrl: "https://project.example.com/v1",
              apiKey: "sk-project",
              models: ["project-model"],
            },
          },
          defaultModel: "project-model",
        },
      }),
    );

    const config = await loadLlmConfig(
      createMockChannels(),
      globalPath,
      projectPath,
    );

    expect(config).toEqual({
      apiKey: "sk-project",
      baseUrl: "https://project.example.com/v1",
      model: "project-model",
    });
  });

  it("provider 级思考风格覆盖顶层配置", async () => {
    const globalPath = join(dir, "global.json");
    writeFileSync(
      globalPath,
      JSON.stringify({
        llm: {
          thinkingStyle: "reasoning_effort",
          providers: {
            deepseek: {
              baseUrl: "https://api.deepseek.com/v1",
              apiKey: "sk-deepseek",
              models: ["deepseek-chat"],
              thinkingStyle: "none",
            },
          },
          defaultProvider: "deepseek",
          defaultModel: "deepseek-chat",
        },
      }),
    );

    const config = await loadLlmConfig(
      createMockChannels(),
      globalPath,
      join(dir, "none.json"),
    );

    expect(config.thinkingStyle).toBe("none");
  });
});

describe("loadLlmProviderRegistry", () => {
  it("旧格式配置可装载为单 provider 注册表", () => {
    const globalPath = join(dir, "global.json");
    writeFileSync(
      globalPath,
      JSON.stringify({
        llm: {
          baseUrl: "https://api.deepseek.com/v1",
          apiKey: "sk",
          model: "deepseek-chat",
        },
      }),
    );

    const registry = loadLlmProviderRegistry(
      createMockChannels(),
      globalPath,
      join(dir, "none.json"),
    );

    expect(registry?.getProviderNames()).toEqual(["deepseek"]);
    expect(registry?.getDefaultModel()).toBe("deepseek-chat");
  });

  it("无任何配置时返回 undefined", () => {
    const registry = loadLlmProviderRegistry(
      createMockChannels(),
      join(dir, "none.json"),
      join(dir, "none.json"),
    );

    expect(registry).toBeUndefined();
  });
});

describe("saveProviderRegistry", () => {
  it("写入 providers 与默认项并移除旧格式字段", () => {
    const globalPath = join(dir, "global.json");
    writeFileSync(
      globalPath,
      JSON.stringify({
        llm: {
          baseUrl: "https://api.deepseek.com/v1",
          apiKey: "sk",
          model: "deepseek-chat",
          thinkingLevel: "low",
        },
      }),
    );
    const channels = createMockChannels();
    const registry = loadLlmProviderRegistry(
      channels,
      globalPath,
      join(dir, "none.json"),
    );
    expect(registry).toBeDefined();
    registry!.switchTo("deepseek", "deepseek-reasoner");

    saveProviderRegistry(registry!, channels, globalPath);

    const onDisk = JSON.parse(readFileSync(globalPath, "utf-8"));
    expect(onDisk.llm).toEqual({
      thinkingLevel: "low",
      providers: {
        deepseek: {
          baseUrl: "https://api.deepseek.com/v1",
          apiKey: "sk",
          models: ["deepseek-chat"],
        },
      },
      defaultProvider: "deepseek",
      defaultModel: "deepseek-reasoner",
    });
    expect(channels.output.texts.join("\n")).toContain("模型配置已保存到");
  });
});
