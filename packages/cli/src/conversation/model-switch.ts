/**
 * cli/conversation/model-switch：把 core 的 ProviderRegistry 桥接为 REPL 的 /model 能力
 * 切换动作先在注册表副本上完成并保存，成功后再更新运行中的注册表与当前会话，
 * 桌面端/云端可复用 core 的同类 API
 */
import {
  ProviderRegistry,
  resolveLlmConfig,
  saveProviderRegistry,
} from "@tanyueran/agent-core";
import type {
  ConversationSession,
  LlmConfig,
  SessionChannels,
} from "@tanyueran/agent-core";
import type { ModelSwitcher } from "./repl/slash-commands";

/** 创建模型切换能力的入参 */
interface CreateModelSwitcherOptions {
  /** provider 注册表（已按项目 + 全局配置归一化） */
  registry: ProviderRegistry;
  /**
   * 与 provider 无关的顶层配置：provider 级字段缺省时回退到这里。
   * 必须是 loadLlmRuntimeConfig 返回的 baseLlmConfig，不能传已合并默认 provider 字段的会话配置
   */
  baseLlmConfig: LlmConfig;
  /** 当前会话：切换后原地更新其 LLM 配置 */
  session: ConversationSession;
  /** 会话通道集合：保存结果的提示出口 */
  channels: SessionChannels;
}

/**
 * 创建 REPL 模型切换能力
 * @param {CreateModelSwitcherOptions} options - 入参对象（字段说明见接口定义）
 * @returns {ModelSwitcher} 供 /model 命令使用的切换器
 */
export function createModelSwitcher({
  registry,
  baseLlmConfig,
  session,
  channels,
}: CreateModelSwitcherOptions): ModelSwitcher {
  return {
    listAll: () => registry.listAll(),
    current() {
      const provider = registry.getDefaultProvider();
      if (!provider || !registry.getProvider(provider)) {
        return undefined;
      }
      return { provider, model: registry.getDefaultModel() };
    },
    switchTo(provider, model) {
      // 先在副本上校验并保存：写盘失败时原注册表与会话保持切换前状态
      const candidate = new ProviderRegistry(registry.getConfig());
      candidate.switchTo(provider, model);
      const next = resolveLlmConfig(baseLlmConfig, candidate, provider, model);
      saveProviderRegistry(candidate, channels);
      registry.switchTo(provider, model);
      session.switchModel(next, provider);
    },
  };
}
