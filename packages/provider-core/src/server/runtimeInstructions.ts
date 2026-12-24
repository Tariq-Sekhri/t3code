// oxlint-disable-next-line effecttsgo/node-builtin-import -- Runtime instruction builders run synchronously across adapters outside Effect.
import * as NodeFS from "node:fs";
import type { AgentFeedbackMode } from "@t3tools/contracts/settings";

import type { ProviderAdapterRuntimePolicy } from "./ProviderAdapter.ts";

/** Fork: path to a global Markdown instructions file appended for every provider; unset by default so upstream tests keep exact text. */
export const GLOBAL_INSTRUCTIONS_FILE_ENV = "T3CODE_GLOBAL_INSTRUCTIONS_FILE";

/** Omit feedback instructions when the tool is disabled. */
export const AGENT_FEEDBACK_INSTRUCTIONS = {
  off: "",
  "on-request": "Use `t3_feedback` only when the user asks you to send T3 feedback.",
  auto: "`t3_feedback` reports are wanted and cheap. Send one, then continue, when a T3 tool or `t3` command fails or gives a wrong result, the user corrects how you use T3 Code, or a T3 capability you looked for is missing. Once per problem; also when the user asks. Only about T3 Code, never the user's code or other tools.",
} satisfies Record<AgentFeedbackMode, string>;

/** Session-invariant; harnesses with a native system-prompt append can carry it once per session. */
export const PULL_REQUEST_LINKING_INSTRUCTIONS = `<pull_request_linking>
Link each PR you create, take over, or push to: link_pull_request, or link_pull_requests for several, full URL, every stack layer, as your next call. Host tools don't link for you. If linking fails, say so. Skip PRs you only read or review and PRs named only as background. Call watch_pull_request when asked to monitor or babysit, or when work you were asked to do, such as a merge, still waits on checks or reviews, even after an earlier unwatch. Finish any needed branch update and push first, then watch and end your turn. Otherwise act now or hand back. Delegated children never watch, even if the brief says babysit. After PR work, a child's last line is: PR <full URL>, head <SHA>, checks and reviews <state>. Links and watches persist across pushes. For PR waits, no sleep, loops, gh --watch, Monitor or ScheduleWakeup. Before handback, call unwatch_pull_request on any PR you watch. When pull_request_* tools are listed, use them, ci_logs and ci_rerun for PRs and checks, not forge CLIs, unless the user asks. pull_request_create links for you.
If available, call link_issue for each issue you take on or file, even via CLI; skip issues you only read.
</pull_request_linking>`;

/** Omit model and effort when the harness can change them without resending this text. */
export function buildRuntimeInstructions(runtime: {
  readonly harness: string;
  readonly agentFeedback?: AgentFeedbackMode;
  readonly model?: string | undefined;
  readonly modelName?: string | undefined;
  readonly reasoningEffort?: string | undefined;
  /** False when the session's system prompt already carries the linking instructions. */
  readonly pullRequestLinking?: boolean;
  /** False when the adapter delivers global instructions separately (e.g. chunked for Codex). */
  readonly globalInstructions?: boolean;
  /** Adds the folder list of a multi-folder thread. */
  readonly runtimePolicy?: Pick<ProviderAdapterRuntimePolicy, "cwd" | "workspace"> | undefined;
}): string {
  const harness = toSingleLine(runtime.harness);
  const model = toSingleLine(runtime.model ?? "");
  const modelName = toSingleLine(runtime.modelName ?? "");
  const effort = toSingleLine(runtime.reasoningEffort ?? "");
  const modelLabel =
    modelName && modelName !== model ? `${modelName} (model slug: ${model})` : model;
  const modelInfo = model && !isUnnamedSetting(model) ? `, as ${modelLabel}` : "";
  const effortInfo = effort && !isUnnamedSetting(effort) ? ` with ${effort} reasoning effort` : "";
  const runtimeInfo = `<runtime_info>In case you're asked: you are running in T3 Code through the ${harness} harness${modelInfo}${effortInfo}. No need to mention this otherwise. You can embed images, video, and audio using Markdown image syntax with absolute file paths. Link every other file you cite or produce by its absolute path, as in [http.ts:42](/abs/path/http.ts:42), so the user can open it in T3 Code's files viewer.</runtime_info>`;
  const feedbackLine = AGENT_FEEDBACK_INSTRUCTIONS[runtime.agentFeedback ?? "off"];
  const feedback = feedbackLine ? `\n${feedbackLine}` : "";
  const workspace =
    runtime.runtimePolicy === undefined ? "" : buildWorkspaceInstructions(runtime.runtimePolicy);
  const globalInstructions = runtime.globalInstructions === false ? "" : buildGlobalInstructions();
  const linked =
    runtime.pullRequestLinking === false
      ? runtimeInfo
      : `${runtimeInfo}\n\n${PULL_REQUEST_LINKING_INSTRUCTIONS}`;
  return [
    linked + feedback,
    ...(workspace === "" ? [] : [workspace]),
    ...(globalInstructions === "" ? [] : [globalInstructions]),
  ].join("\n\n");
}

const isUnnamedSetting = (value: string) => /^(auto|default)$/i.test(value);

function toSingleLine(value: string): string {
  return value.replaceAll(/\s+/g, " ").trim();
}

const textEncoder = new TextEncoder();

const byteLength = (value: string) => textEncoder.encode(value).length;

function readGlobalInstructionsFile(
  filePath?: string,
): { readonly path: string; readonly content: string } | undefined {
  const rawPath = (filePath ?? process.env[GLOBAL_INSTRUCTIONS_FILE_ENV])?.trim() ?? "";
  if (rawPath === "") return undefined;
  try {
    const raw = NodeFS.readFileSync(rawPath, "utf8");
    const content = raw
      .replace(/^\uFEFF/, "")
      .replaceAll(/\r\n?/g, "\n")
      .trim();
    return content === "" ? undefined : { path: rawPath, content };
  } catch {
    return undefined;
  }
}

