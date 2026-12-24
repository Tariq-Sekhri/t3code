import { afterEach, assert, describe, it, vi } from "@effect/vitest";

import { CLAUDE_OMIT_DEFAULT_PROMPT_ENV, claudeSystemPrompt } from "./ClaudeSystemPrompt.ts";

describe("claudeSystemPrompt", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("replaces Claude Code's built-in prompt only when the flag is on", () => {
    const preset = { type: "preset", preset: "claude_code", append: "T3 rules" } as const;
    vi.stubEnv(CLAUDE_OMIT_DEFAULT_PROMPT_ENV, undefined);
    assert.deepEqual(claudeSystemPrompt("T3 rules"), preset);
    vi.stubEnv(CLAUDE_OMIT_DEFAULT_PROMPT_ENV, "false");
    assert.deepEqual(claudeSystemPrompt("T3 rules"), preset);
    vi.stubEnv(CLAUDE_OMIT_DEFAULT_PROMPT_ENV, "true");
    assert.equal(claudeSystemPrompt("T3 rules"), "T3 rules");
  });
});
