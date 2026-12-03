/**
 * llm/provider-config：多 Provider 配置的归一化与旧格式迁移
 * 只做配置解析与校验，不依赖任何终端实现；读取路径与告警出口由调用方注入
 */
import type { SessionChannels } from "../channels";
import { parseThinkingStyle } from "./thinking";
import type {
  MultiProviderConfig,
  ProviderConfig,
  ThinkingLevel,
} from "./types";

/** 配置来源：新旧两种 llm 段字段的并集（字段可能来自配置文件原始 JSON） */
export interface ProviderConfigSource {
  /** 新格式：多 provider 配置段 */
  providers?: unknown;
  /** 新格式：默认 provider 名称 */
  defaultProvider?: string;
  /** 新格式：默认模型 */
  defaultModel?: string;
  /** 旧格式：API 基础地址 */
  baseUrl?: string;
  /** 旧格式：API 密钥 */
  apiKey?: string;
  /** 旧格式：模型名称 */
  model?: string;
}

/**
 * 判断值是否为普通对象（排除数组与 null）
 * @param {unknown} value - 待判断的值
 * @returns {boolean} 普通对象时为 true
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 输出配置告警：经输出通道展示
 * @param {SessionChannels} channels - 会话通道集合
 * @param {string} message - 告警文本
 * @returns {void}
 */
function warn(channels: SessionChannels, message: string): void {
  channels.output.warn(message);
}

/**
 * 根据 baseUrl 推断 provider 名称：用于旧格式配置自动迁移的命名
 * @param {string} baseUrl - API 基础地址
 * @returns {string} 推断出的 provider 名称，无法识别时为 custom
 */
export function inferProviderName(baseUrl: string): string {
  if (baseUrl.includes("openai.com")) return "openai";
  if (baseUrl.includes("anthropic.com")) return "anthropic";
  if (baseUrl.includes("deepseek.com")) return "deepseek";
  if (baseUrl.includes("volces.com") || baseUrl.includes("doubao")) return "doubao";
  if (baseUrl.includes("bigmodel.cn")) return "zhipu";
  if (baseUrl.includes("dashscope.aliyuncs.com")) return "qwen";
  return "custom";
}

/**
 * 归一化思考档位映射：只保留合法档位且值为非空字符串的项
 * @param {unknown} raw - 配置中的原始 thinkingEffortMap 段
 * @returns {Partial<Record<ThinkingLevel, string>> | undefined} 归一化结果，全部非法时为 undefined
 */
function normalizeEffortMap(
  raw: unknown,
): Partial<Record<ThinkingLevel, string>> | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const effortMap: Partial<Record<ThinkingLevel, string>> = {};
  for (const level of ["off", "low", "medium", "high"] as const) {
    const value = raw[level];
    if (typeof value === "string" && value.trim()) {
      effortMap[level] = value.trim();
    }
  }
  return Object.keys(effortMap).length > 0 ? effortMap : undefined;
}

/**
 * 归一化 provider 级计费配置：输入/输出单价必须同时为有限非负数
 * @param {unknown} raw - 配置中的原始 pricing 段
 * @param {SessionChannels} channels - 会话通道集合
 * @param {string} label - 告警中展示的配置路径
 * @returns {ProviderConfig["pricing"] | undefined} 归一化结果，非法时忽略
 */
function normalizePricing(
  raw: unknown,
  channels: SessionChannels,
  label: string,
): ProviderConfig["pricing"] | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const { inputPerMillion, outputPerMillion } = raw;
  const validInput =
    typeof inputPerMillion === "number" &&
    Number.isFinite(inputPerMillion) &&
    inputPerMillion >= 0;
  const validOutput =
    typeof outputPerMillion === "number" &&
    Number.isFinite(outputPerMillion) &&
    outputPerMillion >= 0;
  if (!validInput || !validOutput) {
    if (inputPerMillion !== undefined || outputPerMillion !== undefined) {
      warn(
        channels,
        `${label}.pricing 配置非法（inputPerMillion/outputPerMillion 需为有限非负数），已忽略`,
      );
    }
    return undefined;
  }
  const pricing: ProviderConfig["pricing"] = {
    inputPerMillion,
    outputPerMillion,
  };
  if (typeof raw.currency === "string" && raw.currency.trim()) {
    pricing.currency = raw.currency.trim();
  }
  return pricing;
}

