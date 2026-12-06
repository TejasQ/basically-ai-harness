// ─────────────────────────────────────────────
// PART 2: The model (powered by @earendil-works/pi-ai)
//
// One function. Takes a prompt, returns a string.
// The harness doesn't care what's inside —
// swap the model string (or pass any pi-ai Model)
// to test a different one.
// ─────────────────────────────────────────────

import "dotenv/config";
import {
  contentText,
  createModels,
  type Api,
  type Model,
  type Models,
} from "@earendil-works/pi-ai";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

// Build a Pi AI Models collection with the OpenRouter provider.
// Auth is resolved automatically from OPENROUTER_API_KEY.
export function createEvalModels(): Models {
  const models = createModels();
  models.setProvider(openrouterProvider());
  return models;
}

export const evalModels = createEvalModels();

// Resolve an OpenRouter model ID against Pi's built-in catalog,
// falling back to a generic OpenAI-compatible OpenRouter model definition
// so any OpenRouter model string (including :free or legacy IDs) works.
export function resolveEvalModel(
  model: string | Model<Api>,
  models: Models = evalModels
): Model<Api> {
  if (typeof model !== "string") {
    return model;
  }

  const catalogModel = models.getModel("openrouter", model);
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

export async function callModel(
  model: string | Model<Api>,
  prompt: string,
  models: Models = evalModels
): Promise<string> {
  const resolvedModel = resolveEvalModel(model, models);
  const response = await models.completeSimple(
    resolvedModel,
    {
      systemPrompt:
        "Answer as briefly as possible. One word or number if you can. No punctuation.",
      messages: [
        {
          role: "user",
          content: prompt,
          timestamp: Date.now(),
        },
      ],
    },
    { maxTokens: 64 }
  );

  if (response.stopReason === "error") {
    throw new Error(
      response.errorMessage ?? `Model call failed for ${resolvedModel.id}`
    );
  }

  return contentText(response.content).trim();
}
