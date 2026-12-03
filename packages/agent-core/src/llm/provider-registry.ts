/**
 * llm/provider-registry：多 Provider 注册表
 * 统一管理 provider 查询、默认模型切换与请求参数解析，CLI / 桌面端 / 云端共用，
 * 不依赖任何终端或前端实现
 */
import { CliError } from "@tanyueran/agent-common";
import type { LlmConfig, MultiProviderConfig, ProviderConfig } from "./types";

/** 解析后的 provider 选择结果 */
export interface ResolvedProvider {
  /** provider 名称 */
  name: string;
  /** provider 配置 */
  config: ProviderConfig;
  /** 生效的模型名称 */
  model: string;
}

/** 从注册表解析出的请求参数（streamResponse 所需的最小字段） */
export interface ProviderRequest {
  /** API 基础地址 */
  baseUrl: string;
  /** API 密钥 */
  apiKey: string;
  /** 模型名称 */
  model: string;
}

/**
 * Provider 注册表：管理多 provider 配置
 * 提供查询、切换、列出可用模型的能力
 */
export class ProviderRegistry {
  /**
   * @param {MultiProviderConfig} config - 归一化后的多 provider 配置
   */
  constructor(private readonly config: MultiProviderConfig) {}

  /**
   * 获取所有 provider 名称
   * @returns {string[]} provider 名称列表（保持配置顺序）
   */
  getProviderNames(): string[] {
    return Object.keys(this.config.providers);
  }

  /**
   * 获取指定 provider 的配置
   * @param {string} name - provider 名称
   * @returns {ProviderConfig | undefined} provider 配置；不存在时为 undefined
   */
  getProvider(name: string): ProviderConfig | undefined {
    return this.config.providers[name];
  }

  /**
   * 获取指定 provider 的模型列表
   * @param {string} providerName - provider 名称
   * @returns {string[]} 模型列表；provider 不存在时为空数组
   */
  getModels(providerName: string): string[] {
    return this.config.providers[providerName]?.models ?? [];
  }

  /**
   * 获取默认 provider 名称
   * @returns {string} 默认 provider 名称
   */
  getDefaultProvider(): string {
    return this.config.defaultProvider;
  }

  /**
   * 获取默认模型
   * @returns {string} 默认模型名称
   */
  getDefaultModel(): string {
    return this.config.defaultModel;
  }

  /**
   * 获取当前生效的 provider 配置
   * @returns {{ name: string; config: ProviderConfig }} 当前 provider 名称与配置
   * @throws {CliError} 默认 provider 不存在时抛出
   */
  getCurrentProvider(): { name: string; config: ProviderConfig } {
    const name = this.config.defaultProvider;
    const config = this.config.providers[name];
    if (!config) {
      throw new CliError(`Provider "${name}" 未配置`);
    }
    return { name, config };
  }

  /**
   * 切换到指定 provider 和模型
   *
   * 允许自定义模型：模型未列在 provider.models 中时自动补入列表，
   * 保证保存配置后重新加载仍解析到当前选择，而不是回退到 models[0]
   * @param {string} providerName - 目标 provider 名称
   * @param {string} model - 目标模型名称
   * @returns {void}
   * @throws {CliError} provider 不存在或模型为空时抛出
   */
  switchTo(providerName: string, model: string): void {
    const provider = this.config.providers[providerName];
    if (!provider) {
      throw new CliError(`Provider "${providerName}" 不存在`);
    }
    const targetModel = model.trim();
    if (!targetModel) {
      throw new CliError("模型名称不能为空");
    }
    if (!provider.models.includes(targetModel)) {
      provider.models.push(targetModel);
    }
    this.config.defaultProvider = providerName;
    this.config.defaultModel = targetModel;
  }

