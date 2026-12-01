import { describe, it, expect } from "vitest";
import { CliError } from "@tanyueran/agent-common";
import {
  runProviderWizard,
  runSetupWizard,
} from "@tanyueran/agent-core/llm/config-wizard";
import type { MultiProviderConfig } from "@tanyueran/agent-core/llm/types";
import { createMockChannels } from "./helpers/mock-channels";

describe("runSetupWizard", () => {
  it("未提供会话通道时抛错（core 不持有终端实现）", async () => {
    await expect(runSetupWizard({})).rejects.toBeInstanceOf(CliError);
  });

  it("经交互提示通道逐项收集答案并以已有配置为默认值", async () => {
    const channels = createMockChannels();
    channels.prompt.input = async (message: string) => {
      if (message === "API Key") return "sk-1";
      if (message.startsWith("Base URL")) return "https://example.com/v1";
      return "gpt-test";
    };

    const config = await runSetupWizard(
      { apiKey: "sk-old", model: "gpt-old" },
      channels,
    );

    expect(config).toEqual({
      apiKey: "sk-1",
      baseUrl: "https://example.com/v1",
      model: "gpt-test",
    });
  });
});

describe("runProviderWizard", () => {
  it("未提供会话通道时抛错", async () => {
    await expect(runProviderWizard()).rejects.toBeInstanceOf(CliError);
  });

  it("添加 Provider 后选择完成，返回多 provider 配置", async () => {
    const channels = createMockChannels();
    const actions = ["add", "done"];
    const texts = [
      "openai",
      "https://api.openai.com/v1",
      "sk-openai",
      "gpt-4o, gpt-4o-mini",
    ];
    channels.prompt.select = (async (message: string) => {
      if (message === "选择操作") {
        return actions.shift();
      }
      throw new Error(`unexpected select: ${message}`);
    }) as unknown as typeof channels.prompt.select;
    channels.prompt.input = async () => texts.shift() ?? "";

    const config = await runProviderWizard(undefined, channels);

    expect(config).toEqual({
      providers: {
        openai: {
          baseUrl: "https://api.openai.com/v1",
          apiKey: "sk-openai",
          models: ["gpt-4o", "gpt-4o-mini"],
        },
      },
      defaultProvider: "openai",
      defaultModel: "gpt-4o",
    });
  });

  it("设置默认 Provider 与模型", async () => {
    const initial: MultiProviderConfig = {
      providers: {
        openai: {
          baseUrl: "https://api.openai.com/v1",
          apiKey: "sk-1",
          models: ["gpt-4o"],
        },
        deepseek: {
          baseUrl: "https://api.deepseek.com/v1",
          apiKey: "sk-2",
          models: ["deepseek-chat", "deepseek-reasoner"],
        },
      },
      defaultProvider: "openai",
      defaultModel: "gpt-4o",
    };
    const channels = createMockChannels();
    const actions = ["default", "done"];
    channels.prompt.select = (async (message: string) => {
      if (message === "选择操作") return actions.shift();
      if (message === "选择 Provider") return "deepseek";
      if (message === "选择模型") return "deepseek-reasoner";
      throw new Error(`unexpected select: ${message}`);
    }) as unknown as typeof channels.prompt.select;

    const config = await runProviderWizard(initial, channels);

    expect(config?.defaultProvider).toBe("deepseek");
    expect(config?.defaultModel).toBe("deepseek-reasoner");
  });

  it("编辑与删除 Provider 后保持默认项有效", async () => {
    const initial: MultiProviderConfig = {
      providers: {
        openai: {
          baseUrl: "https://api.openai.com/v1",
          apiKey: "sk-1",
          models: ["gpt-4o"],
        },
        deepseek: {
          baseUrl: "https://api.deepseek.com/v1",
          apiKey: "sk-2",
          models: ["deepseek-chat"],
        },
      },
      defaultProvider: "openai",
      defaultModel: "gpt-4o",
    };
    const channels = createMockChannels();
    const actions = ["edit", "remove", "done"];
    const texts = [
      "https://edited.example.com/v1",
      "sk-edited",
      "edited-model",
    ];
    channels.prompt.select = (async (message: string) => {
      if (message === "选择操作") return actions.shift();
      if (message === "选择要编辑的 Provider") return "openai";
      if (message === "选择要删除的 Provider") return "deepseek";
      throw new Error(`unexpected select: ${message}`);
    }) as unknown as typeof channels.prompt.select;
    channels.prompt.input = async () => texts.shift() ?? "";
    channels.prompt.confirm = async () => true;

    const config = await runProviderWizard(initial, channels);

    expect(config?.providers).toEqual({
      openai: {
        baseUrl: "https://edited.example.com/v1",
        apiKey: "sk-edited",
        models: ["edited-model"],
      },
    });
    expect(config?.defaultProvider).toBe("openai");
    expect(config?.defaultModel).toBe("edited-model");
  });

  it("未添加任何 Provider 时完成返回 undefined", async () => {
    const channels = createMockChannels();
    channels.prompt.select = (async () => "done") as unknown as typeof channels.prompt.select;

    const config = await runProviderWizard(undefined, channels);

    expect(config).toBeUndefined();
    expect(channels.output.texts.join("\n")).toContain("已取消");
  });
});
