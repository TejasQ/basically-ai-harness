/**
 * ============================================================================
 * 第 2 课：你的第一个 Pi AgentSession（createAgentSession）
 * ============================================================================
 *
 * 相比于只管单次问答的 `pi-ai`，`@earendil-works/pi-coding-agent` 提供了
 * 真正的 Agent 会话抽象：`AgentSession`。
 *
 * 使用 Pi SDK 的标准 4 步曲：
 *   1. 准备 `ModelRuntime`（管理模型与鉴权）
 *   2. 调用 `createAgentSession(...)` 创建会话（指定内存存储、模型、资源加载器等）
 *   3. 调用 `await session.prompt("...")` 驱动一轮或多轮对话
 *   4. 在 `finally` 中调用 `session.dispose()` 释放会话与扩展资源
 *
 * 重点概念：
 *   - `SessionManager.inMemory()`：会话历史存在内存中，不会在磁盘写 `.jsonl` 文件。
 *   - `SettingsManager.inMemory()`：设置放在内存中，不读取本机 `~/.pi/agent/settings.json`。
 *   - `session.getLastAssistantText()`：直接取出最后一轮助手回复的纯文本。
 *   - `session.messages`：完整对话历史（跨多轮 `prompt()` 自动累积）。
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { contentText, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { createModelRuntime } from "../agent/2-model.js";
import { createHarnessResourceLoader } from "../agent/3-context.js";

describe("Lesson 02: 你的第一个 Pi AgentSession", () => {
  it("2.1 标准 4 步曲：创建 -> prompt -> 取结果 -> dispose", async () => {
    // Step 1: 准备隔离的 ModelRuntime，并注册假模型供演示
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-02" });
    modelRuntime.registerNativeProvider(faux.provider);
    faux.setResponses([
      fauxAssistantMessage("Agent Harness 是模型权重之外的一切基础设施。"),
    ]);

    const settingsManager = SettingsManager.inMemory({
      compaction: { enabled: false },
    });
    const resourceLoader = await createHarnessResourceLoader({
      settingsManager,
    });

    // Step 2: 创建 AgentSession
    const { session } = await createAgentSession({
      model: faux.getModel(),
      thinkingLevel: "off",
      modelRuntime,
      resourceLoader,
      sessionManager: SessionManager.inMemory(),
      settingsManager,
      noTools: "all", // 本课暂不使用任何工具
    });

    try {
      // Step 3: 发送用户任务，prompt() 会在整轮执行完成后 resolve
      await session.prompt("一句话解释什么是 Agent Harness？");

      // 读取最终回答与会话状态
      assert.equal(
        session.getLastAssistantText(),
        "Agent Harness 是模型权重之外的一切基础设施。"
      );
      assert.equal(session.model?.id, faux.getModel().id);
      assert.equal(session.getActiveToolNames().length, 0);
    } finally {
      // Step 4: 务必在 finally 中释放 session，避免事件监听与句柄泄漏
      session.dispose();
    }
  });

  it("2.2 多轮对话状态：连续 prompt() 会自动保留上下文记忆", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-02-multi" });
    modelRuntime.registerNativeProvider(faux.provider);

    // 用函数式 response factory 检查第 2 轮调用时，模型实际收到的消息列表！
    let secondTurnUserMessages: string[] = [];

    faux.setResponses([
      fauxAssistantMessage("好的，我记住你叫小明了。"),
      (ctx) => {
        // Pi 会把 prompt() 字符串规范化为 content block 数组，用 contentText() 可统一提取文本
        secondTurnUserMessages = ctx.messages
          .filter((m) => m.role === "user")
          .map((m) =>
            typeof m.content === "string" ? m.content : contentText(m.content)
          );
        return fauxAssistantMessage("你刚才告诉我你叫小明。");
      },
    ]);

    const settingsManager = SettingsManager.inMemory({
      compaction: { enabled: false },
    });
    const resourceLoader = await createHarnessResourceLoader({
      settingsManager,
    });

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
      await session.prompt("我叫小明");
      assert.equal(session.getLastAssistantText(), "好的，我记住你叫小明了。");

      await session.prompt("我叫什么名字？");
      assert.equal(session.getLastAssistantText(), "你刚才告诉我你叫小明。");

      // 第 2 轮发给模型的上下文中，自动包含了第 1 轮与第 2 轮的完整历史
      assert.deepEqual(secondTurnUserMessages, ["我叫小明", "我叫什么名字？"]);
    } finally {
      session.dispose();
    }
  });
});
