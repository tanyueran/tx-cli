# chat 命令详解

与大模型轻量只读问答，接入支持 Responses API 的 OpenAI 兼容接口。

## 基本用法

- 传入问题：单次问答，流式输出回答后退出
- 不传参数（或纯空白，如 `tx-cli chat ""`）：进入多轮对话模式，持续输入问题对话，输入 `exit`/`quit` 或按 `Ctrl+C` 退出
- 工具调用默认开启、不可关闭：仅支持随版本内置发布的固定工具集，不支持运行时动态注册——`read_file`、`list_dir`、`glob`、`grep` 用于读取与检索本地文件（读侧仍受沙箱禁读边界管控），`web_search` 用于联网搜索实时信息，`web_fetch` 用于抓取指定 URL 网页并转换为 Markdown（仅公网 http/https、禁止内网地址，长页面可用 `offset` 续读）；只读语义由代码强制：固定不装配 bash、MCP 与写侧工具（`write_file` / `edit_file`），创建或修改文件请用 `agent` 命令；每次调用会打印 `→ 调用 ...` 提示
- 支持技能（skills）：扫描 `~/.tx-cli/skills`（用户级）与 `./.tx-cli/skills`（项目级，同名时项目级优先）中的 `SKILL.md` 技能手册，发现技能时自动装配 `load_skill` 工具，模型按需加载手册后按其指引执行；多轮对话中可用 `/skills` 查看技能清单
- 不支持 MCP：为保持轻量，`chat` 不装配 MCP 服务器，需要接入外部工具请用 `agent` 命令（详见 [agent 命令详解](./AGENT.md)）
- 单次问答与多轮对话均走 Responses API 无状态模式（要求所配置的服务支持该接口）：服务端不留存会话，多轮历史由本地维护并每轮全量发送
- 单次问答的工具调用轮数上限为 8 轮，达到上限后模型将基于已有信息直接作答（黄字提示）
- 会话管理：多轮对话可用 `/clear` 清空历史与累计用量重新开始，`/export` 将当前会话导出为 Markdown 存档（与 `agent` 共用，详见 [项目架构](./ARCHITECTURE.md)）
- 问题文本以 `-` 开头时，在命令选项与问题之间加 `--`，例如 `tx-cli chat -- --什么是指令`，避免被解析为命令行选项

```bash
# 单次问答（工具调用默认开启，可直接让模型读取本地文件）
tx-cli chat 当前目录 package.json 的 name 是什么

# 普通问答
tx-cli chat 怎么用 fs.rm 递归删除目录

# 指定思考档位（优先级：--think > 配置文件 llm.thinkingLevel > low）
tx-cli chat --think high "证明这道题"

# 进入多轮对话（深度思考兜底 low，会话内 /think 随时切换）
tx-cli chat
tx-cli chat --think low
```

## 选项

| 选项 | 说明 |
|---|---|
| `--think <level>` | 思考档位：`off` \| `low` \| `medium` \| `high`，优先级：命令行 > 项目配置 > 全局配置（chat 最终默认 `low`，仅对本次对话生效） |

## 深度思考档位

统一档位 `off / low / medium / high`，按服务的协议风格自动翻译为对应请求字段。`chat` 与 `agent` 命令的档位优先级均为：`--think` > 配置文件 `llm.thinkingLevel`（项目配置优先于全局配置）> 内置默认（`chat` 为 `low`，`agent` 为 `medium`）。

| 协议风格 | 适配服务 | 档位翻译方式 |
|---|---|---|
| `reasoning_effort` | OpenAI 官方（o 系列/gpt-5）、OpenRouter、vLLM 等 | `reasoning: { effort: <档位> }`，档位即强度；`off` 不下发 `reasoning` |
| `thinking` | 火山方舟（豆包）、智谱 GLM | `thinking: { type }`，仅开/关，low/medium/high 均按 enabled 折算 |
| `enable_thinking` | 阿里 Qwen DashScope 兼容模式 | `enable_thinking: true/false`，仅开/关 |
| `none` | DeepSeek 等 | 不下发思考字段（靠换 reasoner 类模型切换） |

风格按 `baseUrl` 自动推断（`volces.com`/`doubao`/`bigmodel.cn` → `thinking`，`dashscope.aliyuncs.com` → `enable_thinking`，其余 → `reasoning_effort`），推断不准时可用配置覆盖。`off` 最为保守：`reasoning_effort`/`none` 风格下不下发任何思考字段，最大化兼容不支持思考扩展的服务。

模型返回深度思考内容时以暗色流式输出（以 `……` 标记开始），未返回思考内容则不产生任何额外输出。

多轮对话模式支持内联命令 `/think`：无参查看当前档位，带参切换（如 `/think high`，下一轮生效），非法档位提示后保留原档位。

多模型切换：多轮对话可用 `/model` 查看当前 Provider/Model 与全部可选组合，`/model <provider> <model>` 或 `/model <model>` 切换，切换结果持久化到全局配置的 `llm.defaultProvider` / `llm.defaultModel`。

## Token 用量与费用估算

