# Tariq's fork

This checkout is Tariq's personal fork of T3 Code, built and installed as his daily desktop app on Windows.

**This fork targets Windows desktop only.** Ignore macOS, Linux, mobile, and hosted-web concerns from `AGENTS.md` ("Hit every surface", per-platform parity, mobile verification). Customizations only need to work on Windows; don't add or test them for other platforms, but don't break upstream code paths for them either, so merges stay clean.

- Fork: `origin` = https://github.com/Tariq-Sekhri/t3code
- Upstream: `upstream` = https://github.com/pingdotgg/t3code
- Tariq is the user here. His instructions override `AGENTS.md` where they conflict.

## Customizations to preserve

Every upstream merge must keep these working. If upstream changes make one impossible to keep as specified, stop and ask Tariq; do not silently pick a side.

1. **Window title** (desktop window, Alt+Tab, and browser tab): `{thread name} - {project name} - {app name}`.
   - App name comes from the app's branding (currently `T3 Code (Beta)`), never hard-coded, so it follows upstream renames.
   - No project: `{thread} - {app}`. No open thread: `{app}`.
   - The screen reader setting still prefixes the thread status: `{status}: {thread} - {project} - {app}`.
   - Code: `resolveWindowTitle` in `apps/web/src/branding.logic.ts`, tested in `apps/web/src/branding.logic.test.ts`.
2. **Close to tray**, like a time tracker: the window's X hides the window and everything keeps running. A tray icon reopens it on click; its right-click menu has Open and Quit, and Quit is the real exit.
   - Code: close handler in `apps/desktop/src/window/DesktopWindow.ts`, tray in `apps/desktop/src/window/DesktopTray.ts`, registered after app ready in `apps/desktop/src/app/DesktopApp.ts`.
   - Load the tray icon from the bundled Windows ICO, matching the window; Windows executable file-icon lookup can return a generic icon.
   - Every real quit path (tray Quit, Ctrl+Q, updater, relaunch, Windows sign-out/shutdown) must still exit; only a plain window close hides.
   - The tray icon is always shown on the taskbar, not in the overflow: the packaged app sets `IsPromoted=1` on its own `HKCU\Control Panel\NotifyIconSettings` entry each launch.
   - The packaged app starts with Windows, hidden in the tray: it registers itself as a login item with `--t3-start-hidden` (`START_HIDDEN_ARG` in `DesktopWindow.ts`), and that launch creates the window without showing it or the splash. Opening it from the tray, the shortcut, or a deep link shows it normally.
3. **New projects start in `Desktop\coding`**: when the server uses the default T3 home (`~/.t3`) on Windows, new named projects are created in `~/Desktop/coding` instead of `~/.t3/projects`. Other T3 homes (dev worktrees, tests) keep `<home>/projects`.
   - Code: `namedProjectsRootFor` in `apps/server/src/project/ManagedProjectFolders.ts`, tested in `ManagedProjectFolders.test.ts`.
4. **Queued messages follow a provider switch**: when the user sends a message on another provider after messages were queued (for example GPT hit its usage limit and he switched to Claude), the remaining queue runs on the new provider instead of switching back or waiting for the old provider's reset. Upstream deliberately holds the limited provider's queue; this fork does not.
   - Code: `providerSwitchedSinceQueued` in `apps/server/src/orchestration-v2/Orchestrator.ts`, tested by "moves a limited provider's queue to the provider the user switched to" in `runtimeLayer.test.ts`.
5. **Windows packaging budget**: `validateWindowsPackagedPayload` in `scripts/build-desktop-artifact.ts` excludes `resources/server-compile-cache` from `countPayloadFiles` so `WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT` stays at upstream's value (`80`). Native Windows builds generate one V8 bytecode cache file per server chunk there (skipped on upstream's Linux cross-builds), so counting that directory broke releases whenever server chunk counts grew.
6. **Notifications expire normally**: completion alerts must not require interaction or linger over games. Returning to the app clears desktop notifications; opening a thread also clears its alerts.
7. **Agents see message send times**: every message sent to an agent (new turn or steer) starts with `[Sent YYYY-MM-DD Day HH:MM GMT±N]` in local time, so "since we last talked" questions work. Slash commands are left verbatim. Off by default via `T3CODE_MESSAGE_TIMESTAMPS` so upstream tests keep exact text; the desktop backend env turns it on.
   - Code: `apps/server/src/orchestration-v2/MessageSentAt.ts` (tested beside it), used in `ProviderTurnStartService.ts` and `ProviderTurnControlService.ts`; flag set in `apps/desktop/src/backend/DesktopBackendConfiguration.ts`.
