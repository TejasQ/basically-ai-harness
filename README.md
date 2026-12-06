# mini-ai-harness (Pi SDK Edition)

A minimal TypeScript implementation of two kinds of AI harness — an **eval harness** and an **agent harness** — rebuilt on top of the **Pi SDK** ([`@earendil-works/pi-coding-agent`](https://github.com/earendil-works/pi) and `@earendil-works/pi-ai`).

Originally built for a talk on **harness engineering** at AI Engineer Europe 2026. Read the write-up: [What Is an Agent Harness?](https://tej.as/blog/what-is-an-agent-harness). Watch the talk: [Harnesses in AI: A Deep Dive](https://www.youtube.com/watch?v=C_GG5g38vLU).

---

## What changed in the Pi SDK branch?

Instead of hand-rolling OpenAI chat-completion loops, tool schemas, and provider wiring, this branch delegates model access, tool execution, session state, and lifecycle hooks to the **Pi SDK**:

| Layer | Original (`0` branch) | Pi SDK (`pi-sdk` branch) |
|---|---|---|
| **Model & Auth** | `openai` SDK pointed at OpenRouter | `@earendil-works/pi-ai` (`openrouterProvider`) & `ModelRuntime` |
| **Tools** | Hand-written `ChatCompletionTool` JSON + manual dispatch | `defineTool()` from `@earendil-works/pi-coding-agent` + `typebox` schemas (`executionMode: "sequential"`) |
| **Context** | Manual `ChatCompletionMessageParam[]` array | `DefaultResourceLoader`, `SessionManager.inMemory()`, and a `context` extension hook for window trimming |
| **Guardrails** | Manual checks inside `while (true)` | Composable `GuardrailFn` wrapped as a Pi SDK `ExtensionFactory` (`context` + `turn_end` hooks calling `ctx.abort()`) |
| **Agent Loop** | Manual `while (true)` loop | `createAgentSession({ noTools: "builtin", customTools })` + `session.subscribe()` event tracing |
| **Harness** | Manual browser + login loop wrapper | Owns `BrowserSession` lifecycle, injects tools & Pi extensions (`stopAfterUpvote`, auto-login `tool_result` hook), verifies outcome |

---

## What's in this repo

```
eval/        ← the eval harness (powered by @earendil-works/pi-ai)
agent/       ← the agent harness (powered by @earendil-works/pi-coding-agent)
tests/       ← 8-lesson interactive Pi SDK tutorial testcases (no API key needed: `npm test`)
```

### `eval/` — test a model against known answers

```
dataset → pi-ai model → scorer → pass/fail → summary
```

| File | Part | What it does |
|---|---|---|
| `1-dataset.ts` | Dataset | Fixed test cases with known expected outputs designed to trigger common hallucinations. |
| `2-model.ts` | Model | Calls OpenRouter (or any `pi-ai` `Model`) via `@earendil-works/pi-ai` `createModels()` + `openrouterProvider()`. |
| `3-scorers.ts` | Scorers | `exactMatch`, `contains`, `keywords` — normalizes number words ("Three" → "3") before comparing. |
| `4-runner.ts` | Runner | Loops over cases, scores each, tracks whether the model fell for the trap answer. |
| `5-index.ts` | Output | Runs multiple models against the same dataset, prints side-by-side comparison. |

```sh
npm run eval
```

### `agent/` — give a model a task and an environment

```
task → [Pi AgentSession + browser tools + context/guardrail extensions + verify] → result
```

| File | Part | What it does |
|---|---|---|
| `1-tools.ts` | Tool definitions | `createTools(session, hooks)` — defines 7 Playwright browser tools using Pi's `defineTool()` + `typebox`, bound to the harness's `BrowserSession`. |
| `2-model.ts` | Model runtime | `createModelRuntime()` & `resolveModel()` — uses Pi's `ModelRuntime` with `InMemoryCredentialStore`. Supports OpenRouter IDs (`openai/gpt-4o-mini`) and `provider:modelId` (`anthropic:claude-sonnet-4-6`). |
| `3-context.ts` | Context & resources | `createHarnessResourceLoader()`, `createSessionManager()`, `createSettingsManager()`, and `createContextTrimExtension()` via Pi's `context` hook. |
| `4-guardrails.ts` | Guardrails | Composable safety checks (`maxIterations`, `maxMessages`, `stopAfterUpvote`) exposed as a Pi `ExtensionFactory` (`createGuardrailsExtension`). |
| `5-loop.ts` | Agent loop | `runLoop()` — instantiates Pi's `createAgentSession({ noTools: "builtin", customTools })`, streams `AgentSessionEvent`s into a structured trace, and disposes cleanly. |
| `6-harness.ts` | The harness | `runHarness()` — owns the `BrowserSession` lifecycle, binds tools/guardrails/auto-login hooks, runs the Pi loop, verifies the result, and always closes the browser. |
| `7-index.ts` | Entrypoint | Runs the Hacker News upvote task with `runHarness()` and prints trace + verification output. |
| `browser.ts` | Environment | `BrowserSession` — one isolated Playwright browser page per harness run, managed entirely by the harness. |

```sh
npm run agent
```

---

## The harness owns the environment

```
runHarness()
  ├── session  = new BrowserSession()          ← harness opens the environment
  ├── tools    = createTools(session, hooks)   ← Pi defineTool() tools bound to this session
  ├── extensions = [contextTrim, guardrails]   ← Pi ExtensionFactory hooks
  ├── result   = await runLoop(...)            ← Pi createAgentSession() runs inside the environment
  ├── verify   = verifySuccessfulUpvote(...)   ← semantic check on the captured trace
  └── session.close()                          ← always, even on error
```

Tools don't manage the browser. Pi's built-in coding tools (`read`, `bash`, `edit`, `write`) are disabled via `noTools: "builtin"`, and ambient `~/.pi/agent` discovery is disabled via `DefaultResourceLoader`, so the model only sees the exact tools and system prompt owned by this harness.

---

## Setup

```sh
cp .env.example .env
# add your OPENROUTER_API_KEY
npm install
npx playwright install chromium
npm run eval    # or
npm run agent
```

You can also override the agent model via the `MODEL` environment variable:

```sh
MODEL=openai/gpt-4o-mini npm run agent
# or use a native Pi provider directly (with ANTHROPIC_API_KEY set):
MODEL=anthropic:claude-sonnet-4-6 npm run agent
```

Get an OpenRouter key at [openrouter.ai](https://openrouter.ai).

---

## Sources

- Pi Coding Agent & SDK: [github.com/earendil-works/pi](https://github.com/earendil-works/pi) / [docs.pi.dev/latest/sdk](https://docs.pi.dev/latest/sdk)
- Mitchell Hashimoto, [My AI Adoption Journey](https://mitchellh.com/writing/my-ai-adoption-journey) (February 2026) — coined "harness engineering" in its current agentic meaning
- Anthropic, [Effective context engineering for AI agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) — context engineering as a core harness component
- EleutherAI, [lm-evaluation-harness](https://github.com/EleutherAI/lm-evaluation-harness) — the older eval harness meaning (2021)