/**
 * 归一化模型列表：去空白、去空串并去重
 * @param {unknown} raw - 配置中的原始 models 段
 * @returns {string[]} 归一化后的模型列表
 */
function normalizeModels(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const models: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      continue;
    }
    const model = item.trim();
    if (model && !models.includes(model)) {
      models.push(model);
    }
  }
  return models;
}

/**
 * 归一化单个 provider 配置：baseUrl 与 apiKey 必填，其余字段非法时忽略
 * @param {string} name - provider 名称（用于告警路径）
 * @param {unknown} raw - 原始 provider 配置
 * @param {SessionChannels} channels - 会话通道集合
 * @returns {ProviderConfig | undefined} 归一化结果，必填项缺失时返回 undefined
 */
export function normalizeProviderConfig(
  name: string,
  raw: unknown,
  channels: SessionChannels,
): ProviderConfig | undefined {
  if (!isRecord(raw)) {
    warn(channels, `llm.providers.${name} 配置非法（需为对象），已忽略`);
    return undefined;
  }
  const baseUrl = typeof raw.baseUrl === "string" ? raw.baseUrl.trim() : "";
  const apiKey = typeof raw.apiKey === "string" ? raw.apiKey.trim() : "";
  if (!baseUrl || !apiKey) {
    warn(channels, `llm.providers.${name} 缺少 baseUrl 或 apiKey，已忽略`);
    return undefined;
  }
  const provider: ProviderConfig = {
    baseUrl,
    apiKey,
    models: normalizeModels(raw.models),
  };
  if (raw.thinkingStyle !== undefined) {
    try {
      const style = parseThinkingStyle(
        typeof raw.thinkingStyle === "string" ? raw.thinkingStyle : undefined,
      );
      if (style) {
        provider.thinkingStyle = style;
      }
    } catch (err) {
      warn(
        channels,
        `llm.providers.${name}.thinkingStyle 配置非法，已忽略：${(err as Error).message}`,
      );
    }
  }
  const effortMap = normalizeEffortMap(raw.thinkingEffortMap);
  if (effortMap) {
    provider.thinkingEffortMap = effortMap;
  }
  const pricing = normalizePricing(
    raw.pricing,
    channels,
    `llm.providers.${name}`,
  );
  if (pricing) {
    provider.pricing = pricing;
  }
  return provider;
}

/**
 * 从归一化后的 providers 中确定默认 provider 与默认模型
 * @param {Record<string, ProviderConfig>} providers - 归一化后的 provider 表（非空）
 * @param {string | undefined} defaultProvider - 配置声明的默认 provider
 * @param {string | undefined} defaultModel - 配置声明的默认模型
 * @param {SessionChannels} channels - 会话通道集合
 * @returns {MultiProviderConfig} 完整的多 provider 配置
 */
function buildMultiProviderConfig(
  providers: Record<string, ProviderConfig>,
  defaultProvider: string | undefined,
  defaultModel: string | undefined,
  channels: SessionChannels,
): MultiProviderConfig {
  const names = Object.keys(providers);
  const providerName =
    defaultProvider && providers[defaultProvider] ? defaultProvider : names[0];
  if (defaultProvider && !providers[defaultProvider]) {
    warn(
      channels,
      `llm.defaultProvider "${defaultProvider}" 不存在，已回退为 "${providerName}"`,
    );
  }
  const declaredModel =
    typeof defaultModel === "string" ? defaultModel.trim() : "";
  const provider = providers[providerName];
  let model = declaredModel;
  if (declaredModel) {
    if (provider.models.length === 0) {
      // 没有模型列表时把声明的默认模型补进列表，保证 /model 能列出当前模型
      provider.models = [declaredModel];
    } else if (!provider.models.includes(declaredModel)) {
      warn(
        channels,
        `llm.defaultModel "${declaredModel}" 不属于 Provider "${providerName}" 的模型列表，已回退为 "${provider.models[0]}"`,
      );
      model = provider.models[0];
    }
  } else {
    model = provider.models[0] || "";
  }
  if (!model) {
    warn(
      channels,
      `llm.providers.${providerName} 未配置模型列表，默认模型为空`,
    );
  }
  return {
    providers,
    defaultProvider: providerName,
    defaultModel: model,
  };
}

