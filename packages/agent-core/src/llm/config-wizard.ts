import { CliError } from "@tanyueran/agent-common";
import type { SessionChannels } from "../channels";
import type { LlmConfig, MultiProviderConfig, ProviderConfig } from "./types";

/**
 * 首次使用的交互式引导：补全缺失的 LLM 配置（只负责收集答案，不落盘）
 *
 * 逐项经交互提示通道收集，各端可换成弹窗 / 表单 / WebSocket 往返；
 * 未提供通道时直接报错——core 不持有任何终端实现，无通道即无法完成引导
 * @param {Partial<LlmConfig>} partialConfig - 已解析出的部分配置，作为引导的默认值
 * @param {SessionChannels} [channels] - 会话通道集合（缺省时抛错）
 * @returns {Promise<LlmConfig>} 引导补全后的完整配置
 * @throws {CliError} 未提供会话通道时抛出
 */
export async function runSetupWizard(
  partialConfig: Partial<LlmConfig>,
  channels?: SessionChannels,
): Promise<LlmConfig> {
  if (!channels) {
    throw new CliError("缺少交互通道，无法完成首次使用配置向导");
  }

  const { prompt, output } = channels;
  output.warn("首次使用需要配置大模型服务（支持任何 OpenAI 兼容接口）");
  const apiKey = await prompt.input("API Key", partialConfig.apiKey);
  const baseUrl = await prompt.input(
    "Base URL（OpenAI 兼容接口地址）",
    partialConfig.baseUrl,
  );
  const model = await prompt.input("模型名称", partialConfig.model);
  return {
    apiKey: apiKey.trim(),
    baseUrl: baseUrl.trim(),
    model: model.trim(),
  };
}

/** Provider 管理菜单动作 */
type ProviderWizardAction =
  | "add"
  | "edit"
  | "remove"
  | "default"
  | "view"
  | "done";

/** Provider 管理菜单项（顺序即展示顺序） */
const PROVIDER_WIZARD_ACTIONS: Array<{
  title: string;
  value: ProviderWizardAction;
}> = [
  { title: "添加 Provider", value: "add" },
  { title: "编辑 Provider", value: "edit" },
  { title: "删除 Provider", value: "remove" },
  { title: "设置默认 Provider/Model", value: "default" },
  { title: "查看当前配置", value: "view" },
  { title: "完成", value: "done" },
];

/**
 * 解析模型列表输入：兼容英文/中文逗号分隔，去空白与空项
 * @param {string} raw - 用户输入的模型列表文本
 * @returns {string[]} 模型名称列表
 */
function parseModelsInput(raw: string): string[] {
  const models: string[] = [];
  for (const item of raw.split(/[,，]/)) {
    const model = item.trim();
    if (model && !models.includes(model)) {
      models.push(model);
    }
  }
  return models;
}

/**
 * 掩码展示密钥：仅保留首尾少量字符，避免配置视图泄露完整 API Key
 * @param {string} apiKey - 原始密钥
 * @returns {string} 掩码后的密钥文本
 */
function maskSecret(apiKey: string): string {
  if (apiKey.length <= 8) {
    return "****";
  }
  return `${apiKey.slice(0, 4)}****${apiKey.slice(-4)}`;
}

/**
 * 让默认 provider 与默认模型在增删改后保持有效
 * @param {MultiProviderConfig} config - 待修正的配置（原地修改）
 * @returns {void}
 */
function ensureDefaults(config: MultiProviderConfig): void {
  const names = Object.keys(config.providers);
  if (names.length === 0) {
    config.defaultProvider = "";
    config.defaultModel = "";
    return;
  }
  if (!config.providers[config.defaultProvider]) {
    config.defaultProvider = names[0];
  }
  const models = config.providers[config.defaultProvider].models;
  if (!models.includes(config.defaultModel)) {
    config.defaultModel = models[0] ?? "";
  }
}

/**
 * 经交互选择 provider 与模型：单选项时自动采用，避免多余确认
 * @param {MultiProviderConfig} config - 多 provider 配置
 * @param {SessionChannels} channels - 会话通道集合
 * @returns {Promise<{ provider: string; model: string } | undefined>} 选择结果；无可选项时为 undefined
 */
