# 开发笔记：问题与设计决策

> 记录 tx-cli 开发过程中遇到的关键问题与设计取舍，作为 [ARCHITECTURE.md](./ARCHITECTURE.md) 的补充——那里写「是什么」，这里写「为什么这么做、踩过什么坑」。

## 1. 自有的深度思考档位如何兼容不同供应商

**问题**：各家服务的「思考」协议互不兼容——OpenAI 官方用 `reasoning.effort`（档位即强度），火山方舟 / 智谱用 `thinking: { type }` 开关式，阿里 DashScope 用 `enable_thinking: boolean` 开关式，DeepSeek 则没有思考字段（靠换 reasoner 类模型）。

**决策**：编排层只面向统一的四档抽象 `off / low / medium / high`，协议差异全部收敛在 `core/llm/thinking.ts` 适配层翻译：

- 按 `baseUrl` 自动推断协议风格（`volces.com` / `doubao` / `bigmodel.cn` → `thinking`，`dashscope.aliyuncs.com` → `enable_thinking`，其余 → `reasoning_effort`）。注意推断依据是**服务地址**而非模型名称；推断不准时可用 `llm.thinkingStyle` 显式覆盖
- `llm.thinkingEffortMap` 高级映射兜底：适配只支持部分档位的服务（如把 low/medium/high 都映射成服务端唯一的 high）
- `off` 最大化兼容：在 reasoning_effort / none 风格下不下发任何思考字段，避免向不支持思考扩展的服务发送多余字段导致请求失败

**取舍**：开关式风格的服务上 low/medium/high 无差别（均按「开启」折算），此时黄字警告告知用户，避免误以为 high 真实生效。

## 2. 大模型 API 协议的选择

**问题**：接哪家协议，决定了对供应商的锁定程度与能力的上限。

**决策**：不考虑接入 Claude（Anthropic 协议），统一走 **OpenAI 兼容协议**；在 OpenAI 的 Chat Completions 与 Responses 之间选择了 **Responses API 无状态模式**（`store: false`）：

- 思考内容与正文在流式事件上天然分流（`reasoning_text.delta` / `reasoning_summary_text.delta` 与 `output_text.delta`），渲染层不需要从文本流里猜思考与正文的边界
- 无状态：服务端不留存会话，多轮历史由本地维护、每轮全量发送，不依赖任何服务端会话能力——因此任何支持该接口的 OpenAI 兼容服务（DeepSeek、Kimi、GLM、vLLM 等）都能直接接入

**代价**：要求所配置的服务支持 Responses API（而非仅有 Chat Completions），文档中已注明该前提。

## 3. 权限安全的设计

**问题**：让模型执行 bash 和写文件，必须把「模型失控删库 / 泄密」的风险压到最低。

**决策**：**三档沙箱 × 三种审批策略**正交组合：

- 沙箱档位：`read-only`（默认，全禁写全禁网）/ `workspace-write`（仅可写工作空间，bash 网络走域名白名单）/ `danger-full-access`（无隔离）
- 审批策略：`always-ask`（每次询问）/ `on-failure`（默认，沙箱拦截失败时询问升级重跑）/ `never`（从不询问——来自配置文件时仅在信任目录内生效，否则交互确认信任或降级；命令行显式指定不受限）
- 不同档位映射不同的文件系统边界（禁写、禁读 `~/.ssh` 等凭据目录）与网络限制（allow-only 白名单）

**两个容易被忽略的点**：

- **防自证信任**：项目 `.tx-cli/config.json` 随仓库分发，不能直接作为权限放大的凭据——sandbox 的档位、审批与多数放宽项仅可收紧，违规字段被忽略并告警；当前 `provider` 仍是例外，LLM / MCP 配置也不在该信任模型覆盖范围内
- **fs 工具的应用层边界**：fs 工具是进程内代码、不经 OS 沙箱进程，所以权限门卫在规则放行后还要按档位逐路径校验兜底（OS 沙箱只管得住子进程）

## 4. 内置工具的设置

**问题**：模型只有「手脚」齐全才能完成任务，但工具集又不能无限膨胀。

**决策**：提供固定的内置工具集（随版本发布，不支持运行时动态注册，保持轻量可控）：