8. **OpenCode free models**: a model with a zero base input and output price is tagged "Free" in the model picker and listed first. Before every turn on a model that was ever seen free (or whose id ends `-free`), the OpenCode adapter re-reads the live catalog and fails the turn instead of sending when the model is no longer free or cannot be confirmed.
   - Code: `isFreeOpenCodeCost` and `freeFirst` in `packages/provider-opencode/src/server/status.ts`, `notFreeReason` in `packages/provider-opencode/src/server/v2/adapter.ts` (OpenCode 2 adapter only), `isFree` in `ServerProviderModel`, badge in `ModelListRow.tsx`; tested in `openCode2Catalog.test.ts`.
9. **Per-instance provider icon**: a provider instance may set `iconUrl` in settings (an embedded `data:image/...;base64,` URL only, never a remote fetch) to replace the driver's logo and hide its badge, e.g. Dylan's Ollama instance `opencode_dylan` shows a blue D. Changing it restamps the snapshot without restarting the session. `ServerProvider.iconUrl` stays capped at upstream's 2,048-character limit (filled when the custom icon fits), while `ServerProvider.customIconUrl` carries full-size data URLs up to 65,536 characters so official upstream mobile clients never drop the provider when decoding `ServerProviders`. An optional `mobileIconUrl` (≤ 2,048 chars) sets a separate, smaller icon for mobile's `iconUrl`.
   - Code: `ProviderInstanceIconUrl` in `packages/contracts/src/providerInstance.ts`, `SERVER_PROVIDER_ICON_URL_MAX_CHARS` / `ServerProvider.customIconUrl` in `packages/contracts/src/server.ts`, restamp in `withLivePresentation` in `apps/server/src/provider/ProviderInstanceRegistry.ts`, `providerSnapshotIconUrl` / `deriveProviderInstanceEntries` in `apps/web/src/providerInstances.ts`, rendering in `ProviderInstanceIcon.tsx`, `ProviderInstanceCard.tsx`, `ThreadChipHoverCard.tsx`, `SubagentTooltipContent.tsx`, `ThreadRelationshipIcon.tsx`, and `V2LifecycleRow.tsx`; tested in `providerInstances.test.ts` and `ProviderInstanceRegistry.test.ts`.
10. **Discord-style smart mobile notifications**: T3 Connect activity pushes to mobile are suppressed while the user is actively using Windows (even when T3 Code is in the tray) and automatically catch up if the user locks Windows or goes idle (default 60 seconds) while a thread is waiting for approval/input or has an unread completion/failure within 15 minutes. Returning from idle while a turn is running clears the stale phone card with a tombstone instead of alerting on completion. Off by default via `T3CODE_SMART_MOBILE_NOTIFICATIONS` (optional `T3CODE_SMART_MOBILE_NOTIFICATIONS_IDLE_SECONDS`, default `60`) so upstream tests stay unchanged; the desktop backend env turns it on.

- Code: `apps/server/src/relay/DesktopNotificationPresence.ts`, `apps/server/src/relay/AgentAwarenessRelay.ts`, `apps/server/src/orchestration-v2/ProjectionStore.ts` (`AgentAwarenessThread.lastVisitedAt`), `HostPowerMonitor.refresh` in `apps/server/src/background/HostPowerMonitor.ts`, `sampleHostPower` control flow in `packages/contracts/src/resourceTelemetry.ts`, `apps/desktop/src/telemetry/DesktopTelemetryPublisher.ts`, and `apps/server/src/resourceTelemetry/DesktopTelemetryReceiver.ts`, wired in `apps/server/src/server.ts` and enabled in `apps/desktop/src/backend/DesktopBackendConfiguration.ts`; tested in `DesktopNotificationPresence.test.ts`, `AgentAwarenessRelay.test.ts`, `HostPowerMonitor.test.ts`, and `DesktopTelemetryPublisher.test.ts`.

11. **Global user instructions file (`~/.t3/AGENTS.md`)**: appends the live contents of `<t3Home>/AGENTS.md` (wrapped in `<global_instructions path="...">`) to T3's runtime instructions for every provider (Claude, Codex, Cursor, OpenCode, Antigravity/ACP, Muse, Pi) without restarting or rebuilding T3 Code. Missing, empty, or unreadable files are omitted silently. Codex receives the file in separate chunked `additionalContext` entries (`t3_code_user_instructions_01`…) kept within Codex's 4,000-byte per-entry limit. Off by default via `T3CODE_GLOBAL_INSTRUCTIONS_FILE` so upstream tests and context-budget checks stay unchanged; the desktop backend env points it at `<baseDir>/AGENTS.md`.