export async function selectProviderModel(
  config: MultiProviderConfig,
  channels: SessionChannels,
): Promise<{ provider: string; model: string } | undefined> {
  const providers = Object.keys(config.providers);
  if (providers.length === 0) {
    return undefined;
  }
  const provider =
    providers.length === 1
      ? providers[0]
      : await channels.prompt.select(
          "选择 Provider",
          providers.map((name) => ({ title: name, value: name })),
        );
  const models = config.providers[provider]?.models ?? [];
  if (models.length === 0) {
    return undefined;
  }
  const model =
    models.length === 1
      ? models[0]
      : await channels.prompt.select(
          "选择模型",
          models.map((name) => ({ title: name, value: name })),
        );
  return { provider, model };
}

/**
 * 交互式收集一个新 Provider 的完整配置
 * @param {Record<string, ProviderConfig>} providers - 已有 provider（用于重名提示）
 * @param {SessionChannels} channels - 会话通道集合
 * @returns {Promise<{ name: string; config: ProviderConfig } | undefined>} 新 provider；输入无效时为 undefined
 */
async function promptNewProvider(
  providers: Record<string, ProviderConfig>,
  channels: SessionChannels,
): Promise<{ name: string; config: ProviderConfig } | undefined> {
  const { prompt, output } = channels;
  const name = (await prompt.input("Provider 名称")).trim();
  if (!name) {
    output.warn("Provider 名称不能为空");
    return undefined;
  }
  if (providers[name]) {
    output.warn(`Provider "${name}" 已存在，请改用编辑`);
    return undefined;
  }
  const baseUrl = (await prompt.input("API Base URL")).trim();
  const apiKey = (await prompt.input("API Key")).trim();
  const models = parseModelsInput(
    await prompt.input("模型列表（逗号分隔）"),
  );
  if (!baseUrl || !apiKey || models.length === 0) {
    output.warn("Base URL、API Key 与模型列表均为必填，已取消添加");
    return undefined;
  }
  return { name, config: { baseUrl, apiKey, models } };
}

/**
 * 交互式编辑已有 Provider：各项以当前值作为默认值
 * @param {Record<string, ProviderConfig>} providers - 已有 provider（原地修改）
 * @param {SessionChannels} channels - 会话通道集合
 * @returns {Promise<string | undefined>} 被编辑的 provider 名称；放弃编辑时为 undefined
 */
async function promptEditProvider(
  providers: Record<string, ProviderConfig>,
  channels: SessionChannels,
): Promise<string | undefined> {
  const { prompt, output } = channels;
  const names = Object.keys(providers);
  if (names.length === 0) {
    output.warn("尚未配置任何 Provider");
    return undefined;
  }
  const name = await prompt.select(
    "选择要编辑的 Provider",
    names.map((item) => ({ title: item, value: item })),
  );
  const current = providers[name];
  if (!current) {
    return undefined;
  }
  const baseUrl = (
    await prompt.input("API Base URL", current.baseUrl)
  ).trim();
  const apiKey = (await prompt.input("API Key", current.apiKey)).trim();
  const models = parseModelsInput(
    await prompt.input("模型列表（逗号分隔）", current.models.join(", ")),
  );
  if (!baseUrl || !apiKey || models.length === 0) {
    output.warn("Base URL、API Key 与模型列表均为必填，已保留原配置");
    return undefined;
  }
  providers[name] = { ...current, baseUrl, apiKey, models };
  output.success(`已更新 Provider：${name}`);
  return name;
}

/**
 * 交互式删除 Provider：需二次确认，删除默认 provider 后自动切换默认项
 * @param {MultiProviderConfig} config - 多 provider 配置（原地修改）
 * @param {SessionChannels} channels - 会话通道集合
 * @returns {Promise<void>}
 */
