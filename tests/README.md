# Pi SDK 零基础实战教程（可执行 Testcases）

这是一套面向**完全没有接触过 Pi Harness / Pi SDK** 的开发者的渐进式可执行教程。

全部 8 课均基于 Pi AI 官方内置的 `fauxProvider()` 编写：
- **不需要任何 API Key**
- **不需要联网或启动真实浏览器**
- **100% 确定性、2 秒内跑完**
- 既可以当测试套件运行，也可以按编号逐个阅读源码、修改断言来上手实验。

---

## 快速运行

```sh
# 运行全部 8 课（22 个教学用例）
npm test

# 按顺序单独运行某一课
npx tsx --test tests/01-pi-ai-basics.test.ts
npx tsx --test tests/02-first-session.test.ts
npx tsx --test tests/03-system-prompt-and-isolation.test.ts
npx tsx --test tests/04-custom-tools.test.ts
npx tsx --test tests/05-streaming-and-events.test.ts
npx tsx --test tests/06-extensions-lifecycle.test.ts
npx tsx --test tests/07-guardrails-and-early-stop.test.ts
npx tsx --test tests/08-complete-agent-harness.test.ts
```

---

## 学习路线（建议按 01 → 08 顺序阅读）

| 课程 | 文件 | 你将学到的 Pi SDK 核心概念 | 对应项目代码 |
|---|---|---|---|
| **第 1 课** | `01-pi-ai-basics.test.ts` | Pi 三层架构；用 `@earendil-works/pi-ai` 的 `createModels()`、`fauxProvider()`、`completeSimple()`、`streamSimple()` 统一调用 LLM | `eval/2-model.ts`, `eval/4-runner.ts` |
| **第 2 课** | `02-first-session.test.ts` | 用 `createAgentSession()` 创建会话：`SessionManager.inMemory()`、`SettingsManager.inMemory()`、多轮记忆与 `session.dispose()` | `agent/3-context.ts`, `agent/5-loop.ts` |
| **第 3 课** | `03-system-prompt-and-isolation.test.ts` | 用 `DefaultResourceLoader` 隔离本机 `~/.pi/agent` 配置、替换系统提示词、用 `noTools: "builtin"` 屏蔽默认编程工具、切换模型提供商 | `agent/2-model.ts`, `agent/3-context.ts` |
| **第 4 课** | `04-custom-tools.test.ts` | 用 `defineTool()` + `typebox` 定义强类型工具，体验自动工具循环与工具报错后的模型自我恢复机制 | `agent/1-tools.ts` |
| **第 5 课** | `05-streaming-and-events.test.ts` | 用 `session.subscribe()` 监听完整生命周期事件流（`turn_start` / `message_update` / `tool_execution_*` / `agent_settled`）并构建结构化 Trace | `agent/5-loop.ts` |
| **第 6 课** | `06-extensions-lifecycle.test.ts` | 掌握 Pi 最核心的 `ExtensionFactory` 机制：`tool_call` 权限门禁拦截、`tool_result` 自动脱敏、`context` 动态窗口裁剪 | `agent/3-context.ts`, `agent/5-loop.ts` |
| **第 7 课** | `07-guardrails-and-early-stop.test.ts` | 将可组合护栏（`maxIterations`、`maxMessages`、`stopAfterUpvote`）挂载为 Pi 扩展，用 `ctx.abort()` 确定性刹停且零多余 LLM 调用 | `agent/4-guardrails.ts` |
| **第 8 课** | `08-complete-agent-harness.test.ts` | 完整 Agent Harness 实战：环境托管、护栏 vs 语义校验（Verify）失败重试、自动登录扩展恢复、异常安全资源清理 | `agent/6-harness.ts`, `agent/7-index.ts` |

---

## 动手练习建议

读完每一课后，可以尝试做以下小实验并重新运行对应测试：
1. 在第 4 课给 `get_weather` 新增一个可选参数 `unit: Type.Optional(Type.Union([Type.Literal("C"), Type.Literal("F")]))`。
2. 在第 6 课把 `readOnlySqlExtension` 改成同时拦截 `UPDATE` 语句。
3. 在第 7 课把 `maxIterations(2)` 改成 `maxIterations(3)`，观察 `faux.state.callCount` 的变化。
4. 在第 8 课写一个新的自定义 `verify` 函数，要求必须调用过 `browser_get_stories` 才算通过。
