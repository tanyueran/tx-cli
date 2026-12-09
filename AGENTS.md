# AGENTS.md

> 面向 AI 编码代理的项目速览与协作约定。设计细节以 `docs/` 与各包 README 为准，本文件只保留「改代码前必须知道」的信息。

## 项目概览

- `tx-cli`：Node.js 命令行工具，对外发布 `@tanyueran/cli`，提供创建项目 / 添加模块 / 与大模型对话（`chat` 只读问答、`agent` 任务执行）/ `copy` / `server` / `git-rename` / `commit-fix` / `config`。
- pnpm workspace 的 TypeScript monorepo，能力按「无头核心引擎 + 多端适配」组织。
- 运行时要求 `Node.js >= 22.12.0`，包管理器为 `pnpm@10.5.2`，全部源码为 ESM。
- LLM 走 OpenAI 兼容 **Responses API 无状态模式**（`store: false`），历史本地维护、每轮全量重传。

## 仓库结构

| 包 | 名称 | 职责 |
|---|---|---|
| `packages/cli` | `@tanyueran/cli` | 对外发布包：commander 命令注册、终端 REPL、TTY Channel 实现、CLI 专属服务（copy / server / commit-fix） |
| `packages/agent-core` | `@tanyueran/agent-core` | 无头核心引擎：会话编排、agentic loop、工具系统、沙箱与审批、LLM、MCP、技能 |
| `packages/agent-scaffold` | `@tanyueran/agent-scaffold` | `create` / `add` 共用脚手架：模板发现、渲染与生成 |
| `packages/agent-common` | `@tanyueran/agent-common` | 共享层：fs / paths / errors / 配置读写 / 串行队列 / 回合级取消 |

依赖方向（由工具强制，不允许反向）：

```text
cli ──> agent-core ──> agent-common
 │            ↑              ↑
 ├──> agent-scaffold ────────┘
 └───────────────────────────┘
```

## 依赖边界（硬性约束）

