import { describe, it, expect } from "vitest";
import { CliError } from "@tanyueran/agent-common";
import {
  runProviderWizard,
  runSetupWizard,
} from "@tanyueran/agent-core/llm/config-wizard";
import type { MultiProviderConfig } from "@tanyueran/agent-core/llm/types";
import { createMockChannels } from "./helpers/mock-channels";

/**
 * 创建按脚本依次返回菜单动作的通道，其他选择提示返回预设值
 * @param {string[]} actions - 依次返回的「选择操作」结果
 * @param {Record<string, string>} [selects] - 其他选择提示对应的返回值
 * @returns {ReturnType<typeof createMockChannels>} mock 通道集合
 */
function createWizardChannels(
  actions: string[],
  selects: Record<string, string> = {},
): ReturnType<typeof createMockChannels> {
  const channels = createMockChannels();
  channels.prompt.select = (async (message: string) => {
    if (message === "选择操作") {
      return actions.shift();
    }
    if (message in selects) {
      return selects[message];
    }
    throw new Error(`unexpected select: ${message}`);
  }) as unknown as typeof channels.prompt.select;
  return channels;
}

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

/**
 * 构造测试用的多 Provider 配置
 * @param {object} [options] - 可选覆盖项
 * @param {MultiProviderConfig["providers"]} [options.providers] - provider 表
 * @param {string} [options.defaultProvider] - 默认 provider
 * @param {string} [options.defaultModel] - 默认模型
 * @returns {MultiProviderConfig} 多 provider 配置
 */
