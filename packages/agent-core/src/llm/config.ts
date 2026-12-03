import { isDeepStrictEqual } from "node:util";
import {
  readGlobalConfig,
  resolveGlobalConfigPath,
  resolveProjectConfigPath,
  updateConfigSection,
} from "@tanyueran/agent-common";
import { mergeRecords } from "@tanyueran/agent-common";
import type { SessionChannels } from "../channels";
import { runSetupWizard } from "./config-wizard";
import {
  hasUsableProviderRecords,
  mergeProviderRecords,
  migrateLegacyProviderConfig,
  migrateLlmConfig,
} from "./provider-config";
import { ProviderRegistry } from "./provider-registry";
import { parseThinkingLevel, parseThinkingStyle } from "./thinking";
import type {
  LlmConfig,
  LlmContextConfig,
  LlmPricing,
  MultiProviderConfig,
  ThinkingLevel,
  ThinkingStyle,
} from "./types";

/** llm 段配置：旧格式单 provider 字段与新格式多 provider 字段并存 */
type LlmSection = Partial<LlmConfig> & {
  /** 新格式：多 provider 配置段（原始值，由 provider-config 归一化） */
  providers?: unknown;
  /** 新格式：默认 provider 名称 */
  defaultProvider?: string;
  /** 新格式：默认模型 */
  defaultModel?: string;
};

/** 配置文件结构：llm 段存放大模型接入配置，其余段位预留给后续功能 */
interface LlmFileConfig {
  llm?: LlmSection;
}

/**
 * 把未知值收窄为普通对象：配置段缺失或类型非法时返回空对象
 * @param {unknown} value - 待收窄的值
 * @returns {Record<string, unknown>} 普通对象（非法时为空对象）
 */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * 输出配置装载告警：经输出通道展示
 * @param {SessionChannels} channels - 会话通道集合
 * @param {string} message - 告警文本
 * @returns {void}
 */
function warnMessage(channels: SessionChannels, message: string): void {
  channels.output.warn(message);
}

/**
 * 读取指定配置文件的 llm 段：文件读取与 JSON 解析由共享模块完成，此处只做段收窄
 * @param {string} configPath - 配置文件路径
 * @param {SessionChannels} channels - 会话通道集合
 * @returns {LlmFileConfig} llm 段内容（文件不存在或损坏时为空对象）
 */
function readLlmFileConfig(
  configPath: string,
  channels: SessionChannels,
): LlmFileConfig {
  const { configData: fileConfig, warnings } = readGlobalConfig(configPath);
  for (const warning of warnings) {
    warnMessage(channels, warning);
  }
  const { llm } = fileConfig;
  return {
    llm:
      typeof llm === "object" && llm !== null && !Array.isArray(llm)
        ? (llm as LlmSection)
        : undefined,
  };
}

/**
 * 判断字符串配置项是否有效：空字符串视为未配置
 * @param {string | undefined} configValue - 配置原始值
 * @returns {string | undefined} 有效值或 undefined
 */
function normalizeText(configValue: string | undefined): string | undefined {
  return configValue ? configValue : undefined;
}

/**
 * 校验并归一化费用单价配置：只保留有限非负数的单价字段
 * 无任何有效单价时返回 undefined（仅统计 token，不估算费用）
 * @param {LlmPricing | undefined} raw - 配置文件中的原始 pricing 段
 * @param {SessionChannels} channels - 会话通道集合
 * @returns {LlmPricing | undefined} 归一化后的单价配置
 */
function normalizePricing(
  raw: LlmPricing | undefined,
  channels: SessionChannels,
): LlmPricing | undefined {
  if (!raw || typeof raw !== "object") {
    return undefined;
  }
  const pricing: LlmPricing = {};
  let hasPrice = false;
  for (const key of ["inputPerMillion", "outputPerMillion"] as const) {
    const value = raw[key];
    if (value === undefined) {
      continue;
    }
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      pricing[key] = value;
      hasPrice = true;
    } else {
      warnMessage(channels, `llm.pricing.${key} 配置非法（需为非负数），已忽略`);
    }
  }
  if (typeof raw.currency === "string" && raw.currency.trim()) {
    pricing.currency = raw.currency.trim();
  }
  return hasPrice ? pricing : undefined;
}

