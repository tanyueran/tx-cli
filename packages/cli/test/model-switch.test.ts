import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProviderRegistry } from "@tanyueran/agent-core";
import type {
  ConversationSession,
  SessionChannels,
} from "@tanyueran/agent-core";
import { createModelSwitcher } from "../src/conversation/model-switch";

const { saveProviderRegistryMock } = vi.hoisted(() => ({
  saveProviderRegistryMock: vi.fn(),
}));

vi.mock("@tanyueran/agent-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanyueran/agent-core")>();
  return {
    ...actual,
    saveProviderRegistry: (...args: unknown[]) =>
      saveProviderRegistryMock(...args),
  };
});

/**
 * 创建包含两个 Provider 的测试注册表
 * @returns {ProviderRegistry} 默认模型为 gpt-4o 的注册表
 */
function makeRegistry(): ProviderRegistry {
  return new ProviderRegistry({
    providers: {
      openai: {
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-openai",
        models: ["gpt-4o"],
      },
      deepseek: {
        baseUrl: "https://api.deepseek.com/v1",
        apiKey: "sk-deepseek",
        models: ["deepseek-chat"],
      },
    },
    defaultProvider: "openai",
    defaultModel: "gpt-4o",
  });
}

beforeEach(() => {
  saveProviderRegistryMock.mockReset();
});

describe("createModelSwitcher", () => {
  it("保存失败时不修改原注册表和当前会话", () => {
    const registry = makeRegistry();
    const switchModel = vi.fn();
    const session = { switchModel } as unknown as ConversationSession;
    saveProviderRegistryMock.mockImplementation(() => {
      throw new Error("配置文件只读");
    });
    const switcher = createModelSwitcher({
      registry,
      baseLlmConfig: {
        apiKey: "fallback",
        baseUrl: "https://fallback.example.com/v1",
        model: "fallback-model",
      },
      session,
      channels: {} as SessionChannels,
    });

    expect(() => switcher.switchTo("deepseek", "deepseek-chat")).toThrow(
      "配置文件只读",
    );
    expect(registry.getDefaultProvider()).toBe("openai");
    expect(registry.getDefaultModel()).toBe("gpt-4o");
    expect(switchModel).not.toHaveBeenCalled();
  });

  it("保存成功后才提交注册表和会话配置", () => {
    const registry = makeRegistry();
    const switchModel = vi.fn();
    const session = { switchModel } as unknown as ConversationSession;
    saveProviderRegistryMock.mockImplementation((candidate: ProviderRegistry) => {
      expect(candidate.getDefaultProvider()).toBe("deepseek");
      expect(candidate.getDefaultModel()).toBe("deepseek-chat");
      // 保存发生在原注册表提交之前，失败时不会留下半生效状态
      expect(registry.getDefaultProvider()).toBe("openai");
    });
    const switcher = createModelSwitcher({
      registry,
      baseLlmConfig: {
        apiKey: "fallback",
        baseUrl: "https://fallback.example.com/v1",
        model: "fallback-model",
      },
      session,
      channels: {} as SessionChannels,
    });

    switcher.switchTo("deepseek", "deepseek-chat");

    expect(registry.getDefaultProvider()).toBe("deepseek");
    expect(registry.getDefaultModel()).toBe("deepseek-chat");
    expect(switchModel).toHaveBeenCalledWith(
      expect.objectContaining({
        apiKey: "sk-deepseek",
        baseUrl: "https://api.deepseek.com/v1",
        model: "deepseek-chat",
      }),
      "deepseek",
    );
  });
});
