import { Option } from "commander";
import type { Command } from "commander";
import {
  loadLlmRuntimeConfig,
  parseThinkingLevel,
  THINKING_LEVELS,
} from "@tanyueran/agent-core";
import { runOneShotAgent } from "@tanyueran/agent-core";
import { runReplAgent } from "../../conversation/agent";
import {
  APPROVAL_POLICIES,
  SANDBOX_LEVELS,
  SANDBOX_MISSING_ACTIONS,
  type SandboxCliOptions,
} from "@tanyueran/agent-core";
import type {
  ApprovalPolicy,
  SandboxLevel,
  SandboxMissingAction,
} from "@tanyueran/agent-core";
import { createCliChannels } from "../../channels";

/** agent 命令执行体的选项入参（沙箱枚举字段用联合类型，合法性由 commander choices() 保证） */
interface AgentOptions {
  /** 思考档位（--think），经 parseThinkingLevel 校验归一化 */
  think?: string;
  /** MCP 开关：--no-mcp 显式传入 false，缺省视为开启 */
  mcp?: boolean;
  /** 沙箱档位（--sandbox），未指定时回退配置默认（项目 > 全局） */
  sandbox?: SandboxLevel;
  /** 审批策略（--approval），未指定时回退配置默认（项目 > 全局） */
  approval?: ApprovalPolicy;
  /** bash 工具开关：--no-bash 显式传入 false，缺省视为开启 */
  bash?: boolean;
  /** 沙箱不可用时的处置（--sandbox-missing），缺省 deny（失败关闭） */
  sandboxMissing?: SandboxMissingAction;
}

/**
 * 组装沙箱 CLI 选项：仅做可选字段到 SandboxCliOptions 的映射（导出以便单测直测）
 * 枚举合法性已由 commander 的 choices() 在 action 执行前拦截
 * @param {AgentOptions} agentOptions - 命令行选项
 * @returns {SandboxCliOptions} 沙箱选项（未指定任何沙箱相关项时为空对象，走配置文件默认）
 */
export function buildSandboxOptions(
  agentOptions: AgentOptions,
): SandboxCliOptions {
  const sandboxOptions: SandboxCliOptions = {};
  if (agentOptions.sandbox !== undefined) {
    sandboxOptions.level = agentOptions.sandbox;
  }
  if (agentOptions.approval !== undefined) {
    sandboxOptions.approval = agentOptions.approval;
  }
  // commander 的 --no-bash 取反约定：显式传入时 agentOptions.bash 为 false，缺省为 true
  if (agentOptions.bash === false) {
    sandboxOptions.bashEnabled = false;
  }
  if (agentOptions.sandboxMissing !== undefined) {
    sandboxOptions.missingAction = agentOptions.sandboxMissing;
  }
  return sandboxOptions;
}

/**
 * agent 命令执行体：校验选项、装载配置，按是否传入任务分流单次/多轮
 *
 * CLI 选项必须先于 loadLlmConfig 处理：配置缺失时后者会进入交互向导并写盘，
 * 思考档位等非法值需在写盘前报错退出（沙箱枚举已由 commander choices() 提前拦截）。
 * 空白任务（如 tx-cli agent ""）按未传参处理，进入多轮任务模式而非向模型发送空任务。
 * 只读问答请用 chat 命令，Agent 模式为全量工具带（bash 受沙箱与审批管控）。
 *
 * @param {string[]} taskSegments - 命令位置参数（可变参数）
 * @param {AgentOptions} agentOptions - 命令行选项
 * @returns {Promise<void>}
 */
export async function runAgentAction(
  taskSegments: string[],
  agentOptions: AgentOptions,
): Promise<void> {
  const thinkingLevel = parseThinkingLevel(agentOptions.think);
  const cliSandboxOptions = buildSandboxOptions(agentOptions);
  // 会话通道：终端输入、输出与交互提示的实现（core 只依赖接口）
  const channels = createCliChannels();
  // 一次读取同时得到会话配置、多 provider 注册表与切换基线，避免重复读盘与重复告警
  const runtime = await loadLlmRuntimeConfig(channels);
  const llmConfig = runtime.llmConfig;
  // commander 的 --no-mcp 取反约定：显式传入时 agentOptions.mcp 为 false，缺省为 true
  const mcpEnabled = agentOptions.mcp !== false;
  const taskText = taskSegments.join(" ").trim();
  if (taskText) {
    await runOneShotAgent({
      llmConfig,
      task: taskText,
      thinkingLevel,
      mcpEnabled,
      cliSandboxOptions,
      channels,
    });
    return;
  }
  // 多轮任务模式才提供 /model：单次执行不装载注册表
  await runReplAgent({
    llmConfig,
    thinkingLevel,
    mcpEnabled,
    cliSandboxOptions,
    channels,
    providerRegistry: runtime.registry,
    baseLlmConfig: runtime.baseLlmConfig,
  });
}

/**
 * 注册 agent 命令：让 AI Agent 执行任务（Agent 模式，对标 Codex CLI / Claude Code 默认模式）
 * 各选项的取值与优先级链路以 .option() 帮助文案为单一事实源，此处不再复述
 * @param {Command} program - commander 实例
 * @returns {void}
 */
export function registerAgentCommand(program: Command): void {
  program
    .command("agent [task...]")
    .description(
      "让 AI Agent 执行任务（默认 read-only 档，可用 --sandbox/--approval 调整隔离与审批）：传入任务为单次执行，不带参数进入多轮任务模式；任务文本以 - 开头时需用 -- 分隔，如 tx-cli agent -- --更新文档",
    )
    .option(
      "--think <level>",
      `思考档位：${THINKING_LEVELS.join(" | ")}（大小写不敏感），优先级：命令行 > 项目配置 > 全局配置（最终默认 medium）`,
    )
    .option(
      "--no-mcp",
      "禁用 MCP 服务器（默认读取 ~/.tx-cli/config.json 与 <cwd>/.tx-cli/config.json 的 mcpServers 段）",
    )
    .addOption(
      new Option(
        "--sandbox <level>",
        `工具执行与文件读写的沙箱档位：${SANDBOX_LEVELS.join(" | ")}，优先级：命令行 > 项目配置 > 全局配置（最终默认 read-only）；显式传入时同时启用沙箱（覆盖配置 sandbox.enabled=false）`,
      ).choices([...SANDBOX_LEVELS]),
    )
    .addOption(
      new Option(
        "--approval <policy>",
        `审批策略：${APPROVAL_POLICIES.join(" | ")}，优先级：命令行 > 项目配置 > 全局配置（最终默认 on-failure）`,
      ).choices([...APPROVAL_POLICIES]),
    )
    .option(
      "--no-bash",
      "禁用 bash 工具（默认读取 ~/.tx-cli/config.json 与 <cwd>/.tx-cli/config.json 的 sandbox.bash.enabled，项目配置优先；注意 sandbox.enabled=false 时 bash 恒不装配）",
    )
    .addOption(
      new Option(
        "--sandbox-missing <action>",
        `沙箱在当前环境不可用时的处置：${SANDBOX_MISSING_ACTIONS.join(" | ")}；allow 将 bash 降级为无隔离执行（规则与审批仍生效，read-only 档的 bash 写入隔离同样失效）| deny 失败关闭（默认）`,
      ).choices([...SANDBOX_MISSING_ACTIONS]),
    )
    .action(async (taskSegments: string[], agentOptions: AgentOptions) => {
      await runAgentAction(taskSegments, agentOptions);
    });
}
