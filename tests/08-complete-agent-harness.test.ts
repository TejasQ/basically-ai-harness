/**
 * ============================================================================
 * 第 8 课：融会贯通 —— 完整的 Agent Harness（环境托管 + 扩展 + 语义校验 + 重试）
 * ============================================================================
 *
 * 回到本项目的核心主题：什么才算一个真正的 Agent Harness，而不仅仅是一个 Tool Loop？
 *
 *   runHarness()
 *     ├── 1. 打开隔离环境      (BrowserSession.open)
 *     ├── 2. 绑定环境工具      (createTools -> Pi defineTool)
 *     ├── 3. 挂载扩展与护栏    (context 裁剪 + guardrails + autoLogin tool_result 钩子)
 *     ├── 4. 运行 Pi 会话循环  (createAgentSession + session.prompt)
 *     ├── 5. 语义结果校验      (verifySuccessfulUpvote —— 护栏管“结构”，Verify 管“语义”！)
 *     ├── 6. 失败自动重试      (maxAttempts)
 *     └── 7. 必然释放环境      (finally { BrowserSession.close() })
 *
 * 本课用模拟的 BrowserSession + Pi fauxProvider 完整演示 4 个生产级场景：
 *   - 8.1 端到端成功闭环（导航 → 列表 → 点赞 → 提前终止 → 校验通过 → 关闭浏览器）
 *   - 8.2 护栏 vs 语义校验的本质区别：模型跳过工具直接瞎编，Verify 捕获失败并触发重试后成功！
 *   - 8.3 自动登录恢复：点赞触发登录跳转，Harness 通过 `tool_result` 扩展自动登录并反馈给模型
 *   - 8.4 异常安全：即使运行中途抛出致命异常，环境资源（浏览器）也必然被关闭
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { createModelRuntime } from "../agent/2-model.js";
import {
  runHarness,
  verifySuccessfulUpvote,
} from "../agent/6-harness.js";
import type { BrowserSession } from "../agent/browser.js";

/**
 * 教学用内存版 MockBrowserSession：
 * 与真实 Playwright BrowserSession 接口完全一致，无需启动真实浏览器即可离线秒跑。
 */
class MockBrowserSession {
  opened = false;
  closed = false;
  currentUrl = "about:blank";
  filled: Array<[string, string]> = [];
  clicked: string[] = [];
  redirectNextClickToLogin = false;
  throwOnNavigate = false;

  async open(): Promise<void> {
    this.opened = true;
  }

  async navigate(url: string): Promise<string> {
    if (this.throwOnNavigate) {
      throw new Error("Simulated browser crash");
    }
    this.currentUrl = url;
    return `Navigated to ${url}`;
  }

  async getUrl(): Promise<string> {
    return this.currentUrl;
  }

  async getText(): Promise<string> {
    return "Hacker News front page";
  }

  async fill(selector: string, value: string): Promise<string> {
    this.filled.push([selector, value]);
    return `Filled "${selector}"`;
  }

  async click(selector: string): Promise<string> {
    this.clicked.push(selector);
    if (this.redirectNextClickToLogin) {
      this.redirectNextClickToLogin = false;
      this.currentUrl = "https://news.ycombinator.com/login?goto=news";
      return `Clicked "${selector}" — now at ${this.currentUrl}`;
    }
    this.currentUrl = "https://news.ycombinator.com/news";
    return `Clicked element id="up_42" — now at ${this.currentUrl}`;
  }

  async getStories(): Promise<string> {
    return JSON.stringify([
      { rank: 1, id: "41", title: "Already Voted Story", alreadyVoted: true },
      { rank: 2, id: "42", title: "Show HN: Build Agents with Pi SDK", alreadyVoted: false },
    ]);
  }

