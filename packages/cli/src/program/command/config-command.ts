/**
 * config 命令：交互式管理多 Provider 配置
 * 配置向导在 core，命令层只负责装载现有配置、调用向导并保存结果
 */
import type { Command } from "commander";
import {
  ProviderRegistry,
  loadLlmProviderRegistry,
  runProviderWizard,
  saveProviderRegistry,
} from "@tanyueran/agent-core";
import { createCliChannels } from "../../channels";

/**
 * config 命令执行体：读取当前配置 → 进入 Provider 管理向导 → 保存到用户级配置
 * @returns {Promise<void>}
 */
export async function runConfigAction(): Promise<void> {
  const channels = createCliChannels();
  const registry = loadLlmProviderRegistry(channels);
  const next = await runProviderWizard(registry?.getConfig(), channels);
  if (!next) {
    return;
  }
  saveProviderRegistry(new ProviderRegistry(next), channels);
}

/**
 * 注册 config 命令：添加/编辑/删除 Provider，设置默认 Provider 与模型
 * @param {Command} program - commander 实例
 * @returns {void}
 */
export function registerConfigCommand(program: Command): void {
  program
    .command("config")
    .description(
      "管理大模型 Provider 与默认模型（支持多 Provider，保存到 ~/.tx-cli/config.json）",
    )
    .action(async () => {
      await runConfigAction();
    });
}
