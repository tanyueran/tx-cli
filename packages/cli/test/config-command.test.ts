import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProviderRegistry } from "@tanyueran/agent-core";
import type { MultiProviderConfig } from "@tanyueran/agent-core/llm/types";
import { createMockChannels } from "./helpers/mock-channels";

const mocks = vi.hoisted(() => ({
  loadLlmProviderRegistry: vi.fn(),
  runProviderWizard: vi.fn(),
  saveProviderRegistry: vi.fn(),
  createCliChannels: vi.fn(),
}));

vi.mock("@tanyueran/agent-core", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanyueran/agent-core")>();
  return {
    ...actual,
    loadLlmProviderRegistry: mocks.loadLlmProviderRegistry,
    runProviderWizard: mocks.runProviderWizard,
    saveProviderRegistry: mocks.saveProviderRegistry,
  };
});

vi.mock("../src/channels", () => ({
  createCliChannels: mocks.createCliChannels,
}));

import { runConfigAction } from "../src/program/command/config-command";

/** 测试用的多 Provider 配置 */
const CONFIG: MultiProviderConfig = {
  providers: {
    openai: {
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-openai",
      models: ["gpt-4o"],
    },
  },
  defaultProvider: "openai",
  defaultModel: "gpt-4o",
};

let channels: ReturnType<typeof createMockChannels>;

beforeEach(() => {
  vi.clearAllMocks();
  channels = createMockChannels();
  mocks.createCliChannels.mockReturnValue(channels);
});

describe("runConfigAction", () => {
  it("没有已有配置时以 undefined 进入向导，取消后不保存", async () => {
    mocks.loadLlmProviderRegistry.mockReturnValue(undefined);
    mocks.runProviderWizard.mockResolvedValue(undefined);

    await runConfigAction();

    expect(mocks.loadLlmProviderRegistry).toHaveBeenCalledWith(channels);
    expect(mocks.runProviderWizard).toHaveBeenCalledWith(undefined, channels);
    expect(mocks.saveProviderRegistry).not.toHaveBeenCalled();
  });

  it("已有配置时把当前配置快照交给向导，取消后不保存", async () => {
    const registry = new ProviderRegistry(CONFIG);
    mocks.loadLlmProviderRegistry.mockReturnValue(registry);
    mocks.runProviderWizard.mockResolvedValue(undefined);

    await runConfigAction();

    expect(mocks.runProviderWizard).toHaveBeenCalledWith(CONFIG, channels);
    expect(mocks.saveProviderRegistry).not.toHaveBeenCalled();
  });

  it("向导返回新配置时包装为注册表并保存", async () => {
    const nextConfig: MultiProviderConfig = {
      ...CONFIG,
      defaultModel: "gpt-4o-mini",
    };
    mocks.loadLlmProviderRegistry.mockReturnValue(new ProviderRegistry(CONFIG));
    mocks.runProviderWizard.mockResolvedValue(nextConfig);

    await runConfigAction();

    expect(mocks.saveProviderRegistry).toHaveBeenCalledTimes(1);
    const [savedRegistry, savedChannels] =
      mocks.saveProviderRegistry.mock.calls[0];
    expect(savedRegistry).toBeInstanceOf(ProviderRegistry);
    expect(savedRegistry.getConfig()).toEqual(nextConfig);
    expect(savedChannels).toBe(channels);
  });
});