/**
 * 校验并归一化上下文压缩配置：逐字段丢弃非法值，全部无效时返回 undefined
 * maxContextTokens 是启用开关，缺失该项时压缩整体关闭
 * @param {LlmContextConfig | undefined} raw - 配置文件中的原始 context 段
 * @param {SessionChannels} channels - 会话通道集合
 * @returns {LlmContextConfig | undefined} 归一化后的配置
 */
function normalizeContext(
  raw: LlmContextConfig | undefined,
  channels: SessionChannels,
): LlmContextConfig | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const context: LlmContextConfig = {};
  const numericFields: Array<[keyof LlmContextConfig, string]> = [
    ["maxContextTokens", "大于 0 的整数"],
    ["compactAt", "大于 0 的数值（≤1 按窗口比例，>1 为绝对 token 数）"],
    ["keepRecentTurns", "大于 0 的整数"],
    ["summaryMaxChars", "大于 0 的整数"],
  ];
  for (const [key, expectation] of numericFields) {
    const value = raw[key];
    if (value === undefined) {
      continue;
    }
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      context[key] = value;
    } else {
      warnMessage(channels, `llm.context.${key} 配置非法（需为${expectation}），已忽略`);
    }
  }
  return Object.keys(context).length > 0 ? context : undefined;
}

/**
 * 合并两级上下文压缩配置：先各自校验，项目配置仅覆盖有效字段
 * 无效字段在归一化阶段已丢弃，不会因项目层的非法值把全局层的合法值冲掉
 * @param {LlmContextConfig | undefined} globalContext - 全局配置 context 段
 * @param {LlmContextConfig | undefined} projectContext - 项目配置 context 段
 * @param {SessionChannels} channels - 会话通道集合
 * @returns {LlmContextConfig | undefined} 合并后的配置
 */
function mergeContextConfig(
  globalContext: LlmContextConfig | undefined,
  projectContext: LlmContextConfig | undefined,
  channels: SessionChannels,
): LlmContextConfig | undefined {
  const globalCtx = normalizeContext(globalContext, channels);
  const projectCtx = normalizeContext(projectContext, channels);
  if (!globalCtx && !projectCtx) {
    return undefined;
  }
  return { ...globalCtx, ...projectCtx };
}

/** 两级配置源的解析结果：生效配置与全局原始 llm 段 */
interface ResolvedConfigSources {
  /** 按优先级合并后的生效配置 */
  partialLlmConfig: LlmSection;
  /** 全局配置文件中的原始 llm 段，用于保留未进入生效配置的旧格式 Provider */
  globalLlm?: LlmSection;
}

/**
 * 按优先级合并两级配置文件的 llm 段：项目配置 > 全局配置
 *
 * 标量字段高层覆盖低层，thinkingEffortMap 按 key 合并（项目同名覆盖全局）
 * @param {string} globalPath - 全局配置文件路径
 * @param {string | undefined} projectPath - 项目配置文件路径（缺省跳过项目层）
 * @param {SessionChannels} channels - 会话通道集合
 * @returns {ResolvedConfigSources} 生效配置与全局原始配置
 */
