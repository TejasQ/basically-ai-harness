import "dotenv/config";
import {
  InMemoryCredentialStore,
  type Api,
  type Model,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

// Create an isolated Pi ModelRuntime backed by environment variables
// (e.g. OPENROUTER_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY)
// without reading or mutating ~/.pi/agent files.
export async function createModelRuntime(): Promise<ModelRuntime> {
  return ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
  });
}

// Resolve a model string or pi-ai Model against the runtime.
// Supports:
//   - Direct pi-ai Model objects (e.g. from native providers or fauxProvider in tests)
//   - "provider:modelId" syntax when provider is registered (e.g. "anthropic:claude-sonnet-4-6")
//   - Any OpenRouter model ID (e.g. "openai/gpt-4o-mini", "openai/gpt-3.5-turbo-0613")
export function resolveModel(
  model: string | Model<Api>,
  runtime: ModelRuntime
): Model<Api> {
  if (typeof model !== "string") {
    return model;
  }

  // Check explicit "provider:modelId" prefix (ignore OpenRouter suffixes like ":free")
  const colonIdx = model.indexOf(":");
  if (colonIdx > 0) {
    const maybeProvider = model.slice(0, colonIdx);
    const maybeModelId = model.slice(colonIdx + 1);
    if (runtime.getProvider(maybeProvider)) {
      const found = runtime.getModel(maybeProvider, maybeModelId);
      if (found) return found;
    }
  }

  // Default to OpenRouter: use Pi's built-in catalog when available,
  // or construct an OpenAI-compatible OpenRouter model definition for any ID.
  const catalogModel = runtime.getModel("openrouter", model);
  if (catalogModel) {
    return catalogModel;
  }

  return {
    id: model,
    name: model,
    api: "openai-completions",
    provider: "openrouter",
    baseUrl: OPENROUTER_BASE_URL,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 4096,
  };
}
