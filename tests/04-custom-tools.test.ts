/**
 * ============================================================================
 * 第 4 课：用 defineTool() + TypeBox 给模型装上“双手”
 * ============================================================================
 *
 * Agent 和普通聊天机器人的本质区别：模型可以主动调用工具、读取真实世界的结果，
 * 再基于工具返回继续思考，直到完成任务。
 *
 * 在 Pi SDK 中定义一个自定义工具只需 `defineTool()` + `typebox`：
 *   - `name`          ：LLM 调用时使用的工具名（如 `get_weather`）
 *   - `label`         ：给人类/UI 看的展示名
 *   - `description`   ：告诉模型什么时候该调用这个工具
 *   - `parameters`    ：用 `Type.Object(...)` 定义 JSON Schema，Pi 会自动做参数校验与 TS 类型推导
 *   - `executionMode` ：`"sequential"`（共享状态如浏览器页面时避免并发冲突）或 `"parallel"`
 *   - `annotations`   ：工具元信息提示（如 `readOnlyHint: true`）
 *   - `execute()`     ：返回 `{ content: [{ type: "text", text: "..." }], details: {} }`
 *
 * 重点观察：
 *   1. Pi 自动驱动「模型发起 toolCall → 校验参数 → 执行 execute → 写入 toolResult → 再次调模型」闭环。
 *   2. 如果工具执行抛错或参数校验失败，Pi 不会崩溃，而是将错误包装成 `isError: true` 的
 *      toolResult 喂回给模型，让模型有机会自行纠错重试！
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

describe("Lesson 04: 自定义工具与工具调用闭环", () => {
  it("4.1 完整工具调用闭环：模型调用工具 -> Pi 执行 -> 回传结果 -> 模型汇总回答", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-04-tool" });
    modelRuntime.registerNativeProvider(faux.provider);

    // 模拟一个外部天气数据源
    const weatherDb: Record<string, string> = {
      Tokyo: "晴天 22°C",
      London: "小雨 13°C",
    };

    const getWeatherTool = defineTool({
      name: "get_weather",
      label: "Get Weather",
      description: "查询指定城市的实时天气",
      parameters: Type.Object({
        city: Type.String({ description: "城市英文名，例如 Tokyo、London" }),
      }),
      executionMode: "sequential",
      annotations: { readOnlyHint: true },
      // 注意：因为用了 defineTool + TypeBox，这里的 params.city 自动推断为 string！
      execute: async (_toolCallId, params) => {
        const forecast = weatherDb[params.city] ?? "未知城市";
        return {
          content: [{ type: "text", text: `${params.city}: ${forecast}` }],
          details: { city: params.city, forecast },
        };
      },
    });

    // 记录第 2 轮调用模型时，上下文中是否已经自动填入了 toolResult
    let sawWeatherResultInContext = false;

    faux.setResponses([
      // 第 1 轮：模型决定调用 get_weather({ city: "Tokyo" })
      fauxAssistantMessage([fauxToolCall("get_weather", { city: "Tokyo" })]),
      // 第 2 轮：模型看到了 Pi 回传的工具结果，据此给出最终答案
      (ctx) => {
        const toolResults = ctx.messages.filter((m) => m.role === "toolResult");
        sawWeatherResultInContext = toolResults.some((m) =>
          m.content.some(
            (b) => b.type === "text" && b.text.includes("Tokyo: 晴天 22°C")
          )
        );
        return fauxAssistantMessage("东京现在是晴天，22°C。");
      },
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
      customTools: [getWeatherTool],
    });

    try {
      await session.prompt("东京今天天气怎么样？");

      assert.equal(sawWeatherResultInContext, true);
      assert.equal(session.getLastAssistantText(), "东京现在是晴天，22°C。");
      // 总共调了 2 次 LLM：第 1 次产出 toolCall，第 2 次拿到 toolResult 后产出最终回答
      assert.equal(faux.state.callCount, 2);
    } finally {
      session.dispose();
    }
  });

  it("4.2 错误恢复：工具抛出异常时，Pi 会把错误回传给模型而不是崩掉整个程序", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-04-error" });
    modelRuntime.registerNativeProvider(faux.provider);

    const divideTool = defineTool({
      name: "divide",
      label: "Divide",
      description: "计算 a / b",
      parameters: Type.Object({
        a: Type.Number(),
        b: Type.Number(),
      }),
      execute: async (_id, { a, b }) => {
        if (b === 0) {
          throw new Error("除数不能为 0");
        }
        return {
          content: [{ type: "text", text: String(a / b) }],
          details: {},
        };
      },
    });

    let modelObservedError = false;

    faux.setResponses([
      // 第 1 轮：模型不小心传了 b = 0
      fauxAssistantMessage([fauxToolCall("divide", { a: 10, b: 0 })]),
      // 第 2 轮：模型看到 isError: true 与 "除数不能为 0"，于是改传 b = 2 重试
      (ctx) => {
        const errMsg = ctx.messages.find(
          (m): m is Extract<typeof m, { role: "toolResult" }> =>
            m.role === "toolResult" && m.isError === true
        );
        modelObservedError =
          errMsg !== undefined &&
          errMsg.content.some(
            (b) => b.type === "text" && b.text.includes("除数不能为 0")
          );
        return fauxAssistantMessage([fauxToolCall("divide", { a: 10, b: 2 })]);
      },
      // 第 3 轮：拿到正确答案 5
      fauxAssistantMessage("10 除以 2 等于 5。"),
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
      customTools: [divideTool],
    });

    try {
      await session.prompt("帮我算除法，出错就换个非零除数重试");

      assert.equal(modelObservedError, true);
      assert.equal(session.getLastAssistantText(), "10 除以 2 等于 5。");
      assert.equal(faux.state.callCount, 3);
    } finally {
      session.dispose();
    }
  });
});