function resolveConfigFromSources(
  globalPath: string,
  projectPath: string | undefined,
  channels: SessionChannels,
): ResolvedConfigSources {
  const globalLlm = readLlmFileConfig(globalPath, channels).llm;
  const projectLlm = projectPath
    ? readLlmFileConfig(projectPath, channels).llm
    : undefined;
  return {
    partialLlmConfig: {
      apiKey:
        normalizeText(projectLlm?.apiKey) ?? normalizeText(globalLlm?.apiKey),
      baseUrl:
        normalizeText(projectLlm?.baseUrl) ?? normalizeText(globalLlm?.baseUrl),
      model:
        normalizeText(projectLlm?.model) ?? normalizeText(globalLlm?.model),
      // 多 provider 配置：同名 provider 由项目层整体覆盖，默认项项目优先
      providers: mergeProviderRecords(
        globalLlm?.providers,
        projectLlm?.providers,
      ),
      defaultProvider:
        normalizeText(projectLlm?.defaultProvider) ??
        normalizeText(globalLlm?.defaultProvider),
      defaultModel:
        normalizeText(projectLlm?.defaultModel) ??
        normalizeText(globalLlm?.defaultModel),
      thinkingLevel: (projectLlm?.thinkingLevel ?? globalLlm?.thinkingLevel) as
        | ThinkingLevel
        | undefined,
      thinkingStyle: (projectLlm?.thinkingStyle ?? globalLlm?.thinkingStyle) as
        | ThinkingStyle
        | undefined,
      thinkingEffortMap:
        projectLlm?.thinkingEffortMap || globalLlm?.thinkingEffortMap
          ? mergeRecords(
              globalLlm?.thinkingEffortMap ?? {},
              projectLlm?.thinkingEffortMap ?? {},
            )
          : undefined,
      // 单价配置整体覆盖（项目 > 全局），非法字段在校验时丢弃
      pricing: normalizePricing(
        projectLlm?.pricing ?? globalLlm?.pricing,
        channels,
      ),
      // 上下文压缩配置逐字段合并（项目覆盖全局），非法字段在校验时丢弃
      context: mergeContextConfig(
        globalLlm?.context,
        projectLlm?.context,
        channels,
      ),
    },
    globalLlm,
  };
}

/**
 * 迁移合并后的配置，并补入被项目旧格式覆盖的全局旧格式 Provider
 * 项目层同名 Provider 优先，全局同名配置不覆盖项目配置
 * @param {LlmSection} partialLlmConfig - 两级配置合并后的生效 llm 段
 * @param {LlmSection | undefined} globalLlm - 全局原始 llm 段
 * @param {SessionChannels} channels - 会话通道集合（告警出口）
 * @returns {MultiProviderConfig | undefined} 包含两层旧格式 Provider 的配置
 */
function migrateWithGlobalLegacyProviders(
  partialLlmConfig: LlmSection,
  globalLlm: LlmSection | undefined,
  channels: SessionChannels,
): MultiProviderConfig | undefined {
  const merged = migrateLlmConfig(partialLlmConfig, channels);
  if (!globalLlm || hasUsableProviderRecords(globalLlm)) {
    return merged;
  }
  const globalLegacy = migrateLegacyProviderConfig(globalLlm);
  if (!globalLegacy) {
    return merged;
  }
  if (!merged) {
    return globalLegacy;
  }
  for (const [name, provider] of Object.entries(globalLegacy.providers)) {
    if (merged.providers[name] === undefined) {
      merged.providers[name] = provider;
    }
  }
  return merged;
}

/**
 * 保存 LLM 配置到用户级配置文件（只替换 llm 段，其他段与缓存由共享模块处理）
 * 与现有 llm 段合并写回，保留 providers 等本函数不感知的字段
 * @param {LlmConfig} llmConfig - 完整配置
 * @param {SessionChannels} channels - 会话通道集合
 * @param {string} configPath - 配置文件路径
 * @returns {void}
 */
function saveConfigFile(
  llmConfig: LlmConfig,
  channels: SessionChannels,
  configPath: string,
): void {
  const existingLlm = asRecord(readGlobalConfig(configPath).configData.llm);
  updateConfigSection("llm", { ...existingLlm, ...llmConfig }, configPath);
  const message = `配置已保存到 ${configPath}`;
  channels.output.success(message);
}

