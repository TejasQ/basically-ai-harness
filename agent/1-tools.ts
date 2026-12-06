import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { BrowserSession } from "./browser.js";

export type StorySummary = {
  rank: number;
  id: string;
  title: string;
  alreadyVoted: boolean;
};

export type ToolHooks = {
  onUpvoteSuccess?: (storyId: string) => void;
  onStoriesLoaded?: (stories: StorySummary[]) => void;
};

function textResult(text: string) {
  return {
    content: [{ type: "text" as const, text }],
    details: {},
  };
}

export function createTools(
  session: BrowserSession,
  hooks?: ToolHooks
): ToolDefinition[] {
  return [
    defineTool({
      name: "browser_navigate",
      label: "Browser Navigate",
      description: "Navigate the browser to a URL.",
      promptSnippet: "Navigate the browser to a URL",
      parameters: Type.Object({
        url: Type.String({ description: "The URL to navigate to." }),
      }),
      executionMode: "sequential",
      annotations: { openWorldHint: true },
      execute: async (_toolCallId, { url }) => textResult(await session.navigate(url)),
    }),

    defineTool({
      name: "browser_url",
      label: "Browser URL",
      description:
        "Get the URL of the current page. Use this to detect redirects (e.g. being sent to a login page).",
      promptSnippet: "Get the current browser URL",
      parameters: Type.Object({}),
      executionMode: "sequential",
      annotations: { readOnlyHint: true },
      execute: async () => textResult(await session.getUrl()),
    }),

    defineTool({
      name: "browser_get_text",
      label: "Browser Get Text",
      description: "Get the visible text content of the current page.",
      promptSnippet: "Read visible text from the current page",
      parameters: Type.Object({}),
      executionMode: "sequential",
      annotations: { readOnlyHint: true },
      execute: async () => textResult(await session.getText()),
    }),

    defineTool({
      name: "browser_fill",
      label: "Browser Fill",
      description: "Fill in an input field on the current page.",
      promptSnippet: "Fill an input field by CSS selector",
      parameters: Type.Object({
        selector: Type.String({
          description: 'CSS selector for the input, e.g. "input[name=\'acct\']"',
        }),
        value: Type.String({ description: "The value to type into the field." }),
      }),
      executionMode: "sequential",
      annotations: { openWorldHint: true },
      execute: async (_toolCallId, { selector, value }) =>
        textResult(await session.fill(selector, value)),
    }),

    defineTool({
      name: "browser_click",
      label: "Browser Click",
      description:
        "Click an element on the current page. Also waits for any navigation that results from the click.",
      promptSnippet: "Click an element by CSS selector",
      parameters: Type.Object({
        selector: Type.String({
          description: 'CSS selector, e.g. "input[type=\'submit\']"',
        }),
      }),
      executionMode: "sequential",
      annotations: { openWorldHint: true },
      execute: async (_toolCallId, { selector }) => {
        const result = await session.click(selector);
        // Check if this was a successful upvote click
        if (
          hooks?.onUpvoteSuccess &&
          /up_/.test(JSON.stringify(selector)) &&
          /news\.ycombinator\.com\/(news)?$/.test(result)
        ) {
          const match = selector.match(/up_(\d+)/);
          if (match) {
            hooks.onUpvoteSuccess(match[1]);
          }
        }
        return textResult(result);
      },
    }),

    defineTool({
      name: "browser_get_stories",
      label: "Browser Get Stories",
      description:
        "Get a structured list of Hacker News stories on the current page — rank, story ID, title, and whether you've already voted. Use this instead of browser_get_text to accurately identify which story to upvote.",
      promptSnippet: "List Hacker News front-page stories with IDs and vote status",
      parameters: Type.Object({}),
      executionMode: "sequential",
      annotations: { readOnlyHint: true },
      execute: async () => {
        const result = await session.getStories();
        if (hooks?.onStoriesLoaded) {
          try {
            const stories = JSON.parse(result) as StorySummary[];
            hooks.onStoriesLoaded(stories);
          } catch {}
        }
        return textResult(result);
      },
    }),

    defineTool({
      name: "browser_has_class",
      label: "Browser Has Class",
      description:
        "Check whether the first element matching a selector has a specific CSS class. Use this to verify upvote state: check if a[id='up_12345'] has class 'nosee' before and after clicking.",
      promptSnippet: "Check whether an element has a specific CSS class",
      parameters: Type.Object({
        selector: Type.String({
          description: "CSS selector for the element to check.",
        }),
        className: Type.String({
          description: "The CSS class name to look for.",
        }),
      }),
      executionMode: "sequential",
      annotations: { readOnlyHint: true },
      execute: async (_toolCallId, { selector, className }) =>
        textResult(await session.hasClass(selector, className)),
    }),
  ];
}
