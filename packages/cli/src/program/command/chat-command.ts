import type { Command } from "commander";
import {
  loadLlmRuntimeConfig,
  parseThinkingLevel,
  THINKING_LEVELS,
} from "@tanyueran/agent-core";
import { runOneShotChat } from "@tanyueran/agent-core";
import { runReplChat } from "../../conversation/chat";
import { createCliChannels } from "../../channels";

/** chat 命令执行体的选项入参 */
interface ChatOptions {
  /** 思考档位（--think），由 parseThinkingLevel 校验归一化，未指定时回退配置默认（项目 > 全局） */
  think?: string;
}

/**
 * chat 命令执行体：校验思考档位、装载配置，按是否传入问题分流单次/多轮
 *
 * CLI 选项必须先于 loadLlmConfig 处理：配置缺失时后者会进入交互向导并写盘，
 * 档位非法值需在写盘前报错退出（校验口径与 agent 命令一致）。
 * 空白问题（如 tx-cli chat ""）按未传参处理，进入多轮对话而非向模型发送空消息。
 *
 * @param {string[]} questionSegments - 命令位置参数（可变参数）
 * @param {ChatOptions} chatOptions - 命令行选项
 * @returns {Promise<void>}
 */
export async function runChatAction(
  questionSegments: string[],
  chatOptions: ChatOptions,
): Promise<void> {
  const thinkingLevel = parseThinkingLevel(chatOptions.think);
  // 会话通道：终端输入、输出与交互提示的实现（core 只依赖接口）
  const channels = createCliChannels();
  // 一次读取同时得到会话配置、多 provider 注册表与切换基线，避免重复读盘与重复告警
  const runtime = await loadLlmRuntimeConfig(channels);
  const llmConfig = runtime.llmConfig;
  const questionText = questionSegments.join(" ").trim();
  if (questionText) {
    await runOneShotChat({
      llmConfig,
      question: questionText,
      thinkingLevel,
      channels,
    });
    return;
  }
  // 多轮对话才需要模型切换能力：单次问答不装载注册表
  await runReplChat(
    llmConfig,
    thinkingLevel,
    channels,
    runtime.registry,
    runtime.baseLlmConfig,
  );
}

/**
 * 注册 chat 命令：与大模型只读问答（Chat 模式）
 * 工具带仅含只读内置工具与技能，不装配 bash、MCP 与写侧工具（只读语义由模式配置强制，见 CHAT_MODE_CONFIG）；
 * 执行类选项（沙箱、审批、bash、MCP 开关）归 agent 命令
 * @param {Command} program - commander 实例
 * @returns {void}
 */
export function registerChatCommand(program: Command): void {
  program
    .command("chat [question...]")
    .description(
      "与大模型轻量只读问答：传入问题为单次问答，不带参数进入多轮对话模式（执行任务请用 agent 命令）；问题文本以 - 开头时需用 -- 分隔，如 tx-cli chat -- --什么是指令",
    )
    .option(
      "--think <level>",
      `思考档位：${THINKING_LEVELS.join(" | ")}（大小写不敏感），优先级：命令行 > 项目配置 > 全局配置（chat 最终默认 low，仅对本次对话生效）`,
    )
    .action(async (questionSegments: string[], chatOptions: ChatOptions) => {
      await runChatAction(questionSegments, chatOptions);
    });
}
