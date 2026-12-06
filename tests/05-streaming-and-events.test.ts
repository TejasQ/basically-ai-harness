/**
 * ============================================================================
 * 第 5 课：事件流与可观测性（session.subscribe）
 * ============================================================================
 *
 * 如果把 Agent 循环当成黑盒，出了问题根本无从排查。
 * Pi SDK 通过 `session.subscribe((event) => ...)` 暴露了细粒度的实时事件流，
 * 让你既能做打字机式的流式输出，也能像本项目 `agent/5-loop.ts` 一样构建完整的执行 Trace！
 *
 * 一次包含工具调用的典型事件顺序：
 *   agent_start
 *     ├── turn_start                   (第 1 轮开始)
 *     │   ├── message_start / message_end   (assistant 发出 toolCall)
 *     │   ├── tool_execution_start          (工具开始执行)
 *     │   ├── tool_execution_end            (工具执行完成，附带结果与 isError)
 *     │   └── turn_end                      (第 1 轮结束)
 *     ├── turn_start                   (第 2 轮开始)
 *     │   ├── message_start
 *     │   ├── message_update (text_delta)*  (逐字流式文本)
 *     │   ├── message_end                   (最终回答完成)
 *     │   └── turn_end                      (第 2 轮结束)
 *     ├── agent_end
 *     └── agent_settled                (确认不再有自动重试或队列续跑)
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import {
  createAgentSession,
  defineTool,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { createModelRuntime } from "../agent/2-model.js";
import { createHarnessResourceLoader } from "../agent/3-context.js";
import { runLoop } from "../agent/5-loop.js";

describe("Lesson 05: 订阅事件流与可观测性 Trace", () => {
  it("5.1 观察 session.subscribe() 发出的完整生命周期事件与流式文本", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-05-events" });
    modelRuntime.registerNativeProvider(faux.provider);

    const lookupTool = defineTool({
      name: "lookup_price",
      label: "Lookup Price",
      description: "查询商品价格",
      parameters: Type.Object({ sku: Type.String() }),
      execute: async (_id, { sku }) => ({
        content: [{ type: "text", text: `${sku}: $99` }],
        details: {},
      }),
    });

    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("lookup_price", { sku: "PI-001" })]),
      fauxAssistantMessage("商品 PI-001 的价格是 $99。"),
    ]);

    const settingsManager = SettingsManager.inMemory({
      compaction: { enabled: false },
    });
    const resourceLoader = await createHarnessResourceLoader({ settingsManager });

    const { session } = await createAgentSession({
      model: faux.getModel(),
      thinkingLevel: "off",
      modelRuntime,
      resourceLoader,
      sessionManager: SessionManager.inMemory(),
      settingsManager,
      noTools: "builtin",
      customTools: [lookupTool],
    });

    const timeline: string[] = [];
    const streamedChunks: string[] = [];

    // 务必在调用 prompt() 之前订阅事件，并在 finally 中取消订阅
    const unsubscribe = session.subscribe((event) => {
      switch (event.type) {
        case "agent_start":
        case "turn_start":
        case "turn_end":
        case "agent_end":
        case "agent_settled":
          timeline.push(event.type);
          break;
        case "tool_execution_start":
          timeline.push(`tool_start:${event.toolName}`);
          break;
        case "tool_execution_end":
          timeline.push(`tool_end:${event.toolName}:${event.isError ? "err" : "ok"}`);
          break;
        case "message_update":
          if (event.assistantMessageEvent.type === "text_delta") {
            streamedChunks.push(event.assistantMessageEvent.delta);
          }
          break;
      }
    });

    try {
      await session.prompt("PI-001 多少钱？");

      // 验证事件按严格生命周期顺序发生
      assert.deepEqual(timeline, [
        "agent_start",
        "turn_start",
        "tool_start:lookup_price",
        "tool_end:lookup_price:ok",
        "turn_end",
        "turn_start",
        "turn_end",
        "agent_end",
        "agent_settled",
      ]);

      // 流式拼接出来的文本与最终回答一致
      assert.equal(streamedChunks.join(""), "商品 PI-001 的价格是 $99。");
    } finally {
      unsubscribe();
      session.dispose();
    }
  });

  it("5.2 实战对接：本项目 agent/5-loop.ts 如何将事件流整理为结构化 trace", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-05-loop" });
    modelRuntime.registerNativeProvider(faux.provider);

    const echoTool = defineTool({
      name: "echo",
      label: "Echo",
      description: "原样返回文本",
      parameters: Type.Object({ text: Type.String() }),
      execute: async (_id, { text }) => ({
        content: [{ type: "text", text }],
        details: {},
      }),
    });

    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("echo", { text: "hello pi" })]),
      fauxAssistantMessage("回显完成：hello pi"),
    ]);

    const result = await runLoop(faux.getModel(), "请调用 echo 工具", [echoTool], {
      modelRuntime,
    });

    assert.equal(result.stoppedBy, "model");
    assert.equal(result.iterations, 2);
    assert.equal(result.answer, "回显完成：hello pi");

    // 第 1 轮记录了工具调用入参与输出
    assert.equal(result.trace[0].outcome, "tool_calls");
    assert.deepEqual(result.trace[0].toolEvents, [
      { tool: "echo", args: { text: "hello pi" }, result: "hello pi" },
    ]);

    // 第 2 轮直接产出最终回答
    assert.equal(result.trace[1].outcome, "answer");
    assert.equal(result.trace[1].toolEvents.length, 0);
  });
});
