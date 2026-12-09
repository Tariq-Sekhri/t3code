import { describe, expect, it } from "@effect/vitest";
import type { HostPowerSnapshot } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as HostPowerMonitor from "./HostPowerMonitor.ts";

describe("HostPowerMonitor", () => {
  it.effect("publishes semantic power changes without idle-time heartbeat churn", () =>
    Effect.gen(function* () {
      const monitor = yield* HostPowerMonitor.make();
      const initial = {
        source: "electron-main",
        idle: "false",
        idleSeconds: 0,
        locked: "false",
        suspended: false,
        onBattery: "false",
        lowPowerMode: "unknown",
        thermalState: "nominal",
        stale: false,
        updatedAt: DateTime.makeUnsafe("2026-06-17T12:00:00.000Z"),
      } as const;
      yield* monitor.report(initial);

      const nextChange = yield* Stream.runHead(monitor.streamChanges).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      yield* monitor.report({
        ...initial,
        idleSeconds: 1,
        updatedAt: DateTime.makeUnsafe("2026-06-17T12:00:01.000Z"),
      });
      yield* monitor.report({
        ...initial,
        locked: "true",
        updatedAt: DateTime.makeUnsafe("2026-06-17T12:00:02.000Z"),
      });

      expect(Option.getOrThrow(yield* Fiber.join(nextChange)).locked).toBe("true");
    }),
  );

  it.effect("refreshes stale idle state on demand and skips redundant refreshes", () =>
    Effect.gen(function* () {
      const t0 = yield* DateTime.now;
      const base = {
        source: "electron-main",
        idle: "false",
        idleSeconds: 90,
        locked: "false",
        suspended: false,
        onBattery: "false",
        lowPowerMode: "unknown",
        thermalState: "nominal",
        stale: false,
        updatedAt: t0,
      } as const;
      let refreshCalls = 0;
      let reportFresh = false;
      let reportSample: ((snapshot: HostPowerSnapshot) => Effect.Effect<void>) | undefined;
      const monitor = yield* HostPowerMonitor.make(
        base,
        Effect.gen(function* () {
          refreshCalls += 1;
          if (reportFresh && reportSample) {
            const now = yield* DateTime.now;
            yield* reportSample({
              ...base,
              idleSeconds: 1,
              updatedAt: now,
            });
          }
          return true;
        }),
      );
      reportSample = monitor.report;

      // Fresh (< 5s) snapshot returns immediately without calling requestRefresh.
      const freshCached = yield* monitor.refresh!;
      expect(freshCached.idleSeconds).toBe(90);
      expect(refreshCalls).toBe(0);

      // After 10s, refresh triggers requestRefresh and resolves with the new sample even when idle stays "false".
      yield* TestClock.adjust("10 seconds");
      reportFresh = true;
      const refreshed = yield* monitor.refresh!;
      expect(refreshCalls).toBe(1);
      expect(refreshed.idleSeconds).toBe(1);

      // When locked, refresh skips requestRefresh even after > 5s.
      const lockedAt = yield* DateTime.now;
      yield* monitor.report({ ...base, locked: "true", updatedAt: lockedAt });
      yield* TestClock.adjust("10 seconds");
      const lockedSnapshot = yield* monitor.refresh!;
      expect(lockedSnapshot.locked).toBe("true");
      expect(refreshCalls).toBe(1);

      // When unlocked and stale and no report arrives, refresh falls back after 500ms.
      const unlockedAt = yield* DateTime.now;
      yield* monitor.report({ ...base, locked: "false", idleSeconds: 45, updatedAt: unlockedAt });
      yield* TestClock.adjust("10 seconds");
      reportFresh = false;
      const timeoutFiber = yield* monitor.refresh!.pipe(Effect.forkChild);
      yield* TestClock.adjust("500 millis");
      const timedOut = yield* Fiber.join(timeoutFiber);
      expect(refreshCalls).toBe(2);
      expect(timedOut.idleSeconds).toBe(45);
    }),
  );
});
