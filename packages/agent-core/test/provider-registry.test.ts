import { describe, expect, it } from "vitest";
import { CliError } from "@tanyueran/agent-common";
import {
  ProviderRegistry,
  createRequestFromRegistry,
  resolveLlmConfig,
} from "@tanyueran/agent-core/llm/provider-registry";
import type {
  LlmConfig,
  MultiProviderConfig,
} from "@tanyueran/agent-core/llm/types";

/**
 * 构造测试用多 provider 配置
 * @returns {MultiProviderConfig} 含 openai / deepseek 两个 provider 的配置
 */
function makeConfig(): MultiProviderConfig {
  return {
    providers: {
      openai: {
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-openai",
        models: ["gpt-4o", "gpt-4o-mini"],
      },
      deepseek: {
        baseUrl: "https://api.deepseek.com/v1",
        apiKey: "sk-deepseek",
        models: ["deepseek-chat", "deepseek-reasoner"],
        thinkingStyle: "none",
        pricing: { inputPerMillion: 1, outputPerMillion: 2, currency: "¥" },
      },
    },
    defaultProvider: "openai",
    defaultModel: "gpt-4o",
  };
}

describe("ProviderRegistry", () => {
  it("提供 provider / 模型 / 默认项查询", () => {
    const registry = new ProviderRegistry(makeConfig());

    expect(registry.getProviderNames()).toEqual(["openai", "deepseek"]);
    expect(registry.getModels("deepseek")).toEqual([
      "deepseek-chat",
      "deepseek-reasoner",
    ]);
    expect(registry.getModels("missing")).toEqual([]);
    expect(registry.getDefaultProvider()).toBe("openai");
    expect(registry.getDefaultModel()).toBe("gpt-4o");
    expect(registry.getCurrentProvider().name).toBe("openai");
  });

  it("switchTo 更新默认 provider 与模型", () => {
    const registry = new ProviderRegistry(makeConfig());

    registry.switchTo("deepseek", "deepseek-reasoner");

    expect(registry.getDefaultProvider()).toBe("deepseek");
    expect(registry.getDefaultModel()).toBe("deepseek-reasoner");
  });

  it("switchTo 允许自定义模型并补入列表，保存-重载后仍解析到该模型", () => {
    const registry = new ProviderRegistry(makeConfig());

    registry.switchTo("openai", "  gpt-4.1-custom  ");

    expect(registry.getDefaultModel()).toBe("gpt-4.1-custom");
    expect(registry.getModels("openai")).toEqual([
      "gpt-4o",
      "gpt-4o-mini",
      "gpt-4.1-custom",
    ]);
    // 模拟保存后重新加载同一份配置：默认模型必须仍可解析，而不是回退 models[0]
    const reloaded = new ProviderRegistry(registry.getConfig());
    expect(reloaded.resolve().model).toBe("gpt-4.1-custom");
    // 重复切换同一模型不产生重复项
    reloaded.switchTo("openai", "gpt-4.1-custom");
    expect(reloaded.getModels("openai")).toEqual([
      "gpt-4o",
      "gpt-4o-mini",
      "gpt-4.1-custom",
    ]);
  });

  it("switchTo 拒绝不存在的 provider 与空模型", () => {
    const registry = new ProviderRegistry(makeConfig());

    expect(() => registry.switchTo("nope", "m")).toThrow(CliError);
    expect(() => registry.switchTo("openai", " ")).toThrow(CliError);
  });

  it("listAll 展开全部 provider + model 组合", () => {
    const registry = new ProviderRegistry(makeConfig());

    expect(registry.listAll()).toEqual([
      { provider: "openai", model: "gpt-4o" },
      { provider: "openai", model: "gpt-4o-mini" },
      { provider: "deepseek", model: "deepseek-chat" },
      { provider: "deepseek", model: "deepseek-reasoner" },
    ]);
  });

  it("getConfig 返回深拷贝，外部修改不影响注册表", () => {
    const registry = new ProviderRegistry(makeConfig());

    const snapshot = registry.getConfig();
    snapshot.providers.openai.apiKey = "changed";

    expect(registry.getProvider("openai")?.apiKey).toBe("sk-openai");
  });

  it("默认 provider 失效时 getCurrentProvider 抛错", () => {
    const config = makeConfig();
    config.defaultProvider = "missing";

    expect(() => new ProviderRegistry(config).getCurrentProvider()).toThrow(
      CliError,
    );
  });

  it("resolve 未指定模型时回退 provider 的首个模型", () => {
    const registry = new ProviderRegistry(makeConfig());

    expect(registry.resolve("deepseek")).toEqual({
      name: "deepseek",
      config: makeConfig().providers.deepseek,
      model: "deepseek-chat",
    });
  });
});

describe("createRequestFromRegistry", () => {
  it("按 provider + model 解析请求参数", () => {
    const registry = new ProviderRegistry(makeConfig());

    expect(createRequestFromRegistry(registry, "deepseek", "deepseek-reasoner"))
      .toEqual({
        baseUrl: "https://api.deepseek.com/v1",
        apiKey: "sk-deepseek",
        model: "deepseek-reasoner",
      });
  });
});

describe("resolveLlmConfig", () => {
  it("provider 级配置优先，基础配置的思考档位与上下文保留", () => {
    const base: LlmConfig = {
      apiKey: "sk-base",
      baseUrl: "https://base.example.com/v1",
      model: "base-model",
      thinkingLevel: "high",
      pricing: { inputPerMillion: 9, outputPerMillion: 9 },
      context: { maxContextTokens: 1000 },
    };
    const registry = new ProviderRegistry(makeConfig());

    const next = resolveLlmConfig(
      base,
      registry,
      "deepseek",
      "deepseek-chat",
    );

    expect(next).toEqual({
      apiKey: "sk-deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      thinkingLevel: "high",
      thinkingStyle: "none",
      pricing: { inputPerMillion: 1, outputPerMillion: 2, currency: "¥" },
      context: { maxContextTokens: 1000 },
    });
  });

  it("provider 未覆盖时沿用基础配置的思考风格与单价", () => {
    const base: LlmConfig = {
      apiKey: "sk-base",
      baseUrl: "https://base.example.com/v1",
      model: "base-model",
      thinkingStyle: "enable_thinking",
      pricing: { inputPerMillion: 3, outputPerMillion: 4 },
    };
    const registry = new ProviderRegistry(makeConfig());

    const next = resolveLlmConfig(base, registry, "openai", "gpt-4o-mini");

    expect(next.thinkingStyle).toBe("enable_thinking");
    expect(next.pricing).toEqual({ inputPerMillion: 3, outputPerMillion: 4 });
  });
});
