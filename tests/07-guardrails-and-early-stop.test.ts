/**
 * ============================================================================
 * 第 7 课：护栏（Guardrails）与提前终止（Early Stop）
 * ============================================================================
 *
 * 为什么 Agent 必须有确定性的 Guardrails？
 *   LLM 是概率系统，可能会陷入死循环、不断刷工具把上下文撑爆、或者明明已经完成了目标
 *   还继续浪费 Token。把规则写进 Prompt 只能“祈祷”模型听话；
 *   把规则写进 Pi Extension，则是由代码确定性强制执行，模型无法绕过！
 *
 * 本项目 `agent/4-guardrails.ts` 展示了极简的「可组合护栏」模式：
 *   - `maxIterations(limit)`   ：最多允许几轮循环（防止死循环）
 *   - `maxMessages(limit)`     ：上下文消息数上限（防止上下文爆炸）
 *   - `stopAfterUpvote(getter)`：目标达成时立即终止（`kind: "success"`，省掉多余 LLM 调用）
 *   - `combineGuardrails(...)` ：把多个护栏组合成一个函数
 *   - `createGuardrailsExtension(...)`：挂载到 Pi 的 `context` & `turn_end` 钩子，触发时 `ctx.abort()`
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { createModelRuntime } from "../agent/2-model.js";
import {
  combineGuardrails,
  maxIterations,
  maxMessages,
  stopAfterUpvote,
} from "../agent/4-guardrails.js";
import { runLoop } from "../agent/5-loop.js";

describe("Lesson 07: 可组合护栏（Guardrails）与提前终止", () => {
  it("7.1 maxIterations：模型陷入工具死循环时，在精确轮次刹停且不产生多余 LLM 调用", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-07-iter" });
    modelRuntime.registerNativeProvider(faux.provider);

    const checkStatusTool = defineTool({
      name: "check_status",
      label: "Check Status",
      description: "检查状态",
      parameters: Type.Object({}),
      execute: async () => ({
        content: [{ type: "text", text: "still pending" }],
        details: {},
      }),
    });

    // 模型打算一直刷工具 5 次
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("check_status", {})]),
      fauxAssistantMessage([fauxToolCall("check_status", {})]),
      fauxAssistantMessage([fauxToolCall("check_status", {})]),
      fauxAssistantMessage([fauxToolCall("check_status", {})]),
      fauxAssistantMessage("永远不会走到这里"),
    ]);

    const result = await runLoop(
      faux.getModel(),
      "一直检查直到成功",
      [checkStatusTool],
      {
        modelRuntime,
        guardrails: maxIterations(2), // 最多允许 2 轮
      }
    );

    assert.equal(result.stoppedBy, "guardrail");
    assert.match(result.answer, /iteration limit \(2\)/);
    assert.equal(result.iterations, 2);
    // 关键验证：Pi 在第 2 轮结束时已通过 ctx.abort() 刹停，绝对没有发第 3 次 LLM 请求！
    assert.equal(faux.state.callCount, 2);
  });

  it("7.2 maxMessages：上下文消息数量超过阈值时立即终止", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-07-msgs" });
    modelRuntime.registerNativeProvider(faux.provider);

    const noopTool = defineTool({
      name: "noop",
      label: "Noop",
      description: "返回一大段状态信息",
      parameters: Type.Object({}),
      execute: async () => ({
        content: [{ type: "text", text: "ok" }],
        details: {},
      }),
    });

    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("noop", {})]),
      fauxAssistantMessage([fauxToolCall("noop", {})]),
      fauxAssistantMessage("不应到达"),
    ]);

    // 1 条 user + 1 条 assistant + 1 条 toolResult = 3 条消息；限制为 2 会在第 1 轮后立刻熔断
    const result = await runLoop(faux.getModel(), "开始", [noopTool], {
      modelRuntime,
      guardrails: maxMessages(2),
    });

    assert.equal(result.stoppedBy, "guardrail");
    assert.match(result.answer, /context too large/);
    assert.equal(faux.state.callCount, 1);
  });

  it("7.3 combineGuardrails + stopAfterUpvote：目标一旦完成即刻以 success 退出", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-07-upvote" });
    modelRuntime.registerNativeProvider(faux.provider);

    let upvoted: { id: string; title?: string; rank?: number } | null = null;

    const upvoteTool = defineTool({
      name: "upvote",
      label: "Upvote",
      description: "给指定文章点赞",
      parameters: Type.Object({ id: Type.String() }),
      execute: async (_id, { id }) => {
        upvoted = { id, title: "Pi SDK Guide", rank: 1 };
        return {
          content: [{ type: "text", text: `Upvoted ${id}` }],
          details: {},
        };
      },
    });

    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("upvote", { id: "999" })]),
      fauxAssistantMessage("即使模型还想再聊一轮，也会被 stopAfterUpvote 提前省掉"),
    ]);

    const result = await runLoop(faux.getModel(), "给 999 点赞", [upvoteTool], {
      modelRuntime,
      guardrails: combineGuardrails(
        stopAfterUpvote(() => upvoted),
        maxIterations(10)
      ),
    });

    assert.equal(result.stoppedBy, "success");
    assert.match(result.answer, /Successfully upvoted "Pi SDK Guide" \(rank 1\)/);
    assert.equal(faux.state.callCount, 1);
  });
});