function formatGlobalInstructionsTag(
  safePath: string,
  content: string,
  part?: { readonly index: number; readonly total: number },
): string {
  const partAttr = part === undefined ? "" : ` part="${part.index}/${part.total}"`;
  return `<global_instructions path="${safePath}"${partAttr}>\n${content}\n</global_instructions>`;
}

function buildGlobalInstructions(filePath?: string): string {
  const loaded = readGlobalInstructionsFile(filePath);
  if (loaded === undefined) return "";
  const safePath = toSingleLine(loaded.path).replaceAll('"', "'");
  return formatGlobalInstructionsTag(safePath, loaded.content);
}

function splitUtf8Chunks(text: string, maxBytes: number): ReadonlyArray<string> {
  const chunks: Array<string> = [];
  let remaining = text;
  while (remaining.length > 0) {
    let usedBytes = 0;
    let fitChars = 0;
    for (const ch of remaining) {
      const chBytes = byteLength(ch);
      if (usedBytes + chBytes > maxBytes) break;
      usedBytes += chBytes;
      fitChars += ch.length;
    }
    if (fitChars === 0) {
      const first = Array.from(remaining)[0] ?? remaining.slice(0, 1);
      chunks.push(first);
      remaining = remaining.slice(first.length);
      continue;
    }
    if (fitChars >= remaining.length) {
      chunks.push(remaining);
      break;
    }
    const window = remaining.slice(0, fitChars);
    const minBreak = Math.max(1, Math.floor(window.length / 2));
    const doubleNewline = window.lastIndexOf("\n\n");
    const singleNewline = window.lastIndexOf("\n");
    let splitAt = fitChars;
    let skip = 0;
    if (doubleNewline >= minBreak) {
      splitAt = doubleNewline;
      skip = 2;
    } else if (singleNewline >= minBreak) {
      splitAt = singleNewline;
      skip = 1;
    }
    chunks.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt + skip);
  }
  return chunks;
}

/** Splits the global instructions file into tagged UTF-8 chunks bounded by `maxBytes`. */
export function buildGlobalInstructionsChunks(
  maxBytes: number,
  filePath?: string,
): ReadonlyArray<string> {
  const loaded = readGlobalInstructionsFile(filePath);
  if (loaded === undefined) return [];
  const safePath = toSingleLine(loaded.path).replaceAll('"', "'");
  const single = formatGlobalInstructionsTag(safePath, loaded.content);
  if (byteLength(single) <= maxBytes) return [single];
  const overhead = byteLength(
    formatGlobalInstructionsTag(safePath, "", { index: 999999, total: 999999 }),
  );
  const chunkBudget = maxBytes - overhead;
  if (chunkBudget < 16) return splitUtf8Chunks(single, maxBytes);
  const parts = splitUtf8Chunks(loaded.content, chunkBudget);
  return parts.map((part, index) =>
    formatGlobalInstructionsTag(safePath, part, { index: index + 1, total: parts.length }),
  );
}

// Codex truncates context entries over 4,000 bytes, and this block is sent as its own entry.
const WORKSPACE_INSTRUCTIONS_MAX_BYTES = 3_600;
const FOLDER_NAME_MAX_LENGTH = 64;
// Control characters and Unicode line separators would let a name or path add lines.
const LINE_BREAKING = /[\p{Cc}\p{Zl}\p{Zp}]/gu;

/** Names come from users and disk; keep each one a short label that cannot close the block. */
function folderLabel(name: string): string {
  const label = Array.from(
    name.replaceAll(LINE_BREAKING, " ").replaceAll(/[<>`]/g, " ").replaceAll(/\s+/g, " ").trim(),
  );
  if (label.length === 0) return "folder";
  return label.length > FOLDER_NAME_MAX_LENGTH
    ? `${label.slice(0, FOLDER_NAME_MAX_LENGTH - 1).join("")}…`
    : label.join("");
}

const folderPath = (value: string) =>
  value.replaceAll(LINE_BREAKING, "?").replaceAll("<", "‹").replaceAll(">", "›");

/** Lists a multi-folder thread's folders. Empty for single-folder threads, so their text is unchanged. */
export function buildWorkspaceInstructions(
  runtimePolicy: Pick<ProviderAdapterRuntimePolicy, "cwd" | "workspace">,
): string {
  const workspace = runtimePolicy.workspace;
  if (workspace === undefined || workspace.folders.length === 0) return "";
  const head = [
    "<workspace_folders>",
    "This project spans several folders. Each Git repository has its own history and branches: run Git commands inside the repository you change, and commit each one separately.",
    ...(runtimePolicy.cwd === null
      ? []
      : [`- Your working directory: ${folderPath(runtimePolicy.cwd)}`]),
  ];
  const tail = ["</workspace_folders>"];
  const entries = workspace.folders.map(
    (folder) =>
      `- ${folderLabel(folder.name)} (${folder.isGitRepository ? "Git repository" : "folder"}): ${folderPath(folder.path)}`,
  );
  // Reserve room for the line that counts folders left out.
  let budget = WORKSPACE_INSTRUCTIONS_MAX_BYTES - byteLength([...head, ...tail].join("\n")) - 32;
  const shown: Array<string> = [];
  for (const entry of entries) {
    budget -= byteLength(entry) + 1;
    if (budget < 0) break;
    shown.push(entry);
  }
  const hidden = entries.length - shown.length;
  return [...head, ...shown, ...(hidden > 0 ? [`- Not listed: ${hidden} more`] : []), ...tail].join(
    "\n",
  );
}
