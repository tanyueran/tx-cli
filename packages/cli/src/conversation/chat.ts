/**
 * cli/conversation/chat：chat 命令的终端多轮对话入口
 * 模式配置与单次入口在 core（CHAT_MODE_CONFIG / runOneShotChat），
 * 本模块只承载终端 REPL 薄包装
 */
import { CHAT_MODE_CONFIG } from "@tanyueran/agent-core";
import type {
  LlmConfig,
  ProviderRegistry,
  SessionChannels,
  ThinkingLevel,
} from "@tanyueran/agent-core";
import { runReplConversation } from "./repl/repl";

/**
 * chat 命令的多轮对话模式（REPL 入口），会话循环复用终端 runReplConversation
 * 只读语义同单次问答；会话内可用 /think 切换思考档位
 * @param {LlmConfig} llmConfig - LLM 接入配置
 * @param {ThinkingLevel | undefined} thinkingLevel - 初始思考档位，未指定时回退配置默认
 * @param {SessionChannels} channels - 会话通道集合
 * @param {ProviderRegistry} [providerRegistry] - 多 provider 注册表（提供 /model 切换）
 * @param {LlmConfig} [baseLlmConfig] - 与 provider 无关的顶层配置（切换模型时的回退基线）
 * @returns {Promise<void>}
 */
export async function runReplChat(
  llmConfig: LlmConfig,
  thinkingLevel: ThinkingLevel | undefined,
  channels: SessionChannels,
  providerRegistry?: ProviderRegistry,
  baseLlmConfig?: LlmConfig,
): Promise<void> {
  await runReplConversation({
    llmConfig,
    modeConfig: CHAT_MODE_CONFIG,
    thinkingLevel,
    mcpEnabled: false,
    channels,
    providerRegistry,
    baseLlmConfig,
  });
}
