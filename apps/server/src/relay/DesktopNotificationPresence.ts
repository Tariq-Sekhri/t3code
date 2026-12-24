import type { BackgroundPolicySnapshot, HostPowerSnapshot } from "@t3tools/contracts/background";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { AgentAwarenessThread } from "../orchestration-v2/ProjectionStore.ts";

export const DEFAULT_SMART_MOBILE_NOTIFICATIONS_IDLE_SECONDS = 60;
export const UNREAD_TERMINAL_CATCHUP_TTL_MS = 15 * 60 * 1_000;

const smartMobileNotificationsEnabledConfig = Config.Boolean(
  "T3CODE_SMART_MOBILE_NOTIFICATIONS",
).pipe(Config.withDefault(false));

const smartMobileNotificationsIdleSecondsConfig = Config.Number(
  "T3CODE_SMART_MOBILE_NOTIFICATIONS_IDLE_SECONDS",
).pipe(Config.withDefault(DEFAULT_SMART_MOBILE_NOTIFICATIONS_IDLE_SECONDS));

export interface SmartMobileNotificationsConfig {
  readonly enabled: boolean;
  readonly idleThresholdSeconds: number;
}

/**
 * Reads the Discord-style smart mobile notification config.
 * Off by default so upstream tests keep publishing unconditionally; desktop enables it.
 */
export const readSmartMobileNotificationsConfig: Effect.Effect<SmartMobileNotificationsConfig> =
  Effect.gen(function* () {
    const [enabled, rawIdleSeconds] = yield* Effect.all([
      smartMobileNotificationsEnabledConfig.pipe(Effect.orElseSucceed(() => false)),
      smartMobileNotificationsIdleSecondsConfig.pipe(
        Effect.orElseSucceed(() => DEFAULT_SMART_MOBILE_NOTIFICATIONS_IDLE_SECONDS),
      ),
    ]);
    const idleThresholdSeconds =
      Number.isFinite(rawIdleSeconds) && rawIdleSeconds > 0
        ? rawIdleSeconds
        : DEFAULT_SMART_MOBILE_NOTIFICATIONS_IDLE_SECONDS;
    return { enabled, idleThresholdSeconds };
  });

export function effectiveDesktopIdleSeconds(
  power: HostPowerSnapshot,
  nowMs: number,
): number | null {
  if (power.idleSeconds === null || !Number.isFinite(power.idleSeconds)) {
    return null;
  }
  const snapshotAgeSeconds = Math.max(0, (nowMs - DateTime.toEpochMillis(power.updatedAt)) / 1_000);
  return Math.max(0, power.idleSeconds) + snapshotAgeSeconds;
}

export function hasActiveDesktopRendererLease(
  policy: BackgroundPolicySnapshot,
  nowMs: number,
): boolean {
  return policy.leases.some(
    (lease) =>
      lease.clientKind === "desktop-renderer" &&
      DateTime.toEpochMillis(lease.expiresAt) > nowMs &&
      lease.visible &&
      (lease.focused || lease.recentlyInteracted),
  );
}

export interface DesktopPresenceEvaluation {
  readonly active: boolean;
  readonly recheckAfterMs: number | null;
}

export function evaluateDesktopPresence(input: {
  readonly power: HostPowerSnapshot | null;
  readonly backgroundPolicy: BackgroundPolicySnapshot | null;
  readonly nowMs: number;
  readonly idleThresholdSeconds: number;
}): DesktopPresenceEvaluation {
  const threshold =
    Number.isFinite(input.idleThresholdSeconds) && input.idleThresholdSeconds > 0
      ? input.idleThresholdSeconds
      : DEFAULT_SMART_MOBILE_NOTIFICATIONS_IDLE_SECONDS;

  if (input.power !== null) {
    if (input.power.locked === "true" || input.power.suspended) {
      return { active: false, recheckAfterMs: null };
    }
    if (!input.power.stale && input.power.source !== "unknown") {
      const idleSec = effectiveDesktopIdleSeconds(input.power, input.nowMs);
      if (idleSec !== null) {
        if (idleSec < threshold) {
          return {
            active: true,
            recheckAfterMs: Math.max(1_000, Math.ceil((threshold - idleSec) * 1_000) + 500),
          };
        }
        return { active: false, recheckAfterMs: null };
      }
      if (input.power.idle === "false") {
        return { active: true, recheckAfterMs: Math.ceil(threshold * 1_000) };
      }
      if (input.power.idle === "true") {
        return { active: false, recheckAfterMs: null };
      }
    }
  }

  if (
    input.backgroundPolicy !== null &&
    hasActiveDesktopRendererLease(input.backgroundPolicy, input.nowMs)
  ) {
    return { active: true, recheckAfterMs: Math.ceil(threshold * 1_000) };
  }

  return { active: false, recheckAfterMs: null };
}

export function isTerminalThreadRead(
  thread: Pick<AgentAwarenessThread, "latestRunCompletedAt" | "lastVisitedAt">,
): boolean {
  return (
    thread.latestRunCompletedAt != null &&
    thread.lastVisitedAt != null &&
    !DateTime.isLessThan(thread.lastVisitedAt, thread.latestRunCompletedAt)
  );
}

export function suppressedThreadExpiryMs(input: {
  readonly state: RelayAgentActivityState;
  readonly thread: Option.Option<AgentAwarenessThread>;
  readonly nowMs: number;
}): number | null | "skip" {
  switch (input.state.phase) {
    case "starting":
    case "running":
    case "waiting_for_approval":
    case "waiting_for_input":
      return null;
    case "completed":
    case "failed": {
      if (Option.isNone(input.thread) || isTerminalThreadRead(input.thread.value)) {
        return "skip";
      }
      if (input.thread.value.latestRunCompletedAt != null) {
        const expiresAtMs =
          DateTime.toEpochMillis(input.thread.value.latestRunCompletedAt) +
          UNREAD_TERMINAL_CATCHUP_TTL_MS;
        return input.nowMs >= expiresAtMs ? "skip" : expiresAtMs;
      }
      return input.nowMs + UNREAD_TERMINAL_CATCHUP_TTL_MS;
    }
    case "stale":
      return "skip";
  }
}