| 类别 | 工具 | 说明 |
|---|---|---|
| 读查 | `read_file` / `list_dir` / `glob` / `grep` | 本地文件读取与检索 |
| 写 | `write_file` / `edit_file` | 整体写入 / 精确字符串替换（片段不唯一即失败，防误改）；受沙箱可写边界管控 |
| 联网 | `web_search` / `web_fetch` | 搜索实时信息 / 抓取 URL 网页转 Markdown |
| 执行 | `bash` | 仅 agent 装配，受沙箱与审批管控 |
| 规划 | `write_todos` | 任务清单，仅 agent 装配 |

**配套机制**：统一 `Tool` 接口 + 权限门卫包装；执行器统一处理参数解析（失败回传模型重试）、超时（审批问询期间暂停计时，用户思考时间不计入）、输出截断（8192 字符，防撑爆上下文）、错误转 `ok:false` 回传模型自纠（工具错误不中断会话）。

## 5. Skill 的加载和使用

**问题**：技能手册全文常驻系统提示词会浪费 token；完全不注入模型又不知道技能存在。

**决策**：**渐进式披露**两级加载：

1. 启动时扫描 `~/.tx-cli/skills`（用户级）与 `./.tx-cli/skills`（项目级，同名时项目级优先）中的 `SKILL.md`，仅把**名称和描述**装配进系统上下文
2. 发现技能时才装配 `load_skill` 工具（空技能不多下发工具定义），模型命中具体技能后调用它加载技能正文与路径，再按手册指引执行

## 6. MCP 的管理和加载

**问题**：内置工具不可能覆盖所有场景，需要标准化的外部工具扩展机制。

**决策**：配置文件 `mcpServers` 段（全局 + 项目两层按服务器名合并，同名以项目为准），支持 stdio（本地子进程）与 http（Streamable HTTP）两类；会话启动时连接所有服务器，**拉取各服务器的工具定义**（`listTools`，工具名带 `mcp__<服务器名>__<工具名>` 前缀与内置工具隔离）装配进工具清单，模型按需调用。工具数超过内联阈值（8 个）时折叠为 `discover_mcp_tools` 按需检索激活，避免每轮请求背负全部 schema。

**两处容易误解的点**：

- MCP 加载的是**工具定义**而非提示词——进入系统上下文的只有各工具的 description
- MCP **不是无条件可信**：它不经 OS 沙箱，判定独立于沙箱档位——声明 `readOnlyHint` 的只读工具默认放行，可写工具默认需要审批（支持「始终允许该服务器」的服务器级授权，落盘到项目配置 `mcp.rules.allow`）；单个服务器连接失败只黄字告警，不影响其他服务器

## 7. chat 和 agent 的界限

**问题**：合成一个命令太重（简单问答也要背沙箱 / MCP 的复杂度），拆成两个命令又需要划清边界。

**决策**：两个命令**共用同一套会话机制**（差异收敛为一份模式配置 `ConversationModeConfig`，即「模式即配置」），边界按用途划分：

| 维度 | chat | agent |
|---|---|---|
| 用途 | 回答问题（轻量只读） | 执行与完成任务 |
| 写侧工具 | 代码强制剔除（只读语义写死，不依赖沙箱档位） | 装配 |
| bash | 不装配 | 装配（沙箱 + 审批管控） |
| MCP | 硬编码关闭 | 缺省开启（`--no-mcp` 按次关闭） |
| 工具调用轮数上限 | 8 轮（问答不该打转） | 40 轮（任务允许多步） |
| 思考档位兜底 | `low` | `medium` |

轮数上限不是硬截断：达到上限后收走工具定义再跑最后一轮（软收敛），模型基于已有信息直接作答并黄字提示。

## 8. 命令的提示和补全

**问题**：REPL 的输入体验（补全、编辑、历史）决定工具的「手感」，但引入重量级 TUI 框架会显著增加体积与依赖。

**决策**：分两层实现：