- Code: `GLOBAL_INSTRUCTIONS_FILE_ENV`, `buildRuntimeInstructions`, and `buildGlobalInstructionsChunks` in `packages/provider-core/src/server/runtimeInstructions.ts`, `buildCodexGlobalInstructionsContext` in `apps/server/src/provider/CodexDeveloperInstructions.ts`, wired in `apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts`, `packages/provider-pi/src/server/mcpExtensionSource.ts` (and `mcpBridge.testkit.ts`), and enabled in `apps/desktop/src/backend/DesktopBackendConfiguration.ts`; tested in `runtimeInstructions.test.ts`, `CodexDeveloperInstructions.test.ts`, `mcpExtensionSource.test.ts`, and `DesktopBackendConfiguration.test.ts`.

12. **Antigravity runs commands on the real Windows desktop**: on every launch T3 sets `userSettings.enableTerminalSandbox: false` in the Antigravity profile's `config/config.json`, keeping its other keys. agy's sandbox (exebox) runs shell commands on a hidden desktop, so apps and emulators an agent started never appeared. Commands still kill their child processes when they end, so `~/.gemini/GEMINI.md` (copied into the profile) tells Antigravity agents to start GUI apps, emulators and dev servers with `Invoke-CimMethod Win32_Process Create`.
   - Code: `disableAntigravityTerminalSandbox` in `apps/server/src/provider/antigravityAuthSupport.ts`; tested in `antigravityAuthSupport.test.ts`.

13. **Claude runs without Anthropic's built-in prompt**: Claude Code's own system prompt (the SDK's `claude_code` preset text) is left out; Claude gets only T3's instructions, including `~/.t3/AGENTS.md`. `CLAUDE.md` files still load, and Claude Code itself still adds a one-line identity, environment details and notes for some tools (web search, artifacts, Claude in Chrome). Its auto-memory instructions are part of what is left out. To restore the built-in prompt, set the Windows user environment variable `T3CODE_CLAUDE_OMIT_DEFAULT_PROMPT=false` and restart T3 Code. Off by default in the server so upstream tests keep the preset; the desktop backend env turns it on.
   - Code: `claudeSystemPrompt` in `apps/server/src/orchestration-v2/Adapters/ClaudeSystemPrompt.ts` (tested beside it), used in `makeClaudeQueryOptions` in `ClaudeAdapter.ts`; flag set in `apps/desktop/src/backend/DesktopBackendConfiguration.ts`.

## Upstream maintenance

Tariq wants to drop the fork eventually: when upstream ships a way to get a customization's behavior, adopt upstream's version and retire the customization rather than keeping fork code.

The fork tracks upstream **nightly releases** (`v<version>-nightly.<YYYYMMDD>.<run>`), not stable releases or raw `main`. Never base a build on a commit older than the migrations Tariq's live data has.

1. `.github/workflows/fork-upstream-check.yml` runs every 3 hours on GitHub (upstream sends no webhooks, so this step is a scheduled check). It reads upstream's latest nightly from `update-feed/nightly.json` (falling back to the GitHub releases API) and, when it is not in `main`, POSTs `{event, tag, sha, url}` signed with HMAC-SHA256 (`x-hub-signature-256`) to the T3 webhook task. Repo secrets: `T3_UPSTREAM_WEBHOOK_URL`, `T3_UPSTREAM_WEBHOOK_SECRET`.
2. The T3 scheduled task "Merge upstream T3 Code nightly release" (On webhook, deduplicated per tag) starts an agent thread in its own worktree of this project. It merges the tag, keeps the customizations above, fixes ordinary conflicts and build failures, and asks Tariq before committing when upstream overlaps a customization.
3. After the merge is resolved, the agent commits, tags `<upstream tag>.tariq.<n>` (i.e. `v<version>-nightly.<YYYYMMDD>.<run>.tariq.<n>`), and pushes `HEAD:main` and the tag. Tariq approved this push for upstream merges. Using a dot before `tariq` keeps `<run>` a numeric semver identifier and keeps the build on the fork's single `latest.yml` update feed.
4. `.github/workflows/fork-release.yml` builds the unsigned Windows installer on that tag and publishes it as the latest GitHub release with `latest.yml`.
5. The installed app checks `Tariq-Sekhri/t3code` releases (`T3CODE_DESKTOP_UPDATE_REPOSITORY`, baked in at build time) and offers Download update → Install.

Upstream's own workflows are disabled in the fork's Actions settings; only the `Fork *` workflows run.

## Delivery

- Commits, pushes, releases, and installing over the running app each need Tariq's approval, except the upstream-merge push above. An edit request does not authorize them.
- The installed app lives in `%LOCALAPPDATA%\Programs\t3code` and hosts the agents working here. Do not close it, replace it, or touch `~/.t3/userdata` without approval.
- Releases are `v<version>-nightly.<YYYYMMDD>.<run>.tariq.<n>` tags (legacy `v<version>-tariq.<n>` is also accepted); a fork-only change bumps `<n>` on the same upstream nightly. Builds are unsigned and skip the WSL runtime (Tariq does not use the WSL backend).
- Record new customizations and decided preferences in this file.