  async hasClass(selector: string, className: string): Promise<string> {
    return `"${selector}" has class "${className}"`;
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}

describe("Lesson 08: 完整的 Agent Harness 实战", () => {
  it("8.1 端到端成功路径：环境托管 + 多步工具调用 + 提前终止 + 语义校验通过", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-08-ok" });
    modelRuntime.registerNativeProvider(faux.provider);

    faux.setResponses([
      fauxAssistantMessage([
        fauxToolCall("browser_navigate", { url: "https://news.ycombinator.com" }),
      ]),
      fauxAssistantMessage([fauxToolCall("browser_get_stories", {})]),
      fauxAssistantMessage([
        fauxToolCall("browser_click", { selector: 'a[id="up_42"]' }),
      ]),
      // 不应被调用：stopAfterUpvote 会立即收尾
      fauxAssistantMessage("多余的一轮"),
    ]);

    const mockBrowser = new MockBrowserSession();

    const result = await runHarness("给 HN 排名最高且未点赞的文章点赞", faux.getModel(), {
      modelRuntime,
      sessionFactory: () => mockBrowser as unknown as BrowserSession,
      verify: verifySuccessfulUpvote,
      autoLogin: false,
    });

    assert.equal(mockBrowser.opened, true);
    assert.equal(mockBrowser.closed, true);
    assert.equal(result.stoppedBy, "success");
    assert.equal(result.attempts, 1);
    assert.equal(result.verification?.passed, true);
    assert.match(result.answer, /Show HN: Build Agents with Pi SDK/);
    assert.equal(faux.state.callCount, 3);
  });

  it("8.2 护栏 vs 校验（核心洞见）：模型跳过工具瞎编答案 -> Verify 捕获失败 -> 自动重试并在第 2 次成功", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-08-retry" });
    modelRuntime.registerNativeProvider(faux.provider);

    const browsers: MockBrowserSession[] = [];

    faux.setResponses([
      // 第 1 次尝试：模型压根没调用任何浏览器工具，直接编造“我已点赞成功”
      // —— 注意：这没有触发任何 guardrail，只有 verify 能抓出它在撒谎！
      fauxAssistantMessage("我已经帮你在 Hacker News 上点赞了第一篇文章！"),

      // 第 2 次尝试（Harness 自动开启全新的隔离浏览器重试）：老老实实调用工具完成点赞
      fauxAssistantMessage([
        fauxToolCall("browser_navigate", { url: "https://news.ycombinator.com" }),
      ]),
      fauxAssistantMessage([fauxToolCall("browser_get_stories", {})]),
      fauxAssistantMessage([
        fauxToolCall("browser_click", { selector: 'a[id="up_42"]' }),
      ]),
    ]);

    const result = await runHarness("给 HN 文章点赞", faux.getModel(), {
      modelRuntime,
      maxAttempts: 2,
      sessionFactory: () => {
        const b = new MockBrowserSession();
        browsers.push(b);
        return b as unknown as BrowserSession;
      },
      verify: verifySuccessfulUpvote,
      autoLogin: false,
    });

    // Harness 确实跑了 2 次，每次都开了独立浏览器并在结束时关闭！
    assert.equal(result.attempts, 2);
    assert.equal(browsers.length, 2);
    assert.equal(browsers[0].closed, true);
    assert.equal(browsers[1].closed, true);
    assert.equal(result.verification?.passed, true);
    assert.equal(result.stoppedBy, "success");
  });

  it("8.3 自动登录恢复：点赞跳转登录页时，Harness 通过 Pi tool_result 扩展自动填表登录", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-08-login" });
    modelRuntime.registerNativeProvider(faux.provider);

    const mockBrowser = new MockBrowserSession();
    mockBrowser.redirectNextClickToLogin = true;

    faux.setResponses([
      // 第 1 轮：点击点赞按钮 -> 页面跳到 /login -> Harness 的 tool_result 扩展自动完成登录
      fauxAssistantMessage([
        fauxToolCall("browser_click", { selector: 'a[id="up_42"]' }),
      ]),
      // 第 2 轮：登录完成后再次点击点赞 -> 成功
      fauxAssistantMessage([
        fauxToolCall("browser_click", { selector: 'a[id="up_42"]' }),
      ]),
    ]);

    const result = await runHarness("点赞文章", faux.getModel(), {
      modelRuntime,
      sessionFactory: () => mockBrowser as unknown as BrowserSession,
      verify: verifySuccessfulUpvote,
      autoLogin: { username: "demo_user", password: "demo_password" },
    });

    // 验证自动填表并提交登录
    assert.deepEqual(mockBrowser.filled, [
      ["input[name='acct']", "demo_user"],
      ["input[name='pw']", "demo_password"],
    ]);

    const allEvents = result.trace.flatMap((t) => t.toolEvents);
    assert.ok(allEvents.some((e) => e.tool === "harness_auto_login"));
    assert.equal(result.verification?.passed, true);
    assert.equal(mockBrowser.closed, true);
  });

  it("8.4 环境资源清理保障：即便模型返回致命错误，Harness 也必然关闭浏览器", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-08-cleanup" });
    modelRuntime.registerNativeProvider(faux.provider);

    // 使用不可重试的致命错误（如 401 鉴权失败）；若是 503/429 等瞬态错误，
    // Pi 会按 SettingsManager 中的 retry 配置自动退避重试
    faux.setResponses([
      fauxAssistantMessage("", {
        stopReason: "error",
        errorMessage: "Simulated fatal auth failure (401 Invalid API key)",
      }),
    ]);

    const mockBrowser = new MockBrowserSession();

    await assert.rejects(
      () =>
        runHarness("任意任务", faux.getModel(), {
          modelRuntime,
          sessionFactory: () => mockBrowser as unknown as BrowserSession,
          autoLogin: false,
        }),
      /Simulated fatal auth failure/
    );

    // 核心保障：哪怕中途抛异常，浏览器也已安全关闭，绝不残留僵尸进程
    assert.equal(mockBrowser.opened, true);
    assert.equal(mockBrowser.closed, true);
  });
});
