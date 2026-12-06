import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
  DefaultResourceLoader,
  getAgentDir,
  SessionManager,
  SettingsManager,
  type ExtensionFactory,
  type InlineExtension,
} from "@earendil-works/pi-coding-agent";

export const SYSTEM_PROMPT = `
You are a helpful assistant with access to tools.
Use tools whenever they help you give a more accurate answer.
When you have enough information, respond directly and concisely.
`.trim();

export const MAX_CONTEXT_MESSAGES = 20;

// Trim older messages via Pi's `context` extension hook to prevent context rot.
// Keeps the first user message (the original task) and the most recent messages,
// while avoiding splitting a tool-call/tool-result pair at the slice boundary.
export function createContextTrimExtension(
  maxMessages: number = MAX_CONTEXT_MESSAGES,
  onTrim?: () => void
): ExtensionFactory {
  return (pi) => {
    pi.on("context", (event) => {
      if (event.messages.length <= maxMessages) {
        return undefined;
      }

      const first = event.messages[0];
      let sliceStart = event.messages.length - (maxMessages - 1);

      // Don't start the retained window on an orphaned toolResult message
      while (
        sliceStart < event.messages.length &&
        event.messages[sliceStart]?.role === "toolResult"
      ) {
        sliceStart++;
      }

      const trimmed: AgentMessage[] = [
        first,
        ...event.messages.slice(sliceStart),
      ];

      onTrim?.();
      return { messages: trimmed };
    });
  };
}

export type HarnessResourceLoaderOptions = {
  cwd?: string;
  systemPrompt?: string;
  extensionFactories?: InlineExtension[];
  settingsManager?: SettingsManager;
};

// Build an isolated Pi ResourceLoader:
// disables ambient ~/.pi/agent & project discovery so only the harness's
// explicit system prompt and inline extensions are loaded.
export async function createHarnessResourceLoader(
  options: HarnessResourceLoaderOptions = {}
): Promise<DefaultResourceLoader> {
  const cwd = options.cwd ?? process.cwd();
  const systemPrompt = options.systemPrompt ?? SYSTEM_PROMPT;
  const settingsManager = options.settingsManager ?? createSettingsManager();

  const loader = new DefaultResourceLoader({
    cwd,
    agentDir: getAgentDir(),
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    systemPromptOverride: () => systemPrompt,
    appendSystemPromptOverride: () => [],
    extensionFactories: options.extensionFactories ?? [],
  });

  await loader.reload();
  return loader;
}

export function createSessionManager(cwd: string = process.cwd()): SessionManager {
  return SessionManager.inMemory(cwd);
}

export function createSettingsManager(): SettingsManager {
  return SettingsManager.inMemory({
    compaction: { enabled: false },
    retry: { enabled: true, maxRetries: 2 },
  });
}
