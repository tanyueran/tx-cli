import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  loadLlmConfig,
  loadLlmProviderRegistry,
  loadLlmRuntimeConfig,
  saveProviderRegistry,
} from "@tanyueran/agent-core/llm/config";
import {
  hasUsableProviderRecords,
  inferProviderName,
  mergeProviderRecords,
  migrateLegacyProviderConfig,
  migrateLlmConfig,
  normalizeMultiProviderConfig,
  normalizeProviderConfig,
} from "@tanyueran/agent-core/llm/provider-config";
import {
  ProviderRegistry,
  resolveLlmConfig,
} from "@tanyueran/agent-core/llm/provider-registry";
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

    saveProviderRegistry(registry!, channels, globalPath, join(dir, "none.json"));

    const onDisk = JSON.parse(readFileSync(globalPath, "utf-8"));
    // switchTo 允许自定义模型：未列入 models 的模型会补入，保证保存-重载一致
    expect(onDisk.llm).toEqual({
      thinkingLevel: "low",
      providers: {
        deepseek: {
          baseUrl: "https://api.deepseek.com/v1",
          apiKey: "sk",
          models: ["deepseek-chat", "deepseek-reasoner"],
        },
      },
      defaultProvider: "deepseek",
      defaultModel: "deepseek-reasoner",
    });
    expect(channels.output.texts.join("\n")).toContain("模型配置已保存到");
  });

  it("项目层声明默认项时同步写入，避免下次启动被项目配置覆盖", async () => {
    const globalPath = join(dir, "global.json");
    const projectPath = join(dir, "project.json");
    writeFileSync(
      globalPath,
      JSON.stringify({
        llm: {
          providers: {
            openai: {
              baseUrl: "https://api.openai.com/v1",
              apiKey: "sk-oa",
              models: ["gpt-4o"],
            },
            deepseek: {
              baseUrl: "https://api.deepseek.com/v1",
              apiKey: "sk-ds",
              models: ["deepseek-chat"],
            },
          },
          defaultProvider: "openai",
          defaultModel: "gpt-4o",
        },
      }),
    );
    writeFileSync(
      projectPath,
      JSON.stringify({ llm: { defaultModel: "project-only-model" } }),
    );
    const channels = createMockChannels();
    const registry = loadLlmProviderRegistry(channels, globalPath, projectPath);
    expect(registry).toBeDefined();
    registry!.switchTo("deepseek", "deepseek-chat");

    saveProviderRegistry(registry!, channels, globalPath, projectPath);

    // 项目层默认项被同步覆盖，否则下次启动仍会回退到 project-only-model
    const projectOnDisk = JSON.parse(readFileSync(projectPath, "utf-8"));
    expect(projectOnDisk.llm.defaultProvider).toBe("deepseek");
    expect(projectOnDisk.llm.defaultModel).toBe("deepseek-chat");

    const reloaded = await loadLlmConfig(channels, globalPath, projectPath);
    expect(reloaded.apiKey).toBe("sk-ds");
    expect(reloaded.baseUrl).toBe("https://api.deepseek.com/v1");
    expect(reloaded.model).toBe("deepseek-chat");
  });

  it("双层旧格式保存时保留全局 Provider，且项目 Provider 只写入项目层", async () => {
    const globalPath = join(dir, "global.json");
    const projectPath = join(dir, "project.json");
    writeFileSync(
      globalPath,
      JSON.stringify({
        llm: {
          baseUrl: "https://api.openai.com/v1",
          apiKey: "sk-global-openai",
          model: "gpt-4o",
        },
      }),
    );
    writeFileSync(
      projectPath,
      JSON.stringify({
        llm: {
          baseUrl: "https://api.deepseek.com/v1",
          apiKey: "sk-project-deepseek",
          model: "deepseek-chat",
        },
      }),
    );
    const channels = createMockChannels();
    const registry = loadLlmProviderRegistry(channels, globalPath, projectPath);
    expect(registry).toBeDefined();
    expect(registry?.getProviderNames()).toEqual(["deepseek", "openai"]);
    expect(registry?.getDefaultProvider()).toBe("deepseek");

    registry!.switchTo("openai", "gpt-4o");
    saveProviderRegistry(registry!, channels, globalPath, projectPath);

    const globalOnDisk = JSON.parse(readFileSync(globalPath, "utf-8"));
    expect(globalOnDisk.llm.providers).toEqual({
      openai: {
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-global-openai",
        models: ["gpt-4o"],
      },
    });
    expect(globalOnDisk.llm.providers.deepseek).toBeUndefined();
    expect(globalOnDisk.llm.apiKey).toBeUndefined();

    const projectOnDisk = JSON.parse(readFileSync(projectPath, "utf-8"));
    expect(projectOnDisk.llm.providers).toEqual({
      deepseek: {
        baseUrl: "https://api.deepseek.com/v1",
        apiKey: "sk-project-deepseek",
        models: ["deepseek-chat"],
      },
    });
    expect(projectOnDisk.llm.defaultProvider).toBe("openai");
    expect(projectOnDisk.llm.defaultModel).toBe("gpt-4o");
    expect(projectOnDisk.llm.apiKey).toBeUndefined();
    expect(projectOnDisk.llm.baseUrl).toBeUndefined();
    expect(projectOnDisk.llm.model).toBeUndefined();

    const reloaded = await loadLlmConfig(channels, globalPath, projectPath);
    expect(reloaded.apiKey).toBe("sk-global-openai");
    expect(reloaded.model).toBe("gpt-4o");
  });

  it("项目层未声明默认项时不写入项目文件", () => {
    const globalPath = join(dir, "global.json");
    const projectPath = join(dir, "project.json");
    writeFileSync(
      globalPath,
      JSON.stringify({
        llm: {
          providers: {
            openai: {
              baseUrl: "https://api.openai.com/v1",
              apiKey: "sk-oa",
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
      JSON.stringify({ llm: { thinkingLevel: "low" } }),
    );
    const channels = createMockChannels();
    const registry = loadLlmProviderRegistry(channels, globalPath, projectPath);
    expect(registry).toBeDefined();
    registry!.switchTo("openai", "gpt-4o");

    saveProviderRegistry(registry!, channels, globalPath, projectPath);

    const projectOnDisk = JSON.parse(readFileSync(projectPath, "utf-8"));
    expect(projectOnDisk.llm).toEqual({ thinkingLevel: "low" });
    expect(existsSync(globalPath)).toBe(true);
  });
});

describe("loadLlmRuntimeConfig 切换基线", () => {
  it("切换基线只含顶层配置，不携带默认 Provider 的思考风格与单价", async () => {
    const globalPath = join(dir, "global.json");
    writeFileSync(
      globalPath,
      JSON.stringify({
        llm: {
          providers: {
            deepseek: {
              baseUrl: "https://api.deepseek.com/v1",
              apiKey: "sk-ds",
              models: ["deepseek-chat"],
              thinkingStyle: "none",
              pricing: { inputPerMillion: 1, outputPerMillion: 2 },
            },
            openai: {
              baseUrl: "https://api.openai.com/v1",
              apiKey: "sk-oa",
              models: ["gpt-4o"],
            },
          },
          defaultProvider: "deepseek",
          defaultModel: "deepseek-chat",
        },
      }),
    );

    const runtime = await loadLlmRuntimeConfig(
      createMockChannels(),
      globalPath,
      join(dir, "none.json"),
    );

    // 会话配置沿用默认 provider 的私有字段
    expect(runtime.llmConfig.thinkingStyle).toBe("none");
    expect(runtime.llmConfig.pricing).toEqual({
      inputPerMillion: 1,
      outputPerMillion: 2,
    });
    // 切换基线只保留顶层字段，不携带 deepseek 的私有配置
    expect(runtime.baseLlmConfig.thinkingStyle).toBeUndefined();
    expect(runtime.baseLlmConfig.pricing).toBeUndefined();

    const next = resolveLlmConfig(
      runtime.baseLlmConfig,
      runtime.registry!,
      "openai",
      "gpt-4o",
    );
    expect(next.baseUrl).toBe("https://api.openai.com/v1");
    expect(next.apiKey).toBe("sk-oa");
    expect(next.thinkingStyle).toBeUndefined();
    expect(next.pricing).toBeUndefined();
  });

  it("顶层配置仍作为切换回退基线保留", async () => {
    const globalPath = join(dir, "global.json");
    writeFileSync(
      globalPath,
      JSON.stringify({
        llm: {
          providers: {
            deepseek: {
              baseUrl: "https://api.deepseek.com/v1",
              apiKey: "sk-ds",
              models: ["deepseek-chat"],
              thinkingStyle: "none",
            },
            openai: {
              baseUrl: "https://api.openai.com/v1",
              apiKey: "sk-oa",
              models: ["gpt-4o"],
            },
          },
          defaultProvider: "deepseek",
          defaultModel: "deepseek-chat",
          thinkingStyle: "reasoning_effort",
          thinkingEffortMap: { low: "minimal" },
          pricing: { inputPerMillion: 3, outputPerMillion: 4 },
        },
      }),
    );

    const runtime = await loadLlmRuntimeConfig(
      createMockChannels(),
      globalPath,
      join(dir, "none.json"),
    );

    // provider 级配置覆盖顶层：会话使用 none
    expect(runtime.llmConfig.thinkingStyle).toBe("none");
    // 切换基线保留顶层配置
    expect(runtime.baseLlmConfig.thinkingStyle).toBe("reasoning_effort");
    expect(runtime.baseLlmConfig.thinkingEffortMap).toEqual({ low: "minimal" });
    expect(runtime.baseLlmConfig.pricing).toEqual({
      inputPerMillion: 3,
      outputPerMillion: 4,
    });

    const next = resolveLlmConfig(
      runtime.baseLlmConfig,
      runtime.registry!,
      "openai",
      "gpt-4o",
    );
    expect(next.thinkingStyle).toBe("reasoning_effort");
    expect(next.thinkingEffortMap).toEqual({ low: "minimal" });
    expect(next.pricing).toEqual({ inputPerMillion: 3, outputPerMillion: 4 });
  });
});

describe("默认模型校验", () => {
  it("默认模型不属于 Provider 模型列表时回退首个模型并告警", () => {
    const channels = createMockChannels();
    const config = normalizeMultiProviderConfig(
      {
        providers: {
          openai: {
            baseUrl: "https://api.openai.com/v1",
            apiKey: "sk",
            models: ["gpt-4o", "gpt-4o-mini"],
          },
        },
        defaultProvider: "openai",
        defaultModel: "gpt-3.5-turbo",
      },
      channels,
    );

    expect(config?.defaultModel).toBe("gpt-4o");
    expect(channels.output.texts.join("\n")).toContain("不属于 Provider");
  });

  it("Provider 无模型列表时把声明的默认模型补进列表", () => {
    const channels = createMockChannels();
    const config = normalizeMultiProviderConfig(
      {
        providers: {
          custom: {
            baseUrl: "https://custom.example.com/v1",
            apiKey: "sk",
            models: [],
          },
        },
        defaultProvider: "custom",
        defaultModel: "custom-model",
      },
      channels,
    );

    expect(config?.providers.custom.models).toEqual(["custom-model"]);
    expect(config?.defaultModel).toBe("custom-model");
  });
});

describe("多 Provider 配置的首次补全", () => {
  it("向导结果写回默认 Provider，不产生旧格式字段", async () => {
    const globalPath = join(dir, "global.json");
    const projectPath = join(dir, "none.json");
    writeFileSync(
      globalPath,
      JSON.stringify({
        llm: {
          providers: {
            deepseek: {
              baseUrl: "https://api.deepseek.com/v1",
              apiKey: "sk-old",
              models: [],
            },
          },
          defaultProvider: "deepseek",
          defaultModel: "",
        },
      }),
    );
    const channels = createMockChannels();
    channels.prompt.input = async (message: string) => {
      if (message === "API Key") return "sk-new";
      if (message.startsWith("Base URL")) return "https://api.deepseek.com/v1";
      return "deepseek-chat";
    };

    const runtime = await loadLlmRuntimeConfig(
      channels,
      globalPath,
      projectPath,
    );

    expect(runtime.llmConfig.model).toBe("deepseek-chat");
    expect(runtime.registry?.getModels("deepseek")).toContain("deepseek-chat");
    const onDisk = JSON.parse(readFileSync(globalPath, "utf-8"));
    expect(onDisk.llm.providers.deepseek).toEqual({
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: "sk-new",
      models: ["deepseek-chat"],
    });
    expect(onDisk.llm.defaultProvider).toBe("deepseek");
    expect(onDisk.llm.defaultModel).toBe("deepseek-chat");
    // 补全结果写回 providers 后不再落旧格式字段
    expect(onDisk.llm.apiKey).toBeUndefined();
    expect(onDisk.llm.baseUrl).toBeUndefined();
    expect(onDisk.llm.model).toBeUndefined();
  });
});

/**
 * 写入测试用的两级配置：全局层 openai，项目层 deepseek（项目层优先）
 * @returns {{ globalPath: string; projectPath: string }} 两级配置文件路径
 */
function writeLayeredProviderConfig(): {
  globalPath: string;
  projectPath: string;
} {
  const globalPath = join(dir, "global.json");
  const projectPath = join(dir, "project.json");
  writeFileSync(
    globalPath,
    JSON.stringify({
      llm: {
        providers: {
          openai: {
            baseUrl: "https://api.openai.com/v1",
            apiKey: "sk-oa",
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
          deepseek: {
            baseUrl: "https://old.example.com/v1",
            apiKey: "sk-old",
            models: ["deepseek-chat"],
          },
        },
        defaultProvider: "deepseek",
        defaultModel: "deepseek-chat",
      },
    }),
  );
  return { globalPath, projectPath };
}

describe("配置保存的分层处理", () => {
  it("项目层 Provider 的修改写回项目文件，不复制到全局层", async () => {
    const { globalPath, projectPath } = writeLayeredProviderConfig();
    const channels = createMockChannels();
    const registry = loadLlmProviderRegistry(
      channels,
      globalPath,
      projectPath,
    );
    expect(registry).toBeDefined();
    const snapshot = registry!.getConfig();
    snapshot.providers.deepseek = {
      ...snapshot.providers.deepseek,
      baseUrl: "https://new.example.com/v1",
      apiKey: "sk-new",
    };

    saveProviderRegistry(
      new ProviderRegistry(snapshot),
      channels,
      globalPath,
      projectPath,
    );

    // 项目层已包含的 Provider 不复制到全局层，避免项目密钥进入用户级配置
    const globalOnDisk = JSON.parse(readFileSync(globalPath, "utf-8"));
    expect(globalOnDisk.llm.providers.deepseek).toBeUndefined();
    expect(globalOnDisk.llm.providers.openai).toBeDefined();
    const projectOnDisk = JSON.parse(readFileSync(projectPath, "utf-8"));
    expect(projectOnDisk.llm.providers.deepseek.baseUrl).toBe(
      "https://new.example.com/v1",
    );
    expect(projectOnDisk.llm.providers.deepseek.apiKey).toBe("sk-new");

    const reloaded = await loadLlmConfig(channels, globalPath, projectPath);
    expect(reloaded.baseUrl).toBe("https://new.example.com/v1");
    expect(reloaded.apiKey).toBe("sk-new");
  });

  it("删除项目层 Provider 后写回项目文件，不会从项目层复活", () => {
    const { globalPath, projectPath } = writeLayeredProviderConfig();
    const channels = createMockChannels();
    const registry = loadLlmProviderRegistry(
      channels,
      globalPath,
      projectPath,
    );
    expect(registry).toBeDefined();
    const snapshot = registry!.getConfig();
    delete snapshot.providers.deepseek;

    saveProviderRegistry(
      new ProviderRegistry(snapshot),
      channels,
      globalPath,
      projectPath,
    );

    const projectOnDisk = JSON.parse(readFileSync(projectPath, "utf-8"));
    expect(projectOnDisk.llm.providers.deepseek).toBeUndefined();
    // 删除后默认项同步校正到仍存在的 Provider
    expect(projectOnDisk.llm.defaultProvider).toBe("openai");
    expect(projectOnDisk.llm.defaultModel).toBe("gpt-4o");

    const reloadedRegistry = loadLlmProviderRegistry(
      channels,
      globalPath,
      projectPath,
    );
    expect(reloadedRegistry?.getProviderNames()).toEqual(["openai"]);
  });
});

describe("inferProviderName 更多服务地址", () => {
  it("识别 anthropic / 火山方舟 / 智谱 / 通义地址", () => {
    expect(inferProviderName("https://api.anthropic.com/v1")).toBe(
      "anthropic",
    );
    expect(inferProviderName("https://ark.cn-beijing.volces.com/api/v3")).toBe(
      "doubao",
    );
    expect(inferProviderName("https://open.bigmodel.cn/api/paas/v4")).toBe(
      "zhipu",
    );
    expect(inferProviderName("https://dashscope.aliyuncs.com/compatible-mode")).toBe(
      "qwen",
    );
  });

  it("无法识别的地址回退为 custom", () => {
    expect(inferProviderName("https://llm.internal.example/v1")).toBe("custom");
  });
});

describe("normalizeProviderConfig 字段归一化", () => {
  it("非对象配置被忽略并告警", () => {
    const channels = createMockChannels();

    expect(normalizeProviderConfig("broken", null, channels)).toBeUndefined();
    expect(normalizeProviderConfig("broken", "text", channels)).toBeUndefined();

    expect(channels.output.texts.join("\n")).toContain("需为对象");
  });

  it("baseUrl 或 apiKey 缺失时忽略该 provider", () => {
    const channels = createMockChannels();

    const badBaseUrl = normalizeProviderConfig(
      "bad",
      { baseUrl: 123, apiKey: "sk" },
      channels,
    );
    const blankApiKey = normalizeProviderConfig(
      "bad",
      { baseUrl: "https://x.example.com", apiKey: "   " },
      channels,
    );

    expect(badBaseUrl).toBeUndefined();
    expect(blankApiKey).toBeUndefined();
    expect(channels.output.texts.join("\n")).toContain(
      "缺少 baseUrl 或 apiKey",
    );
  });

  it("非法 thinkingStyle 被忽略且不影响其余字段", () => {
    const channels = createMockChannels();

    const provider = normalizeProviderConfig(
      "openai",
      {
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk",
        models: ["gpt-4o"],
        thinkingStyle: "not-a-style",
      },
      channels,
    );

    expect(provider?.baseUrl).toBe("https://api.openai.com/v1");
    expect(provider?.thinkingStyle).toBeUndefined();
    expect(channels.output.texts.join("\n")).toContain("thinkingStyle 配置非法");
  });

  it("非字符串 thinkingStyle 视为未指定而不报错", () => {
    const channels = createMockChannels();

    const provider = normalizeProviderConfig(
      "openai",
      {
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk",
        thinkingStyle: 42,
      },
      channels,
    );

    expect(provider?.thinkingStyle).toBeUndefined();
    expect(channels.output.texts.join("\n")).not.toContain(
      "thinkingStyle 配置非法",
    );
  });

  it("thinkingEffortMap 只保留合法且非空的档位", () => {
    const channels = createMockChannels();

    const provider = normalizeProviderConfig(
      "deepseek",
      {
        baseUrl: "https://api.deepseek.com/v1",
        apiKey: "sk",
        thinkingEffortMap: {
          off: "none",
          low: "minimal",
          medium: "   ",
          high: 5,
          unknown: "ignored",
        },
      },
      channels,
    );

    expect(provider?.thinkingEffortMap).toEqual({ off: "none", low: "minimal" });
  });

  it("thinkingEffortMap 全部非法时不写入字段", () => {
    const channels = createMockChannels();

    const provider = normalizeProviderConfig(
      "deepseek",
      {
        baseUrl: "https://api.deepseek.com/v1",
        apiKey: "sk",
        thinkingEffortMap: { high: "  " },
      },
      channels,
    );

    expect(provider?.thinkingEffortMap).toBeUndefined();
  });

  it("pricing 的输入与输出单价需同时为有限非负数", () => {
    const channels = createMockChannels();

    const valid = normalizeProviderConfig(
      "openai",
      {
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk",
        pricing: {
          inputPerMillion: 1,
          outputPerMillion: 2,
          currency: "  usd  ",
        },
      },
      channels,
    );
    expect(valid?.pricing).toEqual({
      inputPerMillion: 1,
      outputPerMillion: 2,
      currency: "usd",
    });

    const blankCurrency = normalizeProviderConfig(
      "openai",
      {
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk",
        pricing: { inputPerMillion: 1, outputPerMillion: 2, currency: "   " },
      },
      channels,
    );
    expect(blankCurrency?.pricing).toEqual({
      inputPerMillion: 1,
      outputPerMillion: 2,
    });
  });

  it("pricing 非法时告警并忽略", () => {
    const channels = createMockChannels();

    const outputOnly = normalizeProviderConfig(
      "openai",
      {
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk",
        pricing: { outputPerMillion: 2 },
      },
      channels,
    );
    expect(outputOnly?.pricing).toBeUndefined();
    expect(channels.output.texts.join("\n")).toContain("pricing 配置非法");

    const bothInvalid = normalizeProviderConfig(
      "openai",
      {
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk",
        pricing: { inputPerMillion: -1, outputPerMillion: Infinity },
      },
      channels,
    );
    expect(bothInvalid?.pricing).toBeUndefined();
  });

  it("pricing 未提供单价时不额外告警", () => {
    const channels = createMockChannels();

    const provider = normalizeProviderConfig(
      "openai",
      {
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk",
        pricing: {},
      },
      channels,
    );

    expect(provider?.pricing).toBeUndefined();
    expect(channels.output.texts.join("\n")).not.toContain("pricing 配置非法");
  });

  it("models 非数组时视为空列表", () => {
    const channels = createMockChannels();

    const provider = normalizeProviderConfig(
      "openai",
      {
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk",
        models: "gpt-4o",
      },
      channels,
    );

    expect(provider?.models).toEqual([]);
  });

  it("models 忽略非字符串、空白与重复项", () => {
    const channels = createMockChannels();

    const provider = normalizeProviderConfig(
      "openai",
      {
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk",
        models: ["gpt-4o", 5, "   ", "gpt-4o", "gpt-4o-mini"],
      },
      channels,
    );

    expect(provider?.models).toEqual(["gpt-4o", "gpt-4o-mini"]);
  });
});

describe("默认 Provider 不存在时的回退", () => {
  it("回退到第一个 Provider 并告警", () => {
    const channels = createMockChannels();

    const config = normalizeMultiProviderConfig(
      {
        providers: {
          openai: {
            baseUrl: "https://api.openai.com/v1",
            apiKey: "sk",
            models: ["gpt-4o"],
          },
        },
        defaultProvider: "missing",
        defaultModel: "gpt-4o",
      },
      channels,
    );

    expect(config?.defaultProvider).toBe("openai");
    expect(channels.output.texts.join("\n")).toContain("不存在，已回退");
  });
});

describe("hasUsableProviderRecords", () => {
  it("仅在存在具备 baseUrl 与 apiKey 的记录时为 true", () => {
    expect(hasUsableProviderRecords({})).toBe(false);
    expect(hasUsableProviderRecords({ providers: [] })).toBe(false);
    expect(
      hasUsableProviderRecords({
        providers: {
          broken: null,
          noBaseUrl: { baseUrl: 1, apiKey: "sk" },
          noApiKey: { baseUrl: "https://api.openai.com/v1" },
        },
      }),
    ).toBe(false);
    expect(
      hasUsableProviderRecords({
        providers: {
          openai: { baseUrl: "https://api.openai.com/v1", apiKey: "sk" },
        },
      }),
    ).toBe(true);
  });
});

describe("migrateLegacyProviderConfig 缺省模型", () => {
  it("未提供模型时生成空模型列表", () => {
    const config = migrateLegacyProviderConfig({
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk",
    });

    expect(config?.providers.openai.models).toEqual([]);
    expect(config?.defaultModel).toBe("");
  });

  it("模型非字符串时按未提供处理", () => {
    const config = migrateLegacyProviderConfig({
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk",
      model: 123 as unknown as string,
    });

    expect(config?.providers.openai.models).toEqual([]);
    expect(config?.defaultModel).toBe("");
  });
});

describe("mergeProviderRecords", () => {
  it("按层合并或选择 providers 段", () => {
    expect(mergeProviderRecords({ a: {} }, { b: {} })).toEqual({
      a: {},
      b: {},
    });
    expect(mergeProviderRecords(null, { b: {} })).toEqual({ b: {} });
    expect(mergeProviderRecords({ a: {} }, null)).toEqual({ a: {} });
    expect(mergeProviderRecords(null, null)).toBeUndefined();
  });
});