- **REPL 输入行**：基于 Node 原生 `readline` API 自实现——keypress 事件驱动的编辑与光标移动（代理对感知，一次退格跨过整个 emoji）、bracketed paste 粘贴支持、补全面板（最多 10 条建议：内联命令与技能名）
- **交互问答**（审批、确认、选择、信任询问）：统一封装 `prompts` 库（`packages/cli/src/channels/prompts-prompt.ts`）。封装的核心价值是统一**取消语义**——原生 prompts 被取消时只返回缺字段的对象，调用方极易误把空值当默认值继续执行；封装后在 `onCancel` 同步回调中抛 `CancelError` 并标记回合取消，保证「取消一轮即中止整轮」的时序可靠性

## 9. 上下文自动压缩的取舍

**问题**：Responses 无状态模式下历史每轮全量重传，`input` token 随会话线性增长，长任务终将撞上模型上下文窗口；而压缩一旦切错位置（例如把 `function_call` 与 `function_call_output` 拆到两侧），后续请求会直接被服务端拒绝。

**决策**：把压缩做成公共机制，用「安全点 + user 消息切分 + 失败降级」三条约束换取无痛的长会话：

- **只在安全点触发**：REPL 在每轮用户输入之前、agentic loop 在每轮请求之前（`beforeIteration`，`iteration > 0`）判定并压缩。此时上一轮工具结果已完整回传，历史处于自洽状态，不会切断进行中的工具调用链。
- **切分点固定为 user 消息**：按「倒数第 `keepRecentTurns` 轮用户输入」为界，保留最近对话原文、压缩更早部分。user 消息边界天然满足 `function_call` / `function_call_output` 的配对关系，无需额外修补。
- **摘要消息用 user 角色**：压缩结果以 `【历史摘要】` 开头的 user 消息置回首位。若用 assistant 角色，压缩后历史首项变成 assistant，部分 OpenAI 兼容服务会因此报错或降低效果。
- **阈值优先用真实 token**：上一轮请求返回的 `input_tokens` 是最准确的量，缺失时才退回字符估算（`字符数 / 2`），避免只用估算导致触发过早或过晚。
- **失败不中断**：摘要请求失败、返回空内容都只打印提示并沿用完整历史——压缩是省钱与续命手段，不该成为新的故障点。
- **不显式暴露给模型**：摘要以普通 user 消息注入，不额外新增协议字段，保持任何 OpenAI 兼容服务都能工作。

**代价**：摘要是一次额外 LLM 请求（用量计入统计），且早期细节会被压缩掉。因此阈值不应设得过低（默认 `compactAt = 0.7`），并保留最近 4 轮原文。

## 10. 子 Agent 的边界与约束

**问题**：主 Agent 执行多步任务时，检索与试错的中间输出会持续挤占主上下文——既推高每轮全量重传的 token 成本，也稀释真正有用的信息。但要「隔离」就必须回答：子 Agent 能不能写文件、能不能并行、结果怎么回传、失败怎么办。

**决策**：把子 Agent 做成一个普通工具 `delegate_task`（而不是新的会话入口），通过以下边界保证实现简单与行为可预期：

