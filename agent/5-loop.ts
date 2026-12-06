import { contentText, type Api, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  type AgentSessionEvent,
  type ExtensionFactory,
  type ModelRuntime,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { createModelRuntime, resolveModel } from "./2-model.js";
import {
  createContextTrimExtension,
  createHarnessResourceLoader,
  createSessionManager,
  createSettingsManager,
  MAX_CONTEXT_MESSAGES,
  SYSTEM_PROMPT,
} from "./3-context.js";
import {
  createGuardrailsExtension,
  defaultGuardrails,
  type GuardrailFn,
} from "./4-guardrails.js";

// A single tool call + its result, captured for the trace
export type ToolEvent = {
  tool: string;
  args: Record<string, unknown>;
  result: string;
};

// One loop iteration: the model either called tools or gave a final answer
export type LoopIteration = {
  index: number;
  outcome: "tool_calls" | "answer";
  toolEvents: ToolEvent[]; // empty if outcome is "answer"
  contextSize: number; // how many messages were in context for this call
  contextTrimmed?: boolean;
};

export type LoopResult = {
  answer: string;
  iterations: number;
  trace: LoopIteration[];
  stoppedBy: "model" | "guardrail" | "success";
};

export type LoopOptions = {
  systemPrompt?: string;
  maxContextMessages?: number;
  guardrails?: GuardrailFn;
  afterToolExecution?: () => Promise<ToolEvent | null>;
  extensions?: ExtensionFactory[];
  modelRuntime?: ModelRuntime;
  cwd?: string;
};

function extractToolResultText(result: unknown): string {
  if (typeof result === "string") return result;
  if (result && typeof result === "object" && "content" in result) {
    const content = (result as { content?: unknown }).content;
    if (Array.isArray(content)) {
      return content
        .filter(
          (block): block is { type: "text"; text: string } =>
            typeof block === "object" &&
            block !== null &&
            (block as { type?: string }).type === "text" &&
            typeof (block as { text?: unknown }).text === "string"
        )
        .map((block) => block.text)
        .join("\n");
    }
  }
  return result == null ? "" : JSON.stringify(result);
}

export async function runLoop(
  model: string | Model<Api>,
  task: string,
  tools: ToolDefinition[], // injected by the harness, not imported globally
  options: LoopOptions = {}
): Promise<LoopResult> {
  const modelRuntime = options.modelRuntime ?? (await createModelRuntime());
  const resolvedModel = resolveModel(model, modelRuntime);
  const cwd = options.cwd ?? process.cwd();

  const trace: LoopIteration[] = [];
  let currentToolEvents: ToolEvent[] = [];
  let pendingToolArgs = new Map<string, Record<string, unknown>>();
  let turnContextSize = 0;
  let turnTrimmed = false;
  let modelError: string | null = null;
  let guardrailTrip: { reason: string; kind: "guardrail" | "success" } | null = null;

  const extensionFactories: ExtensionFactory[] = [
    createContextTrimExtension(
      options.maxContextMessages ?? MAX_CONTEXT_MESSAGES,
      () => {
        turnTrimmed = true;
      }
    ),
    createGuardrailsExtension(
      options.guardrails ?? defaultGuardrails,
      (reason, kind) => {
        guardrailTrip = { reason, kind };
      }
    ),
  ];

  // Optional post-tool hook (e.g. automatic login redirect recovery)
  if (options.afterToolExecution) {
    const afterTool = options.afterToolExecution;
    extensionFactories.push((pi) => {
      pi.on("tool_result", async (event) => {
        const extra = await afterTool();
        if (!extra) return undefined;

        currentToolEvents.push(extra);
        return {
          content: [
            ...event.content,
            { type: "text", text: `\n[${extra.tool}] ${extra.result}` },
          ],
        };
      });
    });
  }

  if (options.extensions) {
    extensionFactories.push(...options.extensions);
  }

  const settingsManager = createSettingsManager();
  const sessionManager = createSessionManager(cwd);
  const resourceLoader = await createHarnessResourceLoader({
    cwd,
    systemPrompt: options.systemPrompt ?? SYSTEM_PROMPT,
    settingsManager,
    extensionFactories,
  });

  // Pi SDK owns the agent loop, tool dispatch, retries, and transcript state.
  // `noTools: "builtin"` disables Pi's coding tools (read/bash/edit/write)
  // so only the harness's browser tools are exposed to the model.
  const { session } = await createAgentSession({
    cwd,
    model: resolvedModel,
    thinkingLevel: "off",
    modelRuntime,
    resourceLoader,
    sessionManager,
    settingsManager,
    noTools: "builtin",
    customTools: tools,
  });

  const handleEvent = (event: AgentSessionEvent) => {
    switch (event.type) {
      case "turn_start": {
        currentToolEvents = [];
        pendingToolArgs = new Map();
        turnContextSize = session.messages.length;
        turnTrimmed = false;
        if (!guardrailTrip) {
          process.stdout.write(`[iter ${trace.length + 1}] calling model... `);
        }
        break;
      }

      case "message_end": {
        if (event.message.role === "assistant") {
          const msg = event.message as AssistantMessage;
          if (!guardrailTrip) {
            console.log(msg.stopReason);
          }
          if (msg.stopReason === "error" && msg.errorMessage) {
            modelError = msg.errorMessage;
          }
        }
        break;
      }

      case "tool_execution_start": {
        const args =
          event.args && typeof event.args === "object"
            ? (event.args as Record<string, unknown>)
            : {};
        pendingToolArgs.set(event.toolCallId, args);
        process.stdout.write(
          `           → ${event.toolName}(${JSON.stringify(args)}) ... `
        );
        break;
      }

      case "tool_execution_end": {
        const args = pendingToolArgs.get(event.toolCallId) ?? {};
        pendingToolArgs.delete(event.toolCallId);
        const resultText = extractToolResultText(event.result);
        console.log(event.isError ? "error" : "done");
        currentToolEvents.push({
          tool: event.toolName,
          args,
          result: resultText,
        });
        break;
      }

      case "turn_end": {
        const msg =
          event.message.role === "assistant"
            ? (event.message as AssistantMessage)
            : undefined;

        // If a guardrail aborted before the LLM produced any content or tool calls,
        // don't count that aborted attempt as a completed iteration.
        const emptyAbortedTurn =
          msg?.stopReason === "aborted" &&
          currentToolEvents.length === 0 &&
          contentText(msg.content).trim() === "";

        if (!emptyAbortedTurn) {
          trace.push({
            index: trace.length + 1,
            outcome: currentToolEvents.length > 0 ? "tool_calls" : "answer",
            toolEvents: [...currentToolEvents],
            contextSize: turnContextSize,
            contextTrimmed: turnTrimmed,
          });
        }
        break;
      }
    }
  };

  const unsubscribe = session.subscribe(handleEvent);

  try {
    await session.prompt(task);

    if (guardrailTrip) {
      const trip = guardrailTrip as {
        reason: string;
        kind: "guardrail" | "success";
      };
      return {
        answer: trip.reason,
        iterations: trace.length,
        trace,
        stoppedBy: trip.kind,
      };
    }

    if (modelError) {
      throw new Error(modelError);
    }

    return {
      answer: session.getLastAssistantText() ?? "(no response)",
      iterations: trace.length,
      trace,
      stoppedBy: "model",
    };
  } finally {
    unsubscribe();
    session.dispose();
  }
}