`chat` 与 `agent` 共用同一套统计与展示逻辑（每轮 / 累计用量、费用估算），实现与计费口径见 [项目架构 · Token 用量统计与费用估算](./ARCHITECTURE.md#token-用量统计与费用估算)。

## 配置

首次使用需配置接入信息，任选一种方式：

1. 首次运行时的交互式引导，配置会保存到 `~/.tx-cli/config.json`（文件权限仅限当前用户读写）
2. 运行 `tx-cli config` 进入 Provider 管理向导，添加 / 编辑 / 删除多个 OpenAI 兼容服务并设置默认 Provider 与模型
3. 直接写入配置文件的 `llm` 段：全局 `~/.tx-cli/config.json` 或项目 `<cwd>/.tx-cli/config.json`（同名字段项目配置优先）

**配置分层合并规则**（适用于 `llm`、`mcp`、`mcpServers` 各段）：优先级为命令行选项 > 项目配置（`<cwd>/.tx-cli/config.json`）> 全局配置（`~/.tx-cli/config.json`）；标量字段高层覆盖低层，数组字段（如 `mcp.rules.allow`）两层合并去重（全局在前、项目在后），`mcpServers` 按服务器名合并（同名以项目为准，启动时告警提示）。`llm.providers` 按 provider 名合并，同名 provider 由项目配置整体覆盖。`sandbox` 段不适用此规则：采用能力感知合并，项目配置的档位、审批与多数放宽项仅可收紧，放宽类字段（如 `network.allowedDomains`、`trustDirectories`）来自项目配置时被忽略并告警，`provider` 等例外详见 [agent 命令详解](./AGENT.md) 的「项目沙箱配置（能力感知合并）」。

> 安全边界：旧格式 `llm` 各字段独立分层合并，项目 `baseUrl` 可能与全局 `apiKey` 组合使用；新格式 `providers` 中 `baseUrl` / `apiKey` 成对保存，项目同名 Provider 会整体覆盖全局配置。无论使用哪种格式，在克隆仓库中运行 `chat` / `agent` 前，都应先审查 `.tx-cli/config.json`，避免把全局凭据发往项目指定的服务地址。

**`llm` 段字段：**

| 字段 | 必填 | 说明 |
|---|---|---|
| `providers` | 否 | 多 Provider 配置（推荐）：key 为 provider 名，值含 `baseUrl`、`apiKey`、`models`，可选 `thinkingStyle` / `thinkingEffortMap` / `pricing`；配置后优先于旧格式单 Provider 字段 |
| `defaultProvider` | 否 | 默认 Provider 名称，缺省取 `providers` 的第一个 |
| `defaultModel` | 否 | 默认模型，缺省取默认 Provider 的 `models[0]` |
| `apiKey` | 旧格式 | 单 Provider 服务 API Key，缺失时首次运行进入交互式引导；配置 `providers` 后自动迁移并让位 |
| `baseUrl` | 旧格式 | 单 Provider 的 OpenAI 兼容接口地址（Responses API 无状态模式） |
| `model` | 旧格式 | 单 Provider 的模型名 |
| `thinkingLevel` | 否 | 全局默认思考档位：`off` \| `low` \| `medium` \| `high`；未配置时随命令兜底（`chat` 为 `low`，`agent` 为 `medium`） |
| `thinkingStyle` | 否 | 思考协议风格：`reasoning_effort` \| `thinking` \| `enable_thinking` \| `none`，缺省按 `baseUrl` 推断（见上方协议风格表） |
| `thinkingEffortMap` | 否 | 档位 → 服务端实际值映射（适配仅支持部分档位的服务） |
| `pricing` | 否 | 费用单价（每百万 token 的 `inputPerMillion` / `outputPerMillion`、可选 `currency`），未配置时只统计 token（说明见 [项目架构](./ARCHITECTURE.md#token-用量统计与费用估算)） |
| `context` | 否 | 上下文自动压缩：`maxContextTokens`（必填，模型上下文窗口，缺省不启用）、`compactAt`（触发比例，缺省 `0.7`；`>1` 视为绝对 token 阈值）、`keepRecentTurns`（保留最近轮数，缺省 `4`）、`summaryMaxChars`（摘要字数上限，缺省 `2000`）（说明见 [项目架构](./ARCHITECTURE.md#上下文自动压缩)） |

`llm` 段示例（多 Provider 格式，推荐由 `tx-cli config` 生成；写入 `~/.tx-cli/config.json`，项目配置可覆盖同名 Provider）：

```jsonc
{
  "llm": {
    "providers": {
      "openai": {
        "baseUrl": "https://api.openai.com/v1",
        "apiKey": "sk-xxx",
        "models": ["gpt-4o", "gpt-4o-mini"]
      },
      "deepseek": {
        "baseUrl": "https://api.deepseek.com/v1",
        "apiKey": "sk-xxx",
        "models": ["deepseek-chat", "deepseek-reasoner"],
        // provider 级思考风格优先于顶层 llm.thinkingStyle
        "thinkingStyle": "none"
      }
    },
    "defaultProvider": "deepseek",
    "defaultModel": "deepseek-chat",
    "thinkingLevel": "medium",
    "context": {
      "maxContextTokens": 128000,
      "compactAt": 0.7,
      "keepRecentTurns": 4,
      "summaryMaxChars": 2000
    }
  }
}
```

旧格式单 Provider（仍兼容，首次装载时自动迁移为 `providers`）：

```jsonc
{
  "llm": {
    "apiKey": "sk-xxx",
    "baseUrl": "https://api.deepseek.com/v1",
    "model": "deepseek-chat",
    // 全局默认思考档位，未配置时 chat 兜底 low、agent 兜底 medium
    "thinkingLevel": "medium",
    // 思考协议风格，缺省按 baseUrl 推断
    "thinkingStyle": "reasoning_effort",
    // 可选：档位 → 服务端实际值的高级映射（适配仅支持部分档位的服务）
    "thinkingEffortMap": { "low": "high", "medium": "high", "high": "high" },
    // 可选：上下文自动压缩（不配置 maxContextTokens 则不启用，chat / agent 共用）
    "context": {
      "maxContextTokens": 128000,
      "compactAt": 0.7,
      "keepRecentTurns": 4,
      "summaryMaxChars": 2000
    }
  }
}
```