/**
 * 用注册表中当前默认 provider 的字段覆盖基础配置：provider 级字段优先
 * provider 缺失或模型为空时保留基础配置，交由后续向导补全
 * @param {LlmSection} partialConfig - 从配置文件解析出的基础配置
 * @param {ProviderRegistry} registry - provider 注册表
 * @returns {LlmSection} 合并后的配置
 */
function applyDefaultProvider(
  partialConfig: LlmSection,
  registry: ProviderRegistry,
): LlmSection {
  const provider = registry.getProvider(registry.getDefaultProvider());
  if (!provider) {
    return partialConfig;
  }
  const fallbackModel = registry.getDefaultModel() || provider.models[0] || "";
  const model = fallbackModel || partialConfig.model || "";
  if (!fallbackModel && model) {
    // 旧格式顶层 model 兜底时补进 provider 模型列表，保证 /model 能列出当前模型
    provider.models.push(model);
  }
  return {
    ...partialConfig,
    apiKey: provider.apiKey || partialConfig.apiKey,
    baseUrl: provider.baseUrl || partialConfig.baseUrl,
    model,
    thinkingStyle: provider.thinkingStyle ?? partialConfig.thinkingStyle,
    thinkingEffortMap:
      provider.thinkingEffortMap ?? partialConfig.thinkingEffortMap,
    pricing: provider.pricing ?? partialConfig.pricing,
  };
}

/** 运行时 LLM 配置：会话配置与切换模型用的顶层回退基线 */
export interface LlmRuntimeConfig {
  /** 会话直接使用的完整配置：默认 provider 的字段已合并进来 */
  llmConfig: LlmConfig;
  /**
   * 与 provider 无关的顶层配置：仅含配置文件中顶层声明的可选字段。
   * 切换 provider 时作为回退基线，避免把默认 provider 的私有配置带到其他 provider
   */
  baseLlmConfig: LlmConfig;
  /** 多 provider 注册表：无任何可用 provider 时为 undefined */
  registry?: ProviderRegistry;
}

/**
 * 加载运行时 LLM 配置：一次读取同时得到会话配置、切换基线与多 provider 注册表
 *
 * 优先按多 provider 配置解析默认 provider/模型的字段；旧格式单 provider 配置
 * 自动迁移为同名 provider，行为与迁移前保持一致。
 * 必填三项（apiKey/baseUrl/model）任一缺失时进入交互向导补全并写盘；
 * 可选思考配置不参与引导，装载时统一校验，向导补全后原样合并保留以免落盘丢失
 *
 * @param {SessionChannels} channels - 会话通道集合（引导问询与提示的出口）
 * @param {string} [globalPath] - 全局配置文件路径（缺省 ~/.tx-cli/config.json，测试可注入）
 * @param {string} [projectPath] - 项目配置文件路径（缺省 <cwd>/.tx-cli/config.json，测试可注入）
 * @returns {Promise<LlmRuntimeConfig>} 运行时配置、切换基线与注册表
 * @throws {CliError} 思考档位或风格配置非法时抛出
 */
