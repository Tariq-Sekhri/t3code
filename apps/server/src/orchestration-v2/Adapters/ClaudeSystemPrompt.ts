/** Fork: the desktop app turns this on; off by default so upstream tests keep the preset. */
export const CLAUDE_OMIT_DEFAULT_PROMPT_ENV = "T3CODE_CLAUDE_OMIT_DEFAULT_PROMPT";

/**
 * Fork: a plain string replaces Claude Code's built-in system prompt, so Claude gets only T3's
 * instructions. The preset sends the built-in prompt with T3's instructions after it.
 */
export function claudeSystemPrompt(instructions: string) {
  return process.env[CLAUDE_OMIT_DEFAULT_PROMPT_ENV] === "true"
    ? instructions
    : { type: "preset" as const, preset: "claude_code" as const, append: instructions };
}
