import { assert, describe, it } from "@effect/vitest";
import type {
  BackgroundPolicySnapshot,
  ClientActivityLease,
  HostPowerSnapshot,
} from "@t3tools/contracts/background";
import {
  AuthSessionId,
  EnvironmentId,
  ProjectId,
  RpcClientId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { AgentAwarenessThread } from "../orchestration-v2/ProjectionStore.ts";
import {
  DEFAULT_SMART_MOBILE_NOTIFICATIONS_IDLE_SECONDS,
  UNREAD_TERMINAL_CATCHUP_TTL_MS,
  effectiveDesktopIdleSeconds,
  evaluateDesktopPresence,
  hasActiveDesktopRendererLease,
  isTerminalThreadRead,
  readSmartMobileNotificationsConfig,
  suppressedThreadExpiryMs,
} from "./DesktopNotificationPresence.ts";

const NOW_ISO = "2026-09-04T12:00:00.000Z";
const NOW = DateTime.makeUnsafe(NOW_ISO);
const NOW_MS = DateTime.toEpochMillis(NOW);

function makePower(overrides: Partial<HostPowerSnapshot> = {}): HostPowerSnapshot {
  return {
    source: "electron-main",
    idle: "false",
    idleSeconds: 5,
    locked: "false",
    suspended: false,
    onBattery: "false",
    lowPowerMode: "unknown",
    thermalState: "nominal",
    stale: false,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeLease(overrides: Partial<ClientActivityLease> = {}): ClientActivityLease {
  return {
    sessionId: AuthSessionId.make("session-1"),
    rpcClientId: RpcClientId.make(1),
    clientId: "desktop-window-1",
    clientKind: "desktop-renderer",
    visible: true,
    focused: true,
    recentlyInteracted: true,
    scopes: [],
    updatedAt: NOW,
    expiresAt: DateTime.add(NOW, { seconds: 45 }),
    ...overrides,
  };
}

function makePolicy(
  leases: ReadonlyArray<ClientActivityLease>,
  power = makePower({ source: "unknown", stale: true }),
): BackgroundPolicySnapshot {
  return {
    hostPower: power,
    leases: [...leases],
    activeForegroundLeaseCount: leases.length,
    activeScopeKeys: [],
    shouldRunOpportunisticWork: false,
    updatedAt: NOW,
  };
}

function makeAwarenessState(phase: RelayAgentActivityState["phase"]): RelayAgentActivityState {
  return {
    environmentId: EnvironmentId.make("env-1"),
    threadId: ThreadId.make("thread-1"),
    projectTitle: "Project",
    threadTitle: "Thread",
    phase,
    headline: phase,
    modelTitle: "model",
    updatedAt: NOW_ISO,
    deepLink: "/threads/env-1/thread-1",
  };
}

function makeThread(overrides: Partial<AgentAwarenessThread> = {}): AgentAwarenessThread {
  const id = ThreadId.make("thread-1");
  return {
    id,
    projectId: ProjectId.make("project-1"),
    creationSource: "web",
    archivedAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pendingGuestMessageCount: 0,
    activeRunId: null,
    latestRunId: null,
    hasActionableProposedPlan: false,
    title: "Thread",
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "model" },
    settledOverride: null,
    updatedAt: NOW,
    lastVisitedAt: null,
    status: "completed",
    activityRunStatus: null,
    latestRunCompletedAt: NOW,
    latestRunStopRequested: false,
    latestRunBackgroundWake: false,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    ...overrides,
  };
}

describe("DesktopNotificationPresence", () => {
  it("evaluates desktop presence from host power and desktop-renderer leases", () => {
    const activePower = makePower({ idleSeconds: 10 });
    assert.strictEqual(effectiveDesktopIdleSeconds(activePower, NOW_MS + 5_000), 15);
    assert.deepStrictEqual(
      evaluateDesktopPresence({
        power: activePower,
        backgroundPolicy: null,
        nowMs: NOW_MS + 5_000,
        idleThresholdSeconds: 60,
      }),
      { active: true, recheckAfterMs: 45_500 },
    );

    // Once snapshot age pushes effective idle past threshold, user is idle.
    assert.deepStrictEqual(
      evaluateDesktopPresence({
        power: activePower,
        backgroundPolicy: null,
        nowMs: NOW_MS + 50_000,
        idleThresholdSeconds: 60,
      }),
      { active: false, recheckAfterMs: null },
    );

    // Locked or suspended overrides an active desktop-renderer lease.
    const activeDesktopPolicy = makePolicy([makeLease()]);
    assert.isTrue(hasActiveDesktopRendererLease(activeDesktopPolicy, NOW_MS));
    assert.deepStrictEqual(
      evaluateDesktopPresence({
        power: makePower({ locked: "true" }),
        backgroundPolicy: activeDesktopPolicy,
        nowMs: NOW_MS,
        idleThresholdSeconds: 60,
      }),
      { active: false, recheckAfterMs: null },
    );
    assert.deepStrictEqual(
      evaluateDesktopPresence({
        power: makePower({ suspended: true }),
        backgroundPolicy: activeDesktopPolicy,
        nowMs: NOW_MS,
        idleThresholdSeconds: 60,
      }),
      { active: false, recheckAfterMs: null },
    );

    // Stale host power falls back to desktop-renderer leases only, ignoring mobile and web leases.
    const stalePower = makePower({ source: "unknown", stale: true, idleSeconds: null });
    assert.deepStrictEqual(
      evaluateDesktopPresence({
        power: stalePower,
        backgroundPolicy: makePolicy([
          makeLease({ clientKind: "mobile" }),
          makeLease({ clientKind: "web" }),
        ]),
        nowMs: NOW_MS,
        idleThresholdSeconds: 60,
      }),
      { active: false, recheckAfterMs: null },
    );
    assert.deepStrictEqual(
      evaluateDesktopPresence({
        power: stalePower,
        backgroundPolicy: activeDesktopPolicy,
        nowMs: NOW_MS,
        idleThresholdSeconds: 60,
      }),
      { active: true, recheckAfterMs: 60_000 },
    );

    // Fails open when no desktop signal exists.
    assert.deepStrictEqual(
      evaluateDesktopPresence({
        power: null,
        backgroundPolicy: null,
        nowMs: NOW_MS,
        idleThresholdSeconds: 60,
      }),
      { active: false, recheckAfterMs: null },
    );
  });

  it("tracks read status and catch-up expiry for suppressed threads", () => {
    const unreadThread = makeThread({ lastVisitedAt: DateTime.subtract(NOW, { seconds: 5 }) });
    const readThread = makeThread({ lastVisitedAt: NOW });
    assert.isFalse(isTerminalThreadRead(unreadThread));
    assert.isTrue(isTerminalThreadRead(readThread));

    assert.isNull(
      suppressedThreadExpiryMs({
        state: makeAwarenessState("waiting_for_approval"),
        thread: Option.some(unreadThread),
        nowMs: NOW_MS,
      }),
    );
    assert.strictEqual(
      suppressedThreadExpiryMs({
        state: makeAwarenessState("completed"),
        thread: Option.some(unreadThread),
        nowMs: NOW_MS + 1_000,
      }),
      NOW_MS + UNREAD_TERMINAL_CATCHUP_TTL_MS,
    );
    assert.strictEqual(
      suppressedThreadExpiryMs({
        state: makeAwarenessState("failed"),
        thread: Option.some(unreadThread),
        nowMs: NOW_MS + UNREAD_TERMINAL_CATCHUP_TTL_MS,
      }),
      "skip",
    );
    assert.strictEqual(
      suppressedThreadExpiryMs({
        state: makeAwarenessState("completed"),
        thread: Option.some(readThread),
        nowMs: NOW_MS + 1_000,
      }),
      "skip",
    );
  });

  it.effect("reads smart notification config with safe defaults", () =>
    Effect.gen(function* () {
      const defaults = yield* readSmartMobileNotificationsConfig.pipe(
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))),
      );
      assert.deepStrictEqual(defaults, {
        enabled: false,
        idleThresholdSeconds: DEFAULT_SMART_MOBILE_NOTIFICATIONS_IDLE_SECONDS,
      });

      const configured = yield* readSmartMobileNotificationsConfig.pipe(
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({
              env: {
                T3CODE_SMART_MOBILE_NOTIFICATIONS: "true",
                T3CODE_SMART_MOBILE_NOTIFICATIONS_IDLE_SECONDS: "90",
              },
            }),
          ),
        ),
      );
      assert.deepStrictEqual(configured, { enabled: true, idleThresholdSeconds: 90 });

      const clamped = yield* readSmartMobileNotificationsConfig.pipe(
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({
              env: {
                T3CODE_SMART_MOBILE_NOTIFICATIONS: "true",
                T3CODE_SMART_MOBILE_NOTIFICATIONS_IDLE_SECONDS: "0",
              },
            }),
          ),
        ),
      );
      assert.deepStrictEqual(clamped, {
        enabled: true,
        idleThresholdSeconds: DEFAULT_SMART_MOBILE_NOTIFICATIONS_IDLE_SECONDS,
      });
    }),
  );
});
