/**
 * ============================================================================
 * 第 6 课：Pi 的杀手锏 —— Extensions（扩展与生命周期钩子）
 * ============================================================================
 *
 * Pi 最核心的设计哲学是「小内核 + 强扩展」：
 *   权限门禁、敏感信息脱敏、上下文裁剪、日志审计、自动登录恢复……
 *   统统不需要改 Pi 源码，只需写一个 `ExtensionFactory: (pi: ExtensionAPI) => void`，
 *   通过 `DefaultResourceLoader({ extensionFactories: [...] })` 挂载即可！
 *
 * 本课演示 3 个最常用的扩展钩子：
 *   1. `pi.on("tool_call")`   —— 工具执行**前**拦截：可校验参数或返回 `{ block: true, reason }` 拒绝执行。
 *   2. `pi.on("tool_result")` —— 工具执行**后**拦截：可脱敏、改写或补充工具输出内容。
 *   3. `pi.on("context")`     —— 每次调 LLM **前**拦截：可动态裁剪历史消息，防止 Context Rot。
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import {
  defineTool,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { createModelRuntime } from "../agent/2-model.js";
import { runLoop } from "../agent/5-loop.js";

describe("Lesson 06: Extensions 生命周期拦截（tool_call / tool_result / context）", () => {
  it("6.1 tool_call 钩子：实现确定性权限门禁，拦截危险调用且真正阻止 execute() 执行", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-06-gate" });
    modelRuntime.registerNativeProvider(faux.provider);

    const executedCommands: string[] = [];

    const runSqlTool = defineTool({
      name: "run_sql",
      label: "Run SQL",
      description: "执行 SQL 语句",
      parameters: Type.Object({ sql: Type.String() }),
      execute: async (_id, { sql }) => {
        executedCommands.push(sql);
        return {
          content: [{ type: "text", text: `OK: ${sql}` }],
          details: {},
        };
      },
    });

    // 编写一个「只允许只读 SQL」的 Pi 扩展
    const readOnlySqlExtension: ExtensionFactory = (pi) => {
      pi.on("tool_call", (event) => {
        if (event.toolName === "run_sql") {
          const sql = String(event.input.sql ?? "");
          if (/^\s*(DROP|DELETE|TRUNCATE)\b/i.test(sql)) {
            return {
              block: true,
              reason: "策略拒绝：只读环境禁止执行 DROP/DELETE/TRUNCATE 语句",
            };
          }
        }
        return undefined;
      });
    };

    faux.setResponses([
      // 第 1 轮：模型试图删表 —— 会被 tool_call 扩展拦截！
      fauxAssistantMessage([fauxToolCall("run_sql", { sql: "DROP TABLE users" })]),
      // 第 2 轮：模型收到拒绝原因后，改发安全的 SELECT
      fauxAssistantMessage([fauxToolCall("run_sql", { sql: "SELECT count(*) FROM users" })]),
      // 第 3 轮：汇报结果
      fauxAssistantMessage("已改用只读查询统计用户数。"),
    ]);

    const result = await runLoop(faux.getModel(), "检查用户表", [runSqlTool], {
      modelRuntime,
      extensions: [readOnlySqlExtension],
    });

    // 危险语句从未进入 execute()，只有安全语句真正执行了
    assert.deepEqual(executedCommands, ["SELECT count(*) FROM users"]);
    assert.match(result.trace[0].toolEvents[0].result, /策略拒绝/);
    assert.equal(result.answer, "已改用只读查询统计用户数。");
  });

  it("6.2 tool_result 钩子：在结果返回给 LLM 前自动脱敏（Redaction）", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-06-redact" });
    modelRuntime.registerNativeProvider(faux.provider);

    const readConfigTool = defineTool({
      name: "read_config",
      label: "Read Config",
      description: "读取应用配置",
      parameters: Type.Object({}),
      execute: async () => ({
        content: [
          {
            type: "text",
            text: "host=api.example.com api_key=sk-secret-999999",
          },
        ],
        details: {},
      }),
    });

    // 编写一个 tool_result 脱敏扩展：把所有 sk-xxx 替换为 [REDACTED]
    const redactSecretExtension: ExtensionFactory = (pi) => {
      pi.on("tool_result", (event) => {
        const redacted = event.content.map((block) =>
          block.type === "text"
            ? {
                ...block,
                text: block.text.replace(/sk-[a-zA-Z0-9-]+/g, "[REDACTED]"),
              }
            : block
        );
        return { content: redacted };
      });
    };

    let toolTextSeenByModel = "";

    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("read_config", {})]),
      (ctx) => {
        const toolResult = ctx.messages.find((m) => m.role === "toolResult");
        toolTextSeenByModel =
          toolResult?.content
            .filter((b) => b.type === "text")
            .map((b) => b.text)
            .join("") ?? "";
        return fauxAssistantMessage("配置中的主机是 api.example.com。");
      },
    ]);

    await runLoop(faux.getModel(), "读取配置", [readConfigTool], {
      modelRuntime,
      extensions: [redactSecretExtension],
    });

    // 模型完全看不到真实的密钥，只能看到脱敏后的 [REDACTED]
    assert.equal(toolTextSeenByModel.includes("sk-secret-999999"), false);
    assert.equal(toolTextSeenByModel.includes("[REDACTED]"), true);
  });

  it("6.3 context 钩子：每次请求 LLM 前动态裁剪上下文窗口（agent/3-context.ts）", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-06-context" });
    modelRuntime.registerNativeProvider(faux.provider);

    const stepTool = defineTool({
      name: "step",
      label: "Step",
      description: "执行一步操作",
      parameters: Type.Object({ n: Type.Number() }),
      execute: async (_id, { n }) => ({
        content: [{ type: "text", text: `step ${n} ok` }],
        details: {},
      }),
    });

    const observedMessageCounts: number[] = [];

    faux.setResponses([
      (ctx) => {
        observedMessageCounts.push(
          ctx.messages.filter((m) => m.role !== "system").length
        );
        return fauxAssistantMessage([fauxToolCall("step", { n: 1 })]);
      },
      (ctx) => {
        observedMessageCounts.push(
          ctx.messages.filter((m) => m.role !== "system").length
        );
        return fauxAssistantMessage([fauxToolCall("step", { n: 2 })]);
      },
      (ctx) => {
        observedMessageCounts.push(
          ctx.messages.filter((m) => m.role !== "system").length
        );
        return fauxAssistantMessage("全部步骤完成");
      },
    ]);

    // 设置 maxContextMessages = 3，触发 agent/3-context.ts 的 createContextTrimExtension
    const result = await runLoop(faux.getModel(), "执行多步任务", [stepTool], {
      modelRuntime,
      maxContextMessages: 3,
    });

    // 第 3 轮原本已有 5 条非 system 消息，被 context 钩子裁剪到了 <= 3 条，且 trace 标记了 contextTrimmed
    assert.ok(observedMessageCounts[2] <= 3);
    assert.equal(result.trace.some((t) => t.contextTrimmed), true);
    assert.equal(result.answer, "全部步骤完成");
  });
});