/**
 * 判断新格式 providers 中是否至少有一个具备必填字段的 Provider
 * 仅用于识别配置来源，不输出非法配置告警
 * @param {ProviderConfigSource} source - llm 段配置
 * @returns {boolean} 存在可用的新格式 Provider 时为 true
 */
export function hasUsableProviderRecords(source: ProviderConfigSource): boolean {
  if (!isRecord(source.providers)) {
    return false;
  }
  return Object.values(source.providers).some((raw) => {
    if (!isRecord(raw)) {
      return false;
    }
    const baseUrl = typeof raw.baseUrl === "string" ? raw.baseUrl.trim() : "";
    const apiKey = typeof raw.apiKey === "string" ? raw.apiKey.trim() : "";
    return Boolean(baseUrl && apiKey);
  });
}

/**
 * 迁移旧格式单 Provider 配置：不处理新格式 providers，也不输出告警
 * @param {ProviderConfigSource} source - llm 段配置
 * @returns {MultiProviderConfig | undefined} 旧格式配置；baseUrl 或 apiKey 缺失时为 undefined
 */
export function migrateLegacyProviderConfig(
  source: ProviderConfigSource,
): MultiProviderConfig | undefined {
  const baseUrl =
    typeof source.baseUrl === "string" ? source.baseUrl.trim() : "";
  const apiKey = typeof source.apiKey === "string" ? source.apiKey.trim() : "";
  if (!baseUrl || !apiKey) {
    return undefined;
  }
  const providerName = inferProviderName(baseUrl);
  const model = typeof source.model === "string" ? source.model.trim() : "";
  return {
    providers: {
      [providerName]: {
        baseUrl,
        apiKey,
        models: model ? [model] : [],
      },
    },
    defaultProvider: providerName,
    defaultModel: model,
  };
}

/**
 * 归一化多 provider 配置：优先解析新格式 providers，缺失或全部非法时回退旧格式迁移
 * @param {ProviderConfigSource} source - llm 段配置（可含新旧字段）
 * @param {SessionChannels} channels - 会话通道集合
 * @returns {MultiProviderConfig | undefined} 多 provider 配置；无任何有效来源时为 undefined
 */
export function normalizeMultiProviderConfig(
  source: ProviderConfigSource,
  channels: SessionChannels,
): MultiProviderConfig | undefined {
  if (isRecord(source.providers)) {
    const providers: Record<string, ProviderConfig> = {};
    for (const [name, raw] of Object.entries(source.providers)) {
      const provider = normalizeProviderConfig(name, raw, channels);
      if (provider) {
        providers[name] = provider;
      }
    }
    if (Object.keys(providers).length > 0) {
      return buildMultiProviderConfig(
        providers,
        source.defaultProvider,
        source.defaultModel,
        channels,
      );
    }
  }
  // 旧格式：baseUrl + apiKey 视为一个 provider，名称按地址推断
  return migrateLegacyProviderConfig(source);
}

/**
 * 检测并迁移旧格式配置为多 provider 格式（新格式原样归一化）
 * @param {ProviderConfigSource} llmConfig - llm 段原始配置
 * @param {SessionChannels} channels - 会话通道集合
 * @returns {MultiProviderConfig | undefined} 迁移后的配置；无可用配置时为 undefined
 */
export function migrateLlmConfig(
  llmConfig: ProviderConfigSource,
  channels: SessionChannels,
): MultiProviderConfig | undefined {
  return normalizeMultiProviderConfig(llmConfig, channels);
}

/**
 * 合并全局与项目的 providers 段：同名 provider 由项目层整体覆盖
 * @param {unknown} globalProviders - 全局配置 providers 段
 * @param {unknown} projectProviders - 项目配置 providers 段
 * @returns {Record<string, unknown> | undefined} 合并后的 providers 段
 */
export function mergeProviderRecords(
  globalProviders: unknown,
  projectProviders: unknown,
): Record<string, unknown> | undefined {
  if (isRecord(globalProviders) && isRecord(projectProviders)) {
    return { ...globalProviders, ...projectProviders };
  }
  if (isRecord(projectProviders)) {
    return projectProviders;
  }
  return isRecord(globalProviders) ? globalProviders : undefined;
}