  /**
   * 列出所有可用的 provider + model 组合
   * @returns {Array<{ provider: string; model: string }>} 组合列表
   */
  listAll(): Array<{ provider: string; model: string }> {
    const result: Array<{ provider: string; model: string }> = [];
    for (const [provider, config] of Object.entries(this.config.providers)) {
      for (const model of config.models) {
        result.push({ provider, model });
      }
    }
    return result;
  }

  /**
   * 获取配置快照：深拷贝，避免调用方修改注册表内部状态
   * @returns {MultiProviderConfig} 多 provider 配置副本
   */
  getConfig(): MultiProviderConfig {
    return structuredClone(this.config);
  }

  /**
   * 解析指定 provider 与模型：未指定时回退默认 provider / 模型
   * @param {string} [providerName] - provider 名称
   * @param {string} [model] - 模型名称
   * @returns {ResolvedProvider} 解析结果
   * @throws {CliError} provider 不存在或模型为空时抛出
   */
  resolve(providerName?: string, model?: string): ResolvedProvider {
    const name = providerName ?? this.config.defaultProvider;
    const config = this.config.providers[name];
    if (!config) {
      throw new CliError(`Provider "${name}" 不存在`);
    }
    const fallbackModel =
      (name === this.config.defaultProvider ? this.config.defaultModel : "") ||
      config.models[0] ||
      "";
    const resolvedModel = model?.trim() || fallbackModel;
    if (!resolvedModel) {
      throw new CliError(`Provider "${name}" 未配置可用模型`);
    }
    return { name, config, model: resolvedModel };
  }
}

/**
 * 从注册表创建请求参数：按 provider + model 解析出 baseUrl / apiKey / model
 * @param {ProviderRegistry} registry - provider 注册表
 * @param {string} [providerName] - provider 名称，缺省用默认 provider
 * @param {string} [model] - 模型名称，缺省用默认模型
 * @returns {ProviderRequest} 请求参数
 * @throws {CliError} provider 不存在或模型为空时抛出
 */
export function createRequestFromRegistry(
  registry: ProviderRegistry,
  providerName?: string,
  model?: string,
): ProviderRequest {
  const resolved = registry.resolve(providerName, model);
  return {
    baseUrl: resolved.config.baseUrl,
    apiKey: resolved.config.apiKey,
    model: resolved.model,
  };
}

/**
 * 把注册表中的 provider 解析为完整 LlmConfig：provider 级配置优先于基础配置
 * 用于会话内模型切换，保留基础配置中的思考档位、上下文压缩等全局字段
 * @param {LlmConfig} base - 基础配置（通常是启动时装载的配置）
 * @param {ProviderRegistry} registry - provider 注册表
 * @param {string} [providerName] - provider 名称，缺省用默认 provider
 * @param {string} [model] - 模型名称，缺省用默认模型
 * @returns {LlmConfig} 完整可用的 LLM 配置
 * @throws {CliError} provider 不存在或模型为空时抛出
 */
export function resolveLlmConfig(
  base: LlmConfig,
  registry: ProviderRegistry,
  providerName?: string,
  model?: string,
): LlmConfig {
  const resolved = registry.resolve(providerName, model);
  const next: LlmConfig = {
    apiKey: resolved.config.apiKey,
    baseUrl: resolved.config.baseUrl,
    model: resolved.model,
  };
  if (base.thinkingLevel) {
    next.thinkingLevel = base.thinkingLevel;
  }
  const thinkingStyle = resolved.config.thinkingStyle ?? base.thinkingStyle;
  if (thinkingStyle) {
    next.thinkingStyle = thinkingStyle;
  }
  const thinkingEffortMap =
    resolved.config.thinkingEffortMap ?? base.thinkingEffortMap;
  if (thinkingEffortMap) {
    next.thinkingEffortMap = thinkingEffortMap;
  }
  const pricing = resolved.config.pricing ?? base.pricing;
  if (pricing) {
    next.pricing = pricing;
  }
  if (base.context) {
    next.context = base.context;
  }
  return next;
}