export async function loadLlmRuntimeConfig(
  channels: SessionChannels,
  globalPath: string = resolveGlobalConfigPath(),
  projectPath: string = resolveProjectConfigPath(process.cwd()),
): Promise<LlmRuntimeConfig> {
  const { partialLlmConfig, globalLlm } = resolveConfigFromSources(
    globalPath,
    projectPath,
    channels,
  );
  const multiProviderConfig = migrateWithGlobalLegacyProviders(
    partialLlmConfig,
    globalLlm,
    channels,
  );
  const registry = multiProviderConfig
    ? new ProviderRegistry(multiProviderConfig)
    : undefined;
  const resolvedConfig = registry
    ? applyDefaultProvider(partialLlmConfig, registry)
    : partialLlmConfig;
  const thinkingLevel = parseThinkingLevel(resolvedConfig.thinkingLevel);
  const thinkingStyle = parseThinkingStyle(resolvedConfig.thinkingStyle);
  const thinkingConfig = {
    ...(thinkingLevel ? { thinkingLevel } : {}),
    ...(thinkingStyle ? { thinkingStyle } : {}),
    ...(resolvedConfig.thinkingEffortMap
      ? { thinkingEffortMap: resolvedConfig.thinkingEffortMap }
      : {}),
    // 可选费用单价不参与引导，装载时原样保留
    ...(resolvedConfig.pricing ? { pricing: resolvedConfig.pricing } : {}),
    // 可选上下文压缩配置不参与引导，装载时原样保留
    ...(resolvedConfig.context ? { context: resolvedConfig.context } : {}),
  };
  // 切换基线只取顶层（provider 无关）字段：默认 provider 的私有配置不进入回退
  const baseThinkingLevel = parseThinkingLevel(partialLlmConfig.thinkingLevel);
  const baseThinkingStyle = parseThinkingStyle(partialLlmConfig.thinkingStyle);
  const baseLlmConfig: LlmConfig = {
    apiKey: partialLlmConfig.apiKey ?? "",
    baseUrl: partialLlmConfig.baseUrl ?? "",
    model: partialLlmConfig.model ?? "",
    ...(baseThinkingLevel ? { thinkingLevel: baseThinkingLevel } : {}),
    ...(baseThinkingStyle ? { thinkingStyle: baseThinkingStyle } : {}),
    ...(partialLlmConfig.thinkingEffortMap
      ? { thinkingEffortMap: partialLlmConfig.thinkingEffortMap }
      : {}),
    ...(partialLlmConfig.pricing ? { pricing: partialLlmConfig.pricing } : {}),
    ...(partialLlmConfig.context ? { context: partialLlmConfig.context } : {}),
  };
  if (resolvedConfig.apiKey && resolvedConfig.baseUrl && resolvedConfig.model) {
    return {
      llmConfig: {
        apiKey: resolvedConfig.apiKey,
        baseUrl: resolvedConfig.baseUrl,
        model: resolvedConfig.model,
        ...thinkingConfig,
      },
      baseLlmConfig,
      registry,
    };
  }
  const wizardConfig = await runSetupWizard(resolvedConfig, channels);
  const mergedLlmConfig = { ...wizardConfig, ...thinkingConfig };
  const providerName = registry?.getDefaultProvider();
  const provider = providerName ? registry?.getProvider(providerName) : undefined;
  if (registry && providerName && provider) {
    // 多 Provider 配置下把补全结果写回默认 provider，避免旧格式字段与新格式并存
    if (wizardConfig.baseUrl) {
      provider.baseUrl = wizardConfig.baseUrl;
    }
    if (wizardConfig.apiKey) {
      provider.apiKey = wizardConfig.apiKey;
    }
    const wizardModel = wizardConfig.model.trim();
    if (wizardModel && !provider.models.includes(wizardModel)) {
      provider.models.push(wizardModel);
    }
    if (wizardModel) {
      registry.switchTo(providerName, wizardModel);
    }
    saveProviderRegistry(registry, channels, globalPath, projectPath);
    return { llmConfig: mergedLlmConfig, baseLlmConfig, registry };
  }
  saveConfigFile(mergedLlmConfig, channels, globalPath);
  return { llmConfig: mergedLlmConfig, baseLlmConfig, registry };
}

/**
 * 加载 LLM 配置：项目配置优先于全局配置（CLI 选项在命令层更优先）
 * @param {SessionChannels} channels - 会话通道集合（引导问询与提示的出口）
 * @param {string} [globalPath] - 全局配置文件路径（缺省 ~/.tx-cli/config.json，测试可注入）
 * @param {string} [projectPath] - 项目配置文件路径（缺省 <cwd>/.tx-cli/config.json，测试可注入）
 * @returns {Promise<LlmConfig>} 完整可用的 LLM 配置
 * @throws {CliError} 思考档位或风格配置非法时抛出
 */
