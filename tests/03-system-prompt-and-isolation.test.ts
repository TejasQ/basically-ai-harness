/**
 * ============================================================================
 * 第 3 课：系统提示词与环境隔离（DefaultResourceLoader & noTools）
 * ============================================================================
 *
 * 新手最容易遇到的困惑：
 *   「我只是想做一个浏览器 Agent / 客服 Agent，为什么 Pi 默认给模型挂上了
 *    read / bash / edit / write 工具，还会扫描我本机 ~/.pi/agent 里的配置？」
 *
 * 答案：Pi 默认是一个终端编程 Agent，但作为 SDK 嵌入到你自己的应用时，
 * 你可以精确控制每一层边界：
 *   1. `DefaultResourceLoader`：
 *      - `noExtensions / noSkills / noPromptTemplates / noThemes / noContextFiles: true`
 *        彻底隔离宿主机器上的全局配置，避免不可预测的副作用。
 *      - `systemPromptOverride: () => "..."` 完全替换默认系统提示词。
 *      - `appendSystemPromptOverride: () => []` 清空默认追加的提示词文件。
 *   2. `noTools: "builtin"`：
 *      - 关掉 Pi 内置的 4 个编程工具（read / bash / edit / write），
 *        但保留你通过 `customTools` 或扩展注册的自定义工具。
 *   3. `ModelRuntime` + `InMemoryCredentialStore`：
 *      - 只从环境变量解析 API Key，不读写本地 `~/.pi/agent/auth.json`。
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  fauxAssistantMessage,
  fauxProvider,
  getCurrentSystemPrompt,
  getCurrentTools,
} from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  defineTool,
  getAgentDir,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { createModelRuntime, resolveModel } from "../agent/2-model.js";

describe("Lesson 03: 系统提示词控制与环境隔离", () => {
  it("3.1 用 DefaultResourceLoader 精确替换系统提示词，并验证模型真实收到的内容", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-03-prompt" });
    modelRuntime.registerNativeProvider(faux.provider);

    let promptSeenByModel = "";
    faux.setResponses([
      (ctx) => {
        // 用 pi-ai 提供的 getCurrentSystemPrompt() 查看发给模型的真实 system prompt
        promptSeenByModel = getCurrentSystemPrompt(ctx.messages);
        return fauxAssistantMessage("收到，船长！Arrr!");
      },
    ]);

    const settingsManager = SettingsManager.inMemory({
      compaction: { enabled: false },
    });

    const customSystemPrompt =
      "你是一位用中文说话的海盗助手，每句话结尾都必须加上 Arrr!";

    const resourceLoader = new DefaultResourceLoader({
      cwd: process.cwd(),
      agentDir: getAgentDir(),
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      systemPromptOverride: () => customSystemPrompt,
      appendSystemPromptOverride: () => [],
    });
    await resourceLoader.reload();

    const { session } = await createAgentSession({
      model: faux.getModel(),
      thinkingLevel: "off",
      modelRuntime,
      resourceLoader,
      sessionManager: SessionManager.inMemory(),
      settingsManager,
      noTools: "all",
    });

    try {
      await session.prompt("报告航向");
      // 确认模型收到的系统提示词精确包含我们的设定，没有混入无关的默认 coding 指令
      assert.ok(promptSeenByModel.includes(customSystemPrompt));
      assert.equal(session.getLastAssistantText(), "收到，船长！Arrr!");
    } finally {
      session.dispose();
    }
  });

  it("3.2 使用 noTools: 'builtin' 只暴露自定义工具，彻底屏蔽 read/bash/edit/write", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-03-tools" });
    modelRuntime.registerNativeProvider(faux.provider);

    let declaredToolNames: string[] = [];
    faux.setResponses([
      (ctx) => {
        // getCurrentTools() 返回本次请求实际声明给 LLM 的工具列表
        declaredToolNames = (getCurrentTools(ctx.messages) ?? []).map(
          (t) => t.name
        );
        return fauxAssistantMessage("工具列表检查完毕。");
      },
    ]);

    const pingTool = defineTool({
      name: "ping",
      label: "Ping",
      description: "检查服务是否存活",
      parameters: Type.Object({}),
      execute: async () => ({
        content: [{ type: "text", text: "pong" }],
        details: {},
      }),
    });

    const settingsManager = SettingsManager.inMemory({
      compaction: { enabled: false },
    });
    const resourceLoader = new DefaultResourceLoader({
      cwd: process.cwd(),
      agentDir: getAgentDir(),
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      systemPromptOverride: () => "你只有 ping 工具可用。",
      appendSystemPromptOverride: () => [],
    });
    await resourceLoader.reload();

    const { session } = await createAgentSession({
      model: faux.getModel(),
      thinkingLevel: "off",
      modelRuntime,
      resourceLoader,
      sessionManager: SessionManager.inMemory(),
      settingsManager,
      noTools: "builtin", // 关键选项：禁用内置编程工具，但保留 customTools
      customTools: [pingTool],
    });

    try {
      await session.prompt("你有哪些工具？");

      // 模型只看得到我们传入的 `ping`，完全看不到 `bash` / `read` / `edit` / `write`
      assert.deepEqual(declaredToolNames, ["ping"]);
      assert.deepEqual(session.getActiveToolNames(), ["ping"]);
    } finally {
      session.dispose();
    }
  });

  it("3.3 本项目 resolveModel() 支持任意 OpenRouter ID 与原生 provider:modelId 切换", async () => {
    const runtime = await createModelRuntime();

    // 方式 A：OpenRouter 模型字符串（即使不在 Pi 静态目录里也能自动构造 OpenAI-compatible 定义）
    const openrouterFallback = resolveModel("openai/gpt-3.5-turbo-0613", runtime);
    assert.equal(openrouterFallback.provider, "openrouter");
    assert.equal(openrouterFallback.id, "openai/gpt-3.5-turbo-0613");

    // 方式 B：直接指定 Pi 内置原生 Provider（如 anthropic / openai）
    const nativeAnthropic = resolveModel("anthropic:claude-sonnet-4-6", runtime);
    assert.equal(nativeAnthropic.provider, "anthropic");
    assert.equal(nativeAnthropic.id, "claude-sonnet-4-6");
  });
});