- **只做上下文隔离，不做权限隔离**：子 Agent 直接复用主会话的工具实例（含权限门卫包装），沙箱档位与审批链完全一致。隔离的是**上下文**（独立 history、独立人设、结束即丢），不是能力——否则模型会绕过主会话的安全管控。
- **工具裁剪而非全量继承**：剔除 `write_todos`（其闭包持有主会话共享清单，派生任务会污染 `/todos`）与 `delegate_task` / `task_status` / `task_stop`（防递归派生和跨任务管理）。MCP 折叠状态照旧继承，但有两个硬约束：三个子 Agent 工具必须**原地追加**进会话工具列表（`discover_mcp_tools` 的激活依赖与请求层共享同一数组引用，复制列表会让 agent 模式的 MCP 激活静默失效）；子 Agent 需重绑独立的 discovery 实例（原实例的激活写入主会话列表，子 Agent 自己看不到）。
- **同步为默认、后台并行仅限 REPL**：一次 `delegate_task` 默认同步等待，结论作为 `ok:true` 的工具输出回传；失败转 `ok:false` 让主模型自纠，用户取消则透传 `CancelError` 中止主回合。多轮 REPL 可传 `background=true` 立即返回并继续对话，最多同时运行 3 个子任务；完成事件注入主会话并自动续轮（连续最多 3 轮），单次模式因没有后续会话生命周期而禁用后台派生。
- **同步取消共享回合状态，后台任务独立调度**：同步嵌套 loop 不新建回合取消上下文（`runWithTurnCancellation` 检测到已有上下文时复用外层），主回合与子 Agent 任一方向取消都短路整轮；后台任务则脱离主回合取消上下文，避免用户开始新回合后误停旧任务，由 `task_stop` 与超时定时器协作式停止。
- **静默运行**：子 Agent 的正文与思考不渲染，只在开始/结束/软收敛各打一行弱化提示——否则「隔离输出」的目标就落空了。
- **压缩按工具轮次切分**：子 Agent 历史只有一条用户消息（任务），按用户消息切分的主会话策略永不触发；`tool-rounds` 策略保留子任务消息与最近 N 轮工具交互，切分点落在调用块边界（绝不拆散 `function_call` / `function_call_output` 配对）。检索型子任务正是历史最易膨胀的场景，压缩收益比主会话更大。
- **用量不丢、也不干扰压缩**：子 Agent 的 usage 通过会话层每轮注入的 `setUsageReporter` 计入「本轮 / 累计」，但刻意不更新主会话的 `lastInputTokens`：压缩阈值只应按主会话请求的口径判断，子 Agent 的上下文规模是另一个独立维度。
- **装配在会话入口而非技能装配层**：子 Agent 工具带依赖 `llmConfig` 与当前思考档位，无法在 `assembleSessionContext`（只有沙箱信息）阶段创建，因此由 `one-shot.ts` / `repl.ts` 装配；REPL 用闭包读取当前档位，`/think` 切换后子 Agent 的思考档位同步变化。

**代价**：`task` 必须自包含（子 Agent 看不到主会话历史），主模型的描述负担变重；且子 Agent 继承写权限，误操作风险与主会话相同（仍受审批与沙箱约束）。

## 11. 多 Provider 配置与模型切换

**问题**：原先 `llm` 段只有一份 `baseUrl` / `apiKey` / `model`，用户想在同一台机器上切换 OpenAI、DeepSeek、豆包等服务，只能反复改配置文件；而桌面端与云端后续都需要同一套「列出模型 / 切换模型」能力。

**决策**：把接入信息从「单个端点」升级为「Provider 集合 + 默认项」，逻辑留在 core，终端只做入口：

- **配置形态**：`llm.providers` 以名称为 key 保存 `baseUrl` / `apiKey` / `models`，`llm.defaultProvider` / `llm.defaultModel` 决定默认组合；provider 级还可覆盖 `thinkingStyle` / `thinkingEffortMap` / `pricing`。顶层 `thinkingLevel` / `context` 继续作为全局配置。
- **向后兼容**：`migrateLlmConfig` 检测旧格式（存在 `baseUrl` + `apiKey` 但没有 `providers`）并按地址推断 provider 名（openai / anthropic / deepseek / doubao / zhipu / qwen / custom），迁移结果与旧行为等价；`tx-cli config` 或 `/model` 保存时再统一写成新格式并移除旧字段。
- **职责分层**：`provider-config.ts` 只做归一化与迁移，`provider-registry.ts` 的 `ProviderRegistry` 负责查询、`switchTo`、`listAll` 与请求解析；`loadLlmConfig` 仍返回扁平 `LlmConfig`，因此会话、压缩、用量等既有链路无需感知 Provider。桌面端与云端直接复用 `loadLlmProviderRegistry` / `resolveLlmConfig`，不经过 CLI。
- **会话内切换**：`ConversationSession.switchModel` 原地更新配置对象而非重建会话——子 Agent 的 runner、压缩配置与历史都持有同一对象引用，原地更新才能让主会话与子 Agent 下一轮同时生效；`thinkingStyle` 改为按当前配置动态解析，provider 变化时协议风格自动跟随。
- **持久化边界**：向导与 `/model` 默认写入全局 `~/.tx-cli/config.json`；项目配置按 provider 名整体覆盖同名项，保持「项目 > 全局」的既有优先级。

**代价**：Provider 级字段优先于顶层字段后，同一份 `thinkingStyle` / `pricing` 在多个 provider 间不再共享，需要逐项覆盖；配置保存会移除旧格式字段，旧版客户端读取新文件时不再兼容（单向迁移）。
