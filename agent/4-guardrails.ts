import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

export type GuardrailInput = {
  iterations: number;
  messages: AgentMessage[];
};

export type GuardrailResult =
  | { ok: true }
  | { ok: false; reason: string; kind?: "guardrail" | "success" };

export type GuardrailFn = (input: GuardrailInput) => GuardrailResult;

// ── Individual guardrails ─────────────────────

// Stop after too many iterations — prevents infinite loops
export const maxIterations =
  (limit: number): GuardrailFn =>
  ({ iterations }) =>
    iterations >= limit
      ? {
          ok: false,
          kind: "guardrail",
          reason: `Guardrail: reached iteration limit (${limit})`,
        }
      : { ok: true };

// Stop if context has ballooned unexpectedly
export const maxMessages =
  (limit: number): GuardrailFn =>
  ({ messages }) =>
    messages.length > limit
      ? {
          ok: false,
          kind: "guardrail",
          reason: `Guardrail: context too large (${messages.length} messages)`,
        }
      : { ok: true };

// Stop early once the target upvote succeeds
export const stopAfterUpvote =
  (
    getUpvotedStory: () => { id: string; title?: string; rank?: number } | null
  ): GuardrailFn =>
  () => {
    const story = getUpvotedStory();
    if (story) {
      const storyInfo =
        story.title && story.rank
          ? `"${story.title}" (rank ${story.rank})`
          : `story ID ${story.id}`;
      return {
        ok: false,
        kind: "success",
        reason: `Successfully upvoted ${storyInfo}`,
      };
    }
    return { ok: true };
  };

// ── Compose into one fn ───────────────────────

export function combineGuardrails(...fns: GuardrailFn[]): GuardrailFn {
  return (input) => {
    for (const check of fns) {
      const result = check(input);
      if (!result.ok) return result;
    }
    return { ok: true };
  };
}

export const defaultGuardrails = combineGuardrails(
  maxIterations(15),
  maxMessages(50)
);

// ── Pi SDK extension adapter ──────────────────
// Runs composable guardrails inside Pi's agent loop via `context` and `turn_end`
// hooks and aborts the session cleanly before another LLM call is made.
export function createGuardrailsExtension(
  guardrail: GuardrailFn,
  onTrip?: (reason: string, kind: "guardrail" | "success") => void
): ExtensionFactory {
  return (pi) => {
    let completedIterations = 0;
    let tripped = false;

    const evaluate = (messages: AgentMessage[], abort: () => void) => {
      if (tripped) return;
      const result = guardrail({ iterations: completedIterations, messages });
      if (!result.ok) {
        tripped = true;
        onTrip?.(result.reason, result.kind ?? "guardrail");
        abort();
      }
    };

    pi.on("context", (event, ctx) => {
      evaluate(event.messages, () => ctx.abort());
    });

    pi.on("turn_end", (event, ctx) => {
      completedIterations += 1;
      evaluate(event.context.contextMessages, () => ctx.abort());
    });
  };
}
