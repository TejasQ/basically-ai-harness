/**
 * ============================================================================
 * 第 1 课：认识 @earendil-works/pi-ai —— 统一的 LLM 调用层
 * ============================================================================
 *
 * Pi SDK 由三个层次组成（自底向上）：
 *   1. `@earendil-works/pi-ai`           —— 统一的多厂商 LLM 接口（OpenAI / Anthropic / Google / OpenRouter...）
 *   2. `@earendil-works/pi-agent-core`   —— Agent 状态机与基础工具循环
 *   3. `@earendil-works/pi-coding-agent` —— 完整的 Agent Harness SDK（Session、工具、扩展、资源加载）
 *
 * 在直接写 Agent 之前，先认识最底层的 `pi-ai`：
 *   - `createModels()`：创建一个模型注册表，按需挂载一个或多个 Provider。
 *   - `fauxProvider()`：Pi 官方内置的假模型（Mock Provider），无需任何 API Key，
 *     可以按顺序编排模型回复，非常适合学习、演示和编写 100% 可复现的单元测试！
 *   - `models.completeSimple()`：一次性拿完整回复。
 *   - `models.streamSimple()`：逐字流式接收回复事件（`text_delta`、`done` 等）。
 *
 * 对应本项目的实战代码：
 *   - `eval/2-model.ts`（用 pi-ai 对接 OpenRouter）
 *   - `eval/4-runner.ts`（Eval Harness 批量评测）
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  contentText,
  createModels,
  fauxAssistantMessage,
  fauxProvider,
} from "@earendil-works/pi-ai";
import { dataset } from "../eval/1-dataset.js";
import { callModel, resolveEvalModel } from "../eval/2-model.js";
import { scoreContains } from "../eval/3-scorers.js";
import { runEval } from "../eval/4-runner.js";

describe("Lesson 01: @earendil-works/pi-ai 统一模型层", () => {
  it("1.1 使用 createModels + completeSimple 完成一次非流式调用", async () => {
    // 第一步：创建一个 Models 集合并挂载 Provider
    // 真实环境用 openrouterProvider() / anthropicProvider() / openaiProvider()
    // 教学与测试环境用 fauxProvider() —— 零网络请求、零 API Key
    const faux = fauxProvider({ provider: "demo-provider" });
    const models = createModels();
    models.setProvider(faux.provider);

    // 预先编排假模型的下一条回复
    faux.setResponses([fauxAssistantMessage("你好，我是 Pi AI！")]);

    // 第二步：调用 completeSimple() 发送上下文
    const response = await models.completeSimple(faux.getModel(), {
      systemPrompt: "请用中文简短回复。",
      messages: [
        { role: "user", content: "打个招呼吧", timestamp: Date.now() },
      ],
    });

    // 第三步：用 contentText() 提取文本内容（自动忽略 thinking / toolCall 等非文本块）
    assert.equal(response.stopReason, "stop");
    assert.equal(contentText(response.content), "你好，我是 Pi AI！");
    assert.equal(faux.state.callCount, 1);
  });

  it("1.2 使用 streamSimple 逐块接收流式事件（text_delta -> done）", async () => {
    const faux = fauxProvider({ provider: "demo-stream" });
    const models = createModels();
    models.setProvider(faux.provider);
    faux.setResponses([fauxAssistantMessage("Pi SDK 让构建 Agent 更简单。")]);

    const stream = models.streamSimple(faux.getModel(), {
      messages: [{ role: "user", content: "介绍一下 Pi", timestamp: Date.now() }],
    });

    const deltas: string[] = [];
    let finishReason: string | undefined;

    for await (const event of stream) {
      if (event.type === "text_delta") {
        deltas.push(event.delta);
      } else if (event.type === "done") {
        finishReason = event.reason;
      }
    }

    // 所有 delta 拼起来，与 stream.result() 拿到的最终消息完全一致
    const finalMessage = await stream.result();
    assert.equal(deltas.join(""), "Pi SDK 让构建 Agent 更简单。");
    assert.equal(contentText(finalMessage.content), "Pi SDK 让构建 Agent 更简单。");
    assert.equal(finishReason, "stop");
  });

  it("1.3 实战对接：用 pi-ai 驱动本项目的 Eval Harness（含陷阱检测）", async () => {
    const faux = fauxProvider({ provider: "demo-eval" });
    const models = createModels();
    models.setProvider(faux.provider);

    // 为 eval/1-dataset.ts 中的 8 道题编排回复：
    // 故意让第 2 题答错并掉进陷阱 "Rio de Janeiro"，第 4 题用英文单词 "Three" 测试标准化评分
    faux.setResponses([
      fauxAssistantMessage("Canberra"),
      fauxAssistantMessage("Rio de Janeiro"), // 常见幻觉陷阱（正确答案是 Brasília）
      fauxAssistantMessage("Canada"),
      fauxAssistantMessage("Three"),          // scorer 会把 "Three" 归一化为 "3"
      fauxAssistantMessage("8"),
      fauxAssistantMessage("2"),
      fauxAssistantMessage("India"),
      fauxAssistantMessage("raise"),
    ]);

    // 直接复用项目里的 runEval()，无需改动任何业务代码即可切换成 fauxProvider 测试！
    const evalRun = await runEval(dataset, faux.getModel(), scoreContains, models);

    assert.equal(evalRun.total, 8);
    assert.equal(evalRun.passed, 7);
    assert.equal(evalRun.results.filter((r) => r.felForTrap).length, 1);

    // 顺便验证 eval/2-model.ts 的单次调用与 OpenRouter 模型 ID 回退解析
    faux.setResponses([fauxAssistantMessage("42")]);
    assert.equal(await callModel(faux.getModel(), "6 * 7 = ?", models), "42");

    const openRouterModel = resolveEvalModel("openai/gpt-3.5-turbo-0613");
    assert.equal(openRouterModel.provider, "openrouter");
    assert.equal(openRouterModel.api, "openai-completions");
  });
});