export async function loadLlmConfig(
  channels: SessionChannels,
  globalPath: string = resolveGlobalConfigPath(),
  projectPath: string = resolveProjectConfigPath(process.cwd()),
): Promise<LlmConfig> {
  const { llmConfig } = await loadLlmRuntimeConfig(
    channels,
    globalPath,
    projectPath,
  );
  return llmConfig;
}

/**
 * 装载多 provider 注册表：旧格式配置自动迁移；无任何可用配置时返回 undefined
 * @param {SessionChannels} channels - 会话通道集合（告警出口）
 * @param {string} [globalPath] - 全局配置文件路径（缺省 ~/.tx-cli/config.json，测试可注入）
 * @param {string} [projectPath] - 项目配置文件路径（缺省 <cwd>/.tx-cli/config.json，测试可注入）
 * @returns {ProviderRegistry | undefined} provider 注册表
 */
export function loadLlmProviderRegistry(
  channels: SessionChannels,
  globalPath: string = resolveGlobalConfigPath(),
  projectPath: string = resolveProjectConfigPath(process.cwd()),
): ProviderRegistry | undefined {
  const { partialLlmConfig, globalLlm } = resolveConfigFromSources(
    globalPath,
    projectPath,
    channels,
  );
  const multiProviderConfig = migrateWithGlobalLegacyProviders(
    partialLlmConfig,
    globalLlm,
    channels,
  );
  return multiProviderConfig
    ? new ProviderRegistry(multiProviderConfig)
    : undefined;
}

/**
 * 把注册表当前内容保存到配置文件：写入 providers 与默认项，
 * 并移除旧格式单 provider 字段，完成格式统一
 *
 * 分层保存规则：
 * - 项目层已定义的同名 Provider 由项目层承载修改，不复制到全局层，避免项目密钥泄露到用户级配置；
 *   项目层中被删除的 Provider 一并移除，否则下次启动会从项目层复活
 * - 项目层声明了 defaultProvider / defaultModel 时同步覆盖默认项，
 *   项目配置优先级高于全局，只改全局会让本次切换在下次启动时被项目配置覆盖
 * @param {ProviderRegistry} registry - provider 注册表
 * @param {SessionChannels} channels - 会话通道集合
 * @param {string} [configPath] - 全局配置文件路径（缺省 ~/.tx-cli/config.json，测试可注入）
 * @param {string} [projectPath] - 项目配置文件路径（缺省 <cwd>/.tx-cli/config.json，测试可注入）
 * @returns {void}
 */