async function promptRemoveProvider(
  config: MultiProviderConfig,
  channels: SessionChannels,
): Promise<void> {
  const { prompt, output } = channels;
  const names = Object.keys(config.providers);
  if (names.length === 0) {
    output.warn("尚未配置任何 Provider");
    return;
  }
  const name = await prompt.select(
    "选择要删除的 Provider",
    names.map((item) => ({ title: item, value: item })),
  );
  const confirmed = await prompt.confirm(`确认删除 Provider "${name}"？`, false);
  if (!confirmed) {
    return;
  }
  delete config.providers[name];
  ensureDefaults(config);
  output.success(`已删除 Provider：${name}`);
}

/**
 * 打印当前多 provider 配置：密钥掩码展示，标注默认项
 * @param {MultiProviderConfig} config - 多 provider 配置
 * @param {SessionChannels} channels - 会话通道集合
 * @returns {void}
 */
function printProviderConfig(
  config: MultiProviderConfig,
  channels: SessionChannels,
): void {
  const { output } = channels;
  if (Object.keys(config.providers).length === 0) {
    output.text("当前未配置任何 Provider");
    return;
  }
  output.text(
    `默认：${config.defaultProvider}/${config.defaultModel || "（未设置）"}`,
  );
  for (const [name, provider] of Object.entries(config.providers)) {
    output.text(
      `- ${name}（${provider.baseUrl}）模型：${provider.models.join("、") || "（无）"} | Key：${maskSecret(provider.apiKey)}`,
    );
  }
}

/**
 * 多 Provider 配置向导：添加 / 编辑 / 删除 Provider，设置默认 provider 与模型
 *
 * 只负责收集与返回配置，不落盘；调用方决定保存位置。
 * 未配置任何 provider 时选择「完成」返回 undefined，避免写入空配置。
 * @param {MultiProviderConfig} [initial] - 当前配置，作为编辑默认值与已有项
 * @param {SessionChannels} [channels] - 会话通道集合（缺省时抛错）
 * @returns {Promise<MultiProviderConfig | undefined>} 配置结果；无 provider 或取消时为 undefined
 * @throws {CliError} 未提供会话通道时抛出
 */
export async function runProviderWizard(
  initial?: MultiProviderConfig,
  channels?: SessionChannels,
): Promise<MultiProviderConfig | undefined> {
  if (!channels) {
    throw new CliError("缺少交互通道，无法完成 Provider 配置向导");
  }
  const { prompt, output } = channels;
  const config: MultiProviderConfig = {
    providers: initial ? structuredClone(initial.providers) : {},
    defaultProvider: initial?.defaultProvider ?? "",
    defaultModel: initial?.defaultModel ?? "",
  };

  for (;;) {
    const action = await prompt.select<ProviderWizardAction>(
      "选择操作",
      PROVIDER_WIZARD_ACTIONS.map((item) => ({
        title: item.title,
        value: item.value,
      })),
    );
    switch (action) {
      case "add": {
        const added = await promptNewProvider(config.providers, channels);
        if (added) {
          config.providers[added.name] = added.config;
          if (!config.providers[config.defaultProvider]) {
            config.defaultProvider = added.name;
            config.defaultModel = added.config.models[0];
          }
          ensureDefaults(config);
          output.success(`已添加 Provider：${added.name}`);
        }
        break;
      }
      case "edit": {
        await promptEditProvider(config.providers, channels);
        ensureDefaults(config);
        break;
      }
      case "remove": {
        await promptRemoveProvider(config, channels);
        break;
      }
      case "default": {
        const selected = await selectProviderModel(config, channels);
        if (!selected) {
          output.warn("尚未配置可用的 Provider 或模型");
          break;
        }
        config.defaultProvider = selected.provider;
        config.defaultModel = selected.model;
        output.success(
          `默认模型已设为：${selected.provider}/${selected.model}`,
        );
        break;
      }
      case "view": {
        printProviderConfig(config, channels);
        break;
      }
      case "done": {
        if (Object.keys(config.providers).length === 0) {
          output.warn("未配置任何 Provider，已取消");
          return undefined;
        }
        ensureDefaults(config);
        return config;
      }
      default:
        break;
    }
  }
}