- `pnpm deps:check`（dependency-cruiser，配置 [.dependency-cruiser.mjs](file:///Users/tanxin/Documents/work/study/my-github/tx-cli/.dependency-cruiser.mjs)）：禁止任何循环依赖；`agent-common` 不依赖其他 workspace 包；`agent-core` 只依赖 `agent-common`；`agent-scaffold` 只依赖 `agent-common`。
- ESLint `no-restricted-imports`（[eslint.config.mjs](file:///Users/tanxin/Documents/work/study/my-github/tx-cli/eslint.config.mjs)）：**禁止跨包相对路径导入**，跨包一律经 `@tanyueran/*` 包名导入，只走各包 `package.json` 声明的公开出口。
- `agent-core` **不得引入终端展示依赖**（无 `picocolors`、`console`、`readline`、stdio）：只产出语义化事件与纯文本，颜色 / 表格 / 布局由 CLI 展示层映射；发往 IPC / WebSocket 的内容不含 ANSI 控制字符。
- `agent-common` 只放跨包复用的纯工具，不放业务逻辑；仅单个包用的能力留在该包内。

## 常用命令

| 命令 | 说明 |
|---|---|
| `pnpm install` | 安装依赖 |
| `pnpm dev` | tsx 直接运行 CLI |
| `pnpm build` | rollup 构建 CLI 产物（含把 scaffold 模板复制进 `dist/template`） |
| `pnpm test` / `pnpm test:watch` | 全量单元测试（vitest） |
| `pnpm test:coverage` | 覆盖率 + 按包门槛校验（`script/check-coverage.mjs`） |
| `pnpm type-check` | 根工程 + 各子包类型检查 |
| `pnpm lint` / `pnpm lint:fix` | ESLint |
| `pnpm deps:check` | 包边界与循环依赖检查 |
| `pnpm verify` | 一键执行全部质量门禁：`lint` → `type-check` → `deps:check` → `test:coverage` → `build`（与 CI 顺序一致，`&&` 串联遇错即停） |
| `pnpm clean` | 清理各包构建产物 |
| `pnpm changelog` | 基于 conventional commits 生成 `CHANGELOG.md` |
| `pnpm publish:cli` | 交互式发布 `@tanyueran/cli`，同步根包与 workspace 版本号、打 tag |

跑单包测试可用路径或关键字过滤，例如 `pnpm test packages/agent-core`、`pnpm test repl`。

## 开发约定

### 代码风格

- 注释、日志、错误提示统一使用**中文**；新增函数必须写 JSDoc（`@param` / `@returns`，含简短描述），不要写裸函数。
- TypeScript `strict` 且开启 `noUnusedLocals` / `noUnusedParameters` / `noImplicitOverride` / `noFallthroughCasesInSwitch`；不要留下未使用的变量或参数（回调预留参数用 `_` 前缀）。
- 导入类型统一用 `import type`；桶文件（`index.ts`）只做导出。
- `@typescript-eslint/no-explicit-any` 已关闭，但优先用具名类型，避免滥用 `any`。
- 注释解释「为什么」而非复述代码；非显然的逻辑才加注释，保持简洁。

### 架构约定

- **命令注册与执行体分离**：命令文件导出 `registerXxxCommand(program)`（仅解析参数）与 `runXxxAction(...)`（业务执行），便于脱离 commander 单测；新命令在 [program/index.ts](file:///Users/tanxin/Documents/work/study/my-github/tx-cli/packages/cli/src/program/index.ts) 的 `registrars` 中注册，顺序即 help 展示顺序。
- **模式即配置**：`chat` / `agent` 共用同一套会话机制，差异收敛为 `ConversationModeConfig`；新增模式不新写编排逻辑。
- **对话链路关键机制**：修改会话编排时需同步顾及以下机制——上下文自动压缩（`conversation/loop/compaction.ts`）、子 Agent 任务派发（`conversation/sub-agent/`，工具 `delegate_task`）、会话导出与 REPL 内联命令（`/clear` · `/export`，见 `session/session-export.ts`）、Token 用量与费用估算（`llm/usage.ts`）、失败隔离；细节见 [docs/ARCHITECTURE.md](file:///Users/tanxin/Documents/work/study/my-github/tx-cli/docs/ARCHITECTURE.md) 对应章节。
- **I/O 经 channels 契约**：core 定义 `InputChannel` / `OutputChannel` / `PromptChannel` 纯类型，CLI 在 `packages/cli/src/channels/` 实现 TTY 版本；新增端（桌面 / 云端）复用 `ConversationSession` + channels，禁止让 core 反向依赖前端。
- **工具统一 `Tool` 接口**：内置工具在 `packages/agent-core/src/tools/builtin/` 实现并加入 `builtinTools`（静态清单，不支持运行时动态注册）；需权限管控时声明 `permission`（capabilities / ruleKey / serial），会自动被 `wrapToolWithPermission` 门卫包装。
- **配置解析范式**：坏项跳过 + 中文警告，不中断会话；项目配置 `<cwd>/.tx-cli/config.json` 的多数放宽类字段受限（防自证信任），全局配置为 `~/.tx-cli/config.json`（0600）。
- **错误处理**：业务错误用 `CliError`，回合取消用 `CancelError`（`CancelError` 向上传播走取消流程）；工具执行异常转为 `ok:false` 结果回传模型自纠，不中断会话。
- **沙箱四层模型**：L1 装配 → L2 规则（`deny > ask > allow > 档位默认`）→ L3 审批（本次 / 本会话 / 始终）→ L4 Provider 执行。fs 工具是进程内代码，规则放行后仍需按档位逐路径校验边界（OS 沙箱只管子进程）。
- **MCP 生命周期与会话一致**：随会话创建，`finally` 中统一释放；单个服务器连接失败只告警，不影响其他服务器。

### 测试

- 测试按包归位：`packages/*/test/**/*.test.ts`；用例名使用中文，描述行为而非实现。
- vitest 通过 [vitest.config.ts](file:///Users/tanxin/Documents/work/study/my-github/tx-cli/vitest.config.ts) 的 alias 直接引用各包 `src`；`globalSetup` 会在所有测试进程启动前构建一次真实 CLI（进程级 E2E 依赖构建产物）。
- 覆盖率按包设置门槛（`script/check-coverage.mjs`），新增代码需保证不拉低门槛：

| 包 | lines | branches | functions |
|---|---|---|---|
| `agent-common` | 90% | 80% | 95% |
| `agent-core` | 85% | 80% | 85% |
| `agent-scaffold` | 85% | 78% | 85% |
| `cli` | 60% | 55% | 58% |

> 门槛以 [script/check-coverage.mjs](file:///Users/tanxin/Documents/work/study/my-github/tx-cli/script/check-coverage.mjs) 的 `THRESHOLDS` 为唯一事实源，上表为速查镜像，调整门槛时两处须同步。

- `packages/*/features/*.feature` 是中文 BDD 场景描述，用于说明命令行为，不参与自动化执行。

### 需求变化工作流（features 优先）

`features/*.feature` 是**功能行为的唯一事实源（source of truth）**，测试用例与源码实现均需与 features 保持一致。需求变化时严格遵循以下顺序：

1. **先更新 features**：新增或修改场景（中文描述，保持 Given-When-Then 结构），确保改动可被评审。若改动跨越多个包（如新增模式或共享工具），同时更新所有相关的 feature 文件。
2. **再改源码实现**：features 确认后再修改实现代码，避免实现先行导致 features 与实际行为偏离。
3. **最后补改测试用例**：新增的场景必须有对应的 vitest 用例覆盖，用例名使用中文并与 features 场景描述语义对齐（例如 features 写"静默启动服务器不输出信息"，测试名应包含"静默启动时不输出常规信息"这类关键词）。

**新增功能 Checklist**：
- 新增命令或扩展现有命令行为 → 在对应包的 feature 文件中新增场景
- 新增用户可感知的工具 / 沙箱 / MCP / 会话行为 → 在对应 feature 中体现
- 新增内部底层实现（如 LLM Provider 适配、协议细节）→ 只需保证对应功能场景已存在，不必为每个底层模块单独建 feature 文件
- `agent-common` 等纯工具层包 → 不需要 feature 文件，行为契约由 TypeScript 类型与单元测试保证

**废弃功能时**：同步删除或归档对应的 features 场景与测试用例，不要让已删除的功能残留在 features 中。

### features 与测试的可追溯性（注释锚点）

features 不参与自动化执行，用例名的中文关键词重叠只靠语义对齐不够。约定在**覆盖用户可感知 feature 场景的测试块的 `describe` 前**加一条注释锚点，明确该块覆盖的是哪个 feature 文件的哪条（或哪几条）场景：

```typescript
// 对应 conversation.feature → 场景:取消当前轮次后恢复对话
// 对应 session.feature → 场景:空会话不生成导出文件
describe("ConversationSession.runTurn", () => {
  it("取消回合：回滚本轮历史并提示，会话可继续", async () => { ... });
});
```

锚点格式固定为：`// 对应 <feature 文件名> → 场景:<场景标题>`。多个场景每行一条。当一个测试块覆盖多个 feature 文件的场景时，全部列出。

**适用范围**：仅覆盖用户可感知 feature 场景的测试块需要锚点；`agent-common` 等纯工具层、以及无对应 feature 场景的内部底层实现测试（与上文 Checklist 一致）无需锚点。存量测试逐步补齐，新增 / 修改且涉及 feature 场景的测试必须遵循。

**目的**：代码评审时一眼看出"这个测试保障的是哪条功能承诺"；新增 / 删除 features 场景时，能通过 grep 锚点快速定位需要改哪些测试文件；AI 编码代理在写测试时也能据此对齐 features 原文。

### Git 与发布

- 提交信息遵循 Conventional Commits（commitlint），允许类型：`build` / `chore` / `ci` / `docs` / `feat` / `fix` / `perf` / `refactor` / `release` / `revert` / `style` / `test`；scope 常用包名或模块名，如 `fix(llm): ...`。
- husky `pre-commit` 执行 `lint-staged`（对暂存区 `packages/**/*.ts` 自动 `eslint --fix`），`commit-msg` 执行 commitlint；不要绕过 hooks。
- 发版走 `pnpm publish:cli`：校验工作区干净、更新版本、生成 changelog、构建、发布 npm、提交并打 `@tanyueran/cli@x.y.z` tag；该脚本会把 CLI 版本号同步到根包与其他 workspace 包。
- CI（[.github/workflows/ci.yml](file:///Users/tanxin/Documents/work/study/my-github/tx-cli/.github/workflows/ci.yml)）依次执行：`lint` → `type-check` → `deps:check` → `test:coverage` → `build`，提交前建议本地跑通。

## 扩展指南

| 需求 | 入口 |
|---|---|
| 新增命令 | `packages/cli/src/program/command/` 新建文件，并在 `program/index.ts` 的 `registrars` 注册 |
| 新增内置工具 | `packages/agent-core/src/tools/builtin/` 实现 `Tool` 接口并加入 `builtinTools`；需管控时声明 `permission` |
| 新增沙箱实现 | `packages/agent-core/src/sandbox/providers/` 实现 `SandboxProvider` 并在 `providers/registry.ts` 注册 |
| 新增脚手架模板 | `packages/agent-scaffold/template/<kind>/` 下新建目录 + `template.json`（`label` 必填）；`.hbs` 渲染、`_gitignore` 还原为 `.gitignore`，无需改代码 |
| 新增 / 调整子 Agent 派发 | `packages/agent-core/src/conversation/sub-agent/`（`dispatcher.ts` / `tools.ts` / `types.ts`）；对外工具为 `delegate_task`，声明方式与内置工具一致 |
| 适配新 LLM 思考协议 / 调整思考档位 | 收敛在 `packages/agent-core/src/llm/thinking.ts`（含档位模型、折算警告 `warnThinkingFallback`、思考内容流式渲染），不要在编排层散落协议差异 |
| 新增端（桌面 / 云端） | 实现 channels 契约并复用 `ConversationSession`，不得让 core 反向依赖前端 |

## 文档索引

- [README.md](file:///Users/tanxin/Documents/work/study/my-github/tx-cli/README.md)：项目总览与命令
- [docs/ARCHITECTURE.md](file:///Users/tanxin/Documents/work/study/my-github/tx-cli/docs/ARCHITECTURE.md)：分层、对话链路、agentic loop、沙箱四层模型、扩展点
- [docs/DESIGN-NOTES.md](file:///Users/tanxin/Documents/work/study/my-github/tx-cli/docs/DESIGN-NOTES.md)：关键设计取舍与踩坑记录（写「为什么」）
- [docs/CHAT.md](file:///Users/tanxin/Documents/work/study/my-github/tx-cli/docs/CHAT.md) / [docs/AGENT.md](file:///Users/tanxin/Documents/work/study/my-github/tx-cli/docs/AGENT.md)：两个对话命令详解；其余命令（`copy` / `server` / `git-rename` / `commit-fix` / `config`）行为以 `packages/cli/features/*.feature` 为准
- [docs/expand/](file:///Users/tanxin/Documents/work/study/my-github/tx-cli/docs/expand)：phase-1 ~ phase-7 分阶段演进记录，说明架构为何演变为当前形态（理解设计取舍的背景）
- 各包 README：`packages/*/README.md`；沙箱模块细节见 `packages/agent-core/src/sandbox/README.md`

## 注意事项

- `dist/`、`coverage/`、`node_modules/`、`.tx-cli/`、`.trae/` 均为产物或本地配置，不要手改，也不要提交。
- scaffold 模板目录位于包根 `template/`（不在 `src/` 下），构建时由 rollup 复制到 `dist/template`；新增模板无需修改构建配置。
- 在克隆仓库中运行 `chat` / `agent` 前，先审查 `.tx-cli/config.json`：项目配置会影响模型服务地址、MCP 服务器与部分沙箱选项。
- 修改对话 / 沙箱 / 工具链路时，优先保持 `chat` 与 `agent` 共用同一套机制（差异只放在模式配置里），并为关键分支补单测。