export function saveProviderRegistry(
  registry: ProviderRegistry,
  channels: SessionChannels,
  configPath: string = resolveGlobalConfigPath(),
  projectPath: string = resolveProjectConfigPath(process.cwd()),
): void {
  const existingLlm = asRecord(readGlobalConfig(configPath).configData.llm);
  const existingLlmConfig = existingLlm as LlmSection;
  const existingGlobalProviders = asRecord(existingLlm.providers);
  const existingGlobalLegacyProviders = hasUsableProviderRecords(existingLlmConfig)
    ? {}
    : migrateLegacyProviderConfig(existingLlmConfig)?.providers ?? {};
  const snapshot = registry.getConfig();
  const desiredProviders = snapshot.providers;
  const hasProject = Boolean(projectPath && projectPath !== configPath);
  const projectLlm = hasProject
    ? asRecord(readGlobalConfig(projectPath).configData.llm)
    : {};
  const projectLlmConfig = projectLlm as LlmSection;
  const projectProviders = hasProject ? asRecord(projectLlm.providers) : {};
  const projectLegacyProviders =
    hasProject && !hasUsableProviderRecords(projectLlmConfig)
      ? migrateLegacyProviderConfig(projectLlmConfig)?.providers ?? {}
      : {};
  const projectOwnedProviderNames = new Set([
    ...Object.keys(projectProviders),
    ...Object.keys(projectLegacyProviders),
  ]);
  const projectUsesLegacyFormat = Object.keys(projectLegacyProviders).length > 0;
  const projectDeclaresDefaults =
    projectLlm.defaultProvider !== undefined ||
    projectLlm.defaultModel !== undefined ||
    projectUsesLegacyFormat;
  // 删除 Provider 后默认 provider 可能失效：落盘前校正，避免下次启动得到悬空的默认组合；
  // provider 未变化时保留调用方显式切换的模型，由装载阶段统一校验模型归属
  const providerNames = Object.keys(desiredProviders);
  const defaultProvider =
    desiredProviders[snapshot.defaultProvider] !== undefined
      ? snapshot.defaultProvider
      : providerNames[0] ?? "";
  const defaultModel =
    defaultProvider !== snapshot.defaultProvider
      ? desiredProviders[defaultProvider]?.models[0] ?? ""
      : snapshot.defaultModel;

  // 全局层：项目层覆盖的同名 Provider 保留原值（修改交给项目层），其余按注册表写入；
  // 已从注册表删除的 Provider 不再写入全局层
  const nextGlobalProviders: Record<string, unknown> = {};
  for (const [name, provider] of Object.entries(desiredProviders)) {
    if (projectOwnedProviderNames.has(name)) {
      const existingGlobalProvider =
        existingGlobalProviders[name] ?? existingGlobalLegacyProviders[name];
      if (existingGlobalProvider !== undefined) {
        nextGlobalProviders[name] = existingGlobalProvider;
      }
      continue;
    }
    nextGlobalProviders[name] = provider;
  }
  const nextLlm: Record<string, unknown> = {
    ...existingLlm,
    providers: nextGlobalProviders,
    defaultProvider,
    defaultModel,
  };
  // 旧格式字段已被 providers 取代，写回时移除避免与新格式并存产生歧义
  delete nextLlm.apiKey;
  delete nextLlm.baseUrl;
  delete nextLlm.model;
  updateConfigSection("llm", nextLlm, configPath);
  const savedPaths = [configPath];

  if (hasProject) {
    // 项目层：只更新已存在的同名 Provider，并移除已被删除的 Provider
    const nextProjectProviders: Record<string, unknown> = {};
    let projectProvidersChanged = projectUsesLegacyFormat;
    for (const [name, provider] of Object.entries(desiredProviders)) {
      if (!projectOwnedProviderNames.has(name)) {
        continue;
      }
      nextProjectProviders[name] = provider;
      if (!isDeepStrictEqual(projectProviders[name], provider)) {
        projectProvidersChanged = true;
      }
    }
    for (const name of projectOwnedProviderNames) {
      if (desiredProviders[name] === undefined) {
        projectProvidersChanged = true;
      }
    }
    if (projectProvidersChanged || projectDeclaresDefaults) {
      const nextProjectLlm: Record<string, unknown> = { ...projectLlm };
      if (projectProvidersChanged) {
        nextProjectLlm.providers = nextProjectProviders;
      }
      if (projectDeclaresDefaults) {
        nextProjectLlm.defaultProvider = defaultProvider;
        nextProjectLlm.defaultModel = defaultModel;
      }
      if (projectUsesLegacyFormat) {
        // 项目旧格式已迁入 providers，删除旧字段避免下次加载产生二义性
        delete nextProjectLlm.apiKey;
        delete nextProjectLlm.baseUrl;
        delete nextProjectLlm.model;
      }
      updateConfigSection("llm", nextProjectLlm, projectPath);
      savedPaths.push(projectPath);
    }
  }
  channels.output.success(`模型配置已保存到 ${savedPaths.join("、")}`);
}
