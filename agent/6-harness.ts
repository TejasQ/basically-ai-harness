import type { Api, Model } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { BrowserSession } from "./browser.js";
import { createTools, type StorySummary } from "./1-tools.js";
import {
  combineGuardrails,
  defaultGuardrails,
  stopAfterUpvote,
  type GuardrailFn,
} from "./4-guardrails.js";
import { runLoop, type LoopResult, type ToolEvent } from "./5-loop.js";

export type VerifyResult = {
  passed: boolean;
  reason: string;
};

export type HarnessExecutionResult = LoopResult & {
  task: string;
  model: string;
};

export type HarnessOptions = {
  verify?: (result: HarnessExecutionResult) => VerifyResult;
  maxAttempts?: number;
  guardrails?: GuardrailFn;
  autoLogin?: { username: string; password: string } | false;
  modelRuntime?: ModelRuntime;
  sessionFactory?: () => BrowserSession;
};

export type HarnessResult = HarnessExecutionResult & {
  attempts: number;
  verification: VerifyResult | null;
};

export async function runHarness(
  task: string,
  model: string | Model<Api>,
  options: HarnessOptions = {}
): Promise<HarnessResult> {
  const maxAttempts = options.maxAttempts ?? 1;
  let latestResult: HarnessResult | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const result = await runHarnessAttempt(task, model, options);
    const verification = options.verify ? options.verify(result) : null;

    latestResult = { ...result, attempts: attempt, verification };

    if (verification?.passed || attempt === maxAttempts) {
      return latestResult;
    }

    console.log(
      `\nAttempt ${attempt} failed — retrying (${attempt + 1}/${maxAttempts})...\n`
    );
  }

  throw new Error("Harness finished without producing a result");
}

export function verifySuccessfulUpvote(
  result: HarnessExecutionResult
): VerifyResult {
  const successfulUpvote = result.trace
    .flatMap((iter) => iter.toolEvents)
    .find(
      (e) =>
        e.tool === "browser_click" &&
        /up_/.test(JSON.stringify(e.args)) &&
        /news\.ycombinator\.com\/(news)?$/.test(
          e.result.split("now at ")[1]?.trim() ?? ""
        )
    );

  return {
    passed: !!successfulUpvote,
    reason: successfulUpvote
      ? `Upvote click confirmed — landed on ${successfulUpvote.result.split("now at ")[1]}`
      : "No successful upvote click found in trace (all arrows may be hidden, or login failed)",
  };
}

export function printHarnessResult(result: HarnessResult): void {
  console.log("\n─── Agent trace ───────────────────────────\n");

  for (const iteration of result.trace) {
    const trimNote = iteration.contextTrimmed ? " ✂ context trimmed" : "";
    const ctx = `[ctx: ${iteration.contextSize} msgs${trimNote}]`;

    if (iteration.outcome === "tool_calls") {
      console.log(
        `[iter ${iteration.index}] ${iteration.toolEvents.length} tool call(s)  ${ctx}`
      );
      for (const event of iteration.toolEvents) {
        console.log(`           → ${event.tool}(${JSON.stringify(event.args)})`);
        console.log(
          `             ${event.result.slice(0, 120)}${event.result.length > 120 ? "…" : ""}`
        );
      }
    } else {
      console.log(`[iter ${iteration.index}] answered  ${ctx}`);
    }
    console.log();
  }

  console.log("─── Result ────────────────────────────────\n");
  console.log(result.answer);
  console.log(
    `\nStopped by: ${result.stoppedBy} after ${result.iterations} iteration(s)`
  );
  console.log(`Attempts:   ${result.attempts}`);

  if (result.verification) {
    const { passed, reason } = result.verification;
    console.log(`Verify:     ${passed ? "✓ PASS" : "✗ FAIL"} — ${reason}`);
  }
}

async function runHarnessAttempt(
  task: string,
  model: string | Model<Api>,
  options: HarnessOptions
): Promise<HarnessExecutionResult> {
  // Open the environment — each run gets its own isolated browser page
  const session = options.sessionFactory
    ? options.sessionFactory()
    : new BrowserSession();
  await session.open();

  const modelName =
    typeof model === "string" ? model : `${model.provider}/${model.id}`;

  try {
    // Track upvoted story and fetched story metadata across tool calls
    let upvotedStory: { id: string; title?: string; rank?: number } | null =
      null;
    let storiesData: StorySummary[] = [];

    // Create Pi SDK tools bound to this isolated browser session
    const tools = createTools(session, {
      onUpvoteSuccess: (storyId) => {
        const story = storiesData.find((s) => s.id === storyId);
        upvotedStory = story
          ? { id: storyId, title: story.title, rank: story.rank }
          : { id: storyId };
        console.log(
          `\n[harness] Upvote successful for story ID ${storyId} — stopping early\n`
        );
      },
      onStoriesLoaded: (stories) => {
        storiesData = stories;
      },
    });

    // Optional login handler wired into Pi's `tool_result` extension hook
    const loginCreds =
      options.autoLogin === false
        ? null
        : options.autoLogin ??
          (process.env.HN_USERNAME && process.env.HN_PASSWORD
            ? {
                username: process.env.HN_USERNAME,
                password: process.env.HN_PASSWORD,
              }
            : null);

    const loginHandler = loginCreds
      ? async (): Promise<ToolEvent | null> => {
          const currentUrl = await session.getUrl();
          const isLoginPage =
            currentUrl.includes("login") || currentUrl.includes("vote");

          if (!isLoginPage) return null;

          console.log(
            "\n[harness] Login redirect detected — handling automatically..."
          );

          try {
            await session.fill("input[name='acct']", loginCreds.username);
            await session.fill("input[name='pw']", loginCreds.password);
            await session.click("input[type='submit']");

            console.log("[harness] Login completed — agent can continue\n");

            return {
              tool: "harness_auto_login",
              args: {},
              result: `Harness automatically handled login at ${currentUrl}. You are now authenticated and back at ${await session.getUrl()}.`,
            };
          } catch (err) {
            console.log(
              `[harness] Login failed: ${err instanceof Error ? err.message : String(err)}\n`
            );
            return null;
          }
        }
      : undefined;

    // Combine base guardrails with early-stop-on-upvote check
    const guardrails = combineGuardrails(
      stopAfterUpvote(() => upvotedStory),
      options.guardrails ?? defaultGuardrails
    );

    const result = await runLoop(model, task, tools, {
      guardrails,
      afterToolExecution: loginHandler,
      modelRuntime: options.modelRuntime,
    });

    return { task, model: modelName, ...result };
  } finally {
    // Always close the environment — even if the loop threw
    await session.close();
  }
}
