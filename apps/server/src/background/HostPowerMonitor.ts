import type { HostPowerSnapshot } from "@t3tools/contracts/background";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as DesktopTelemetryReceiver from "../resourceTelemetry/DesktopTelemetryReceiver.ts";

const FRESH_HOST_POWER_WINDOW_MS = 5_000;

export class HostPowerMonitor extends Context.Service<
  HostPowerMonitor,
  {
    readonly snapshot: Effect.Effect<HostPowerSnapshot>;
    readonly report: (snapshot: HostPowerSnapshot, sequence?: number) => Effect.Effect<void>;
    readonly refresh?: Effect.Effect<HostPowerSnapshot>;
    readonly streamChanges: Stream.Stream<HostPowerSnapshot>;
  }
>()("t3/background/HostPowerMonitor") {}

const makeUnknownSnapshot = (
  source: HostPowerSnapshot["source"],
  updatedAt: HostPowerSnapshot["updatedAt"],
): HostPowerSnapshot => ({
  source,
  idle: "unknown",
  idleSeconds: null,
  locked: "unknown",
  suspended: false,
  onBattery: "unknown",
  lowPowerMode: "unknown",
  thermalState: "unknown",
  stale: true,
  updatedAt,
});

function samePowerState(left: HostPowerSnapshot, right: HostPowerSnapshot): boolean {
  return (
    left.source === right.source &&
    left.idle === right.idle &&
    left.locked === right.locked &&
    left.suspended === right.suspended &&
    left.onBattery === right.onBattery &&
    left.lowPowerMode === right.lowPowerMode &&
    left.thermalState === right.thermalState &&
    left.stale === right.stale
  );
}

export const make = Effect.fn("background.hostPower.make")(function* (
  initialSnapshot?: HostPowerSnapshot,
  requestRefresh?: Effect.Effect<boolean>,
  initialSequence?: number,
) {
  const initial = initialSnapshot ?? makeUnknownSnapshot("unknown", yield* DateTime.now);
  const latestRef = yield* Ref.make({ power: initial, sequence: initialSequence });
  const changes = yield* PubSub.sliding<HostPowerSnapshot>(1);
  const refreshWaiters = new Set<Deferred.Deferred<HostPowerSnapshot>>();

  const report: HostPowerMonitor["Service"]["report"] = (snapshot, sequence) =>
    Ref.modify(latestRef, (current) => {
      const rejected = [
        Option.none<{
          readonly semanticChanged: boolean;
          readonly snapshot: HostPowerSnapshot;
        }>(),
        current,
      ] as const;
      if (sequence === undefined) {
        if (DateTime.isLessThan(snapshot.updatedAt, current.power.updatedAt)) {
          return rejected;
        }
      } else if (current.sequence !== undefined) {
        // Desktop samples are ordered independently of wall time. The receiver
        // reuses the last sequence and timestamp when it marks a sample stale.
        if (
          sequence < current.sequence ||
          (sequence === current.sequence &&
            (!snapshot.stale || !DateTime.Equivalence(snapshot.updatedAt, current.power.updatedAt)))
        ) {
          return rejected;
        }
      }
      return [
        Option.some({
          semanticChanged: !samePowerState(current.power, snapshot),
          snapshot,
        }),
        { power: snapshot, sequence: sequence ?? current.sequence },
      ] as const;
    }).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.void,
          onSome: ({ semanticChanged, snapshot: accepted }) =>
            Effect.suspend(() => {
              const waiters = [...refreshWaiters];
              refreshWaiters.clear();
              return Effect.forEach(waiters, (waiter) => Deferred.succeed(waiter, accepted), {
                discard: true,
              }).pipe(
                Effect.andThen(semanticChanged ? PubSub.publish(changes, accepted) : Effect.void),
              );
            }),
        }),
      ),
      Effect.asVoid,
    );

  const refresh: NonNullable<HostPowerMonitor["Service"]["refresh"]> = Effect.gen(function* () {
    const current = (yield* Ref.get(latestRef)).power;
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    if (current.locked === "true" || current.suspended) {
      return current;
    }
    if (
      !current.stale &&
      nowMs - DateTime.toEpochMillis(current.updatedAt) < FRESH_HOST_POWER_WINDOW_MS
    ) {
      return current;
    }
    if (!requestRefresh) {
      return current;
    }
    const waiter = yield* Deferred.make<HostPowerSnapshot>();
    refreshWaiters.add(waiter);
    return yield* Effect.gen(function* () {
      const requested = yield* requestRefresh.pipe(Effect.orElseSucceed(() => false));
      if (!requested) {
        return (yield* Ref.get(latestRef)).power;
      }
      const awaited = yield* Deferred.await(waiter).pipe(Effect.timeoutOption("500 millis"));
      return Option.isSome(awaited) ? awaited.value : (yield* Ref.get(latestRef)).power;
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          refreshWaiters.delete(waiter);
        }),
      ),
    );
  });

  return HostPowerMonitor.of({
    snapshot: Ref.get(latestRef).pipe(Effect.map(({ power }) => power)),
    report,
    refresh,
    streamChanges: Stream.fromPubSub(changes),
  });
});

export const layer = Layer.effect(
  HostPowerMonitor,
  Effect.gen(function* () {
    const desktopTelemetry = yield* DesktopTelemetryReceiver.DesktopTelemetryReceiver;
    const desktopSubscription = yield* desktopTelemetry.subscribe;
    const initial = desktopSubscription.latest;
    const requestRefresh = desktopTelemetry.requestHostPowerSample.pipe(
      Effect.orElseSucceed(() => false),
    );
    const monitor = yield* Option.match(initial, {
      onNone: () => make(undefined, requestRefresh),
      onSome: (snapshot) => make(snapshot.power, requestRefresh, snapshot.sequence),
    });
    yield* desktopSubscription.changes.pipe(
      Stream.runForEach(({ power, sequence }) => monitor.report(power, sequence)),
      Effect.forkScoped,
    );
    return monitor;
  }),
);