function buildConfig(options?: {
  providers?: MultiProviderConfig["providers"];
  defaultProvider?: string;
  defaultModel?: string;
}): MultiProviderConfig {
  return {
    providers: options?.providers ?? {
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
    defaultProvider: options?.defaultProvider ?? "openai",
    defaultModel: options?.defaultModel ?? "gpt-4o",
  };
}

describe("runProviderWizard 添加 Provider 的输入校验", () => {
  it("名称为空时提示并跳过添加", async () => {
    const channels = createWizardChannels(["add", "done"]);
    channels.prompt.input = async () => "";

    const config = await runProviderWizard(undefined, channels);

    expect(config).toBeUndefined();
    expect(channels.output.texts.join("\n")).toContain(
      "Provider 名称不能为空",
    );
  });

  it("名称已存在时提示改用编辑", async () => {
    const channels = createWizardChannels(["add", "done"]);
    channels.prompt.input = async () => "openai";

    const config = await runProviderWizard(buildConfig(), channels);

    expect(config?.providers).toEqual(buildConfig().providers);
    expect(channels.output.texts.join("\n")).toContain(
      'Provider "openai" 已存在，请改用编辑',
    );
  });

  it("缺少必填项时取消添加", async () => {
    const channels = createWizardChannels(["add", "done"]);
    const texts = ["new-provider", "", "", ""];
    channels.prompt.input = async () => texts.shift() ?? "";

    const config = await runProviderWizard(undefined, channels);

    expect(config).toBeUndefined();
    expect(channels.output.texts.join("\n")).toContain(
      "均为必填，已取消添加",
    );
  });

  it("已有有效默认项时新增 Provider 不覆盖默认项", async () => {
    const channels = createWizardChannels(["add", "done"]);
    const texts = [
      "custom",
      "https://custom.example.com/v1",
      "sk-custom",
      "custom-model",
    ];
    channels.prompt.input = async () => texts.shift() ?? "";

    const config = await runProviderWizard(buildConfig(), channels);

    expect(config?.providers.custom).toEqual({
      baseUrl: "https://custom.example.com/v1",
      apiKey: "sk-custom",
      models: ["custom-model"],
    });
    expect(config?.defaultProvider).toBe("openai");
    expect(config?.defaultModel).toBe("gpt-4o");
  });
});

describe("runProviderWizard 编辑 Provider 的边界", () => {
  it("没有可编辑 Provider 时提示", async () => {
    const channels = createWizardChannels(["edit", "done"]);

    const config = await runProviderWizard(undefined, channels);

    expect(config).toBeUndefined();
    expect(channels.output.texts.join("\n")).toContain(
      "尚未配置任何 Provider",
    );
  });

  it("选中不存在的 Provider 时直接返回", async () => {
    const channels = createWizardChannels(["edit", "done"], {
      "选择要编辑的 Provider": "ghost",
    });

    const config = await runProviderWizard(buildConfig(), channels);

    expect(config?.providers).toEqual(buildConfig().providers);
  });

  it("必填项缺失时保留原配置", async () => {
    const channels = createWizardChannels(["edit", "done"], {
      "选择要编辑的 Provider": "openai",
    });
    const texts = ["", "", ""];
    channels.prompt.input = async () => texts.shift() ?? "";

    const config = await runProviderWizard(buildConfig(), channels);

    expect(config?.providers.openai).toEqual(buildConfig().providers.openai);
    expect(channels.output.texts.join("\n")).toContain("已保留原配置");
  });
});

describe("runProviderWizard 删除 Provider 的边界", () => {
  it("没有可删除 Provider 时提示", async () => {
    const channels = createWizardChannels(["remove", "done"]);

    const config = await runProviderWizard(undefined, channels);

    expect(config).toBeUndefined();
    expect(channels.output.texts.join("\n")).toContain(
      "尚未配置任何 Provider",
    );
  });

  it("取消确认时不删除 Provider", async () => {
    const channels = createWizardChannels(["remove", "done"], {
      "选择要删除的 Provider": "openai",
    });
    channels.prompt.confirm = async () => false;

    const config = await runProviderWizard(buildConfig(), channels);

    expect(config?.providers.openai).toBeDefined();
    expect(config?.defaultProvider).toBe("openai");
  });

  it("删除默认 Provider 后自动切换到剩余 Provider", async () => {
    const channels = createWizardChannels(["remove", "done"], {
      "选择要删除的 Provider": "openai",
    });
    channels.prompt.confirm = async () => true;

    const config = await runProviderWizard(buildConfig(), channels);

    expect(config?.providers.openai).toBeUndefined();
    expect(config?.defaultProvider).toBe("deepseek");
    expect(config?.defaultModel).toBe("deepseek-chat");
  });

  it("删除唯一 Provider 后完成返回 undefined", async () => {
    const initial: MultiProviderConfig = {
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
    const channels = createWizardChannels(["remove", "done"], {
      "选择要删除的 Provider": "openai",
    });
    channels.prompt.confirm = async () => true;

    const config = await runProviderWizard(initial, channels);

    expect(config).toBeUndefined();
    expect(channels.output.texts.join("\n")).toContain("已取消");
  });
});

describe("runProviderWizard 设置默认项的选择逻辑", () => {
  it("没有任何 Provider 时提示无法设置", async () => {
    const channels = createWizardChannels(["default", "done"]);

    const config = await runProviderWizard(undefined, channels);

    expect(config).toBeUndefined();
    expect(channels.output.texts.join("\n")).toContain(
      "尚未配置可用的 Provider 或模型",
    );
  });

  it("选中不存在的 Provider 时不修改默认项", async () => {
    const channels = createWizardChannels(["default", "done"], {
      "选择 Provider": "ghost",
    });

    const config = await runProviderWizard(buildConfig(), channels);

    expect(config?.defaultProvider).toBe("openai");
    expect(channels.output.texts.join("\n")).toContain(
      "尚未配置可用的 Provider 或模型",
    );
  });

  it("唯一 Provider 与唯一模型自动采用", async () => {
    const initial: MultiProviderConfig = {
      providers: {
        openai: {
          baseUrl: "https://api.openai.com/v1",
          apiKey: "sk-openai",
          models: ["gpt-4o"],
        },
      },
      defaultProvider: "",
      defaultModel: "",
    };
    const channels = createWizardChannels(["default", "done"]);

    const config = await runProviderWizard(initial, channels);

    expect(config?.defaultProvider).toBe("openai");
    expect(config?.defaultModel).toBe("gpt-4o");
  });

  it("Provider 无模型列表时提示不可用并清空默认模型", async () => {
    const initial: MultiProviderConfig = {
      providers: {
        openai: {
          baseUrl: "https://api.openai.com/v1",
          apiKey: "sk-openai",
          models: [],
        },
      },
      defaultProvider: "openai",
      defaultModel: "gpt-4o",
    };
    const channels = createWizardChannels(["default", "done"]);

    const config = await runProviderWizard(initial, channels);

    expect(config?.defaultModel).toBe("");
    expect(channels.output.texts.join("\n")).toContain(
      "尚未配置可用的 Provider 或模型",
    );
  });
});

describe("runProviderWizard 查看配置", () => {
  it("空配置时提示未配置任何 Provider", async () => {
    const channels = createWizardChannels(["view", "done"]);

    await runProviderWizard(undefined, channels);

    expect(channels.output.texts.join("\n")).toContain(
      "当前未配置任何 Provider",
    );
  });

  it("展示默认项并掩码密钥、补全空占位", async () => {
    const initial: MultiProviderConfig = {
      providers: {
        openai: {
          baseUrl: "https://api.openai.com/v1",
          apiKey: "sk-1234567890abcdef",
          models: ["gpt-4o"],
        },
        empty: {
          baseUrl: "https://empty.example.com/v1",
          apiKey: "short",
          models: [],
        },
      },
      defaultProvider: "openai",
      defaultModel: "",
    };
    const channels = createWizardChannels(["view", "done"]);

    await runProviderWizard(initial, channels);

    const output = channels.output.texts.join("\n");
    expect(output).toContain("默认：openai/（未设置）");
    expect(output).toContain(
      "- openai（https://api.openai.com/v1）模型：gpt-4o | Key：sk-1****cdef",
    );
    expect(output).toContain(
      "- empty（https://empty.example.com/v1）模型：（无） | Key：****",
    );
  });

  it("默认模型存在时按实际值展示", async () => {
    const channels = createWizardChannels(["view", "done"]);

    await runProviderWizard(buildConfig(), channels);

    expect(channels.output.texts.join("\n")).toContain("默认：openai/gpt-4o");
  });
});

describe("runProviderWizard 未知操作", () => {
  it("未知操作被忽略后继续处理后续操作", async () => {
    const channels = createWizardChannels(["bogus", "done"]);

    const config = await runProviderWizard(buildConfig(), channels);

    expect(config?.defaultProvider).toBe("openai");
    expect(config?.providers.openai).toBeDefined();
  });
});
