import { describe, expect, it } from "vitest";
import { DeterministicScheduler } from "../src/scheduler.ts";

describe("DeterministicScheduler", () => {
  it("fires an exact deterministic rate over a finite sequence", () => {
    const scheduler = new DeterministicScheduler();
    const results = Array.from({ length: 10 }, (_, index) => scheduler.shouldFire("rate", index + 1, { type: "rate", ratio: 0.3 }));

    expect(results.filter(Boolean)).toHaveLength(3);
    expect(results).toEqual([false, false, false, true, false, false, true, false, false, true]);
  });

  it("repeats a deterministic mask without consuming randomness", () => {
    const scheduler = new DeterministicScheduler();
    const trigger = { type: "mask", pattern: [1, 0, 1, 0, 0] } as const;

    expect([1, 2, 3, 4, 5, 6].map((sequence) => scheduler.shouldFire("mask", sequence, trigger))).toEqual([
      true, false, true, false, false, true
    ]);
  });

  it("reproduces race and sawtooth timing by request sequence", () => {
    const scheduler = new DeterministicScheduler();

    expect([1, 2, 3, 4].map((sequence) => scheduler.raceLatency(sequence, 180, 5))).toEqual([180, 5, 180, 5]);
    expect([1, 2, 3, 4, 5].map((sequence) => scheduler.sawtoothLatency(sequence, 10, 100, 4))).toEqual([
      10, 32, 54, 100, 10
    ]);
  });

  it("expires stale snapshots against injected time", () => {
    const scheduler = new DeterministicScheduler();
    scheduler.saveStaleSnapshot("/orders/1", Buffer.from("old"), { etag: "old" }, 50, 1000);

    expect(scheduler.getStaleSnapshot("/orders/1", 1049)?.body.toString()).toBe("old");
    expect(scheduler.getStaleSnapshot("/orders/1", 1050)).toBeUndefined();
  });

  it("bounds idempotency state and expires duplicate keys", () => {
    const scheduler = new DeterministicScheduler();
    for (let index = 0; index < 101; index += 1) expect(scheduler.checkAndRecordIdempotency(`key-${index}`, 1000, 100, 100)).toBe(false);
    expect(scheduler.checkAndRecordIdempotency("key-0", 1000, 100, 100)).toBe(false);
    expect(scheduler.checkAndRecordIdempotency("key-0", 1050, 100, 100)).toBe(true);
    expect(scheduler.checkAndRecordIdempotency("key-0", 1100, 100, 100)).toBe(false);
  });
});
