// oxlint-disable effecttsgo/node-builtin-import -- Tests create temporary global instructions files on disk.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { GLOBAL_INSTRUCTIONS_FILE_ENV } from "@t3tools/provider-core/server/runtimeInstructions";
import { describe, it } from "vite-plus/test";

import {
  buildCodexAdditionalContext,
  buildCodexGlobalInstructionsContext,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
} from "./CodexDeveloperInstructions.ts";

describe("buildCodexAdditionalContext", () => {
  describe.each([
    { model: "custom-model", modelName: "Custom 🦊 Model", reasoningEffort: "xhigh" },
  ])("with runtime $model", (runtime) => {
    it.each([{ browser: true, device: true }])(
      "keeps every entry within Codex's per-entry cap with tools %j",
      (availability) => {
        const context = buildCodexAdditionalContext(runtime, availability);

        for (const [key, entry] of Object.entries(context)) {
          // Codex counts ceil(UTF-8 bytes / 4) tokens, excluding keys and wrappers.
          const bytes = Buffer.byteLength(entry.value, "utf8");
          const limit = CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES;
          NodeAssert.ok(
            bytes <= limit,
            `${key}: ${bytes} UTF-8 bytes exceeds Codex's ${limit}-byte per-entry cap by ${bytes - limit} bytes; split the instructions into separate entries to avoid silent truncation`,
          );
        }
      },
    );
  });

  it("chunks global instructions separately and keeps t3_code_runtime within Codex's cap", () => {
    const previous = process.env[GLOBAL_INSTRUCTIONS_FILE_ENV];
    const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-codex-global-"));
    try {
      NodeAssert.equal(
        buildCodexGlobalInstructionsContext(NodePath.join(tempDir, "missing.md")),
        undefined,
      );

      const smallPath = NodePath.join(tempDir, "small.md");
      NodeFS.writeFileSync(smallPath, "Small global rule", "utf8");
      const small = buildCodexGlobalInstructionsContext(smallPath);
      NodeAssert.deepEqual(Object.keys(small ?? {}), ["t3_code_user_instructions_01"]);
      NodeAssert.equal(small?.t3_code_user_instructions_01?.kind, "application");

      const largePath = NodePath.join(tempDir, "large.md");
      const largeContent = Array.from(
        { length: 90 },
        (_, i) =>
          `## Rule ${i + 1}\n\nKeep 🦊 instructions consistent across providers ${"x".repeat(80)}.`,
      ).join("\n\n");
      NodeFS.writeFileSync(largePath, largeContent, "utf8");
      NodeAssert.ok(Buffer.byteLength(largeContent, "utf8") > 9_000);

      const chunked = buildCodexGlobalInstructionsContext(largePath);
      const keys = Object.keys(chunked ?? {});
      NodeAssert.ok(keys.length >= 3);
      NodeAssert.equal(keys[0], "t3_code_user_instructions_01");
      for (const [key, entry] of Object.entries(chunked ?? {})) {
        const bytes = Buffer.byteLength(entry.value, "utf8");
        NodeAssert.equal(entry.kind, "application");
        NodeAssert.ok(
          bytes <= CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
          `${key}: ${bytes} exceeds ${CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES}`,
        );
      }

      process.env[GLOBAL_INSTRUCTIONS_FILE_ENV] = largePath;
      const runtimeContext = buildCodexAdditionalContext(
        { model: "custom-model", modelName: "Custom 🦊 Model", reasoningEffort: "xhigh" },
        { browser: true, device: true },
      );
      const runtimeBytes = Buffer.byteLength(runtimeContext.t3_code_runtime?.value ?? "", "utf8");
      NodeAssert.ok(runtimeBytes <= CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES);
      NodeAssert.ok(
        !(runtimeContext.t3_code_runtime?.value ?? "").includes("<global_instructions"),
      );
    } finally {
      if (previous === undefined) delete process.env[GLOBAL_INSTRUCTIONS_FILE_ENV];
      else process.env[GLOBAL_INSTRUCTIONS_FILE_ENV] = previous;
      NodeFS.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
