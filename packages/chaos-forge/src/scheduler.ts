import type { DeterministicTrigger } from "./types.ts";

interface StaleSnapshot {
  body: Buffer;
  headers: Record<string, string>;
  expiresAt: number;
}

export class DeterministicScheduler {
  private readonly routeCounters = new Map<string, number>();
  private readonly rateAccumulators = new Map<string, number>();
  private readonly burstTimestamps = new Map<string, number[]>();
  private readonly staleSnapshots = new Map<string, StaleSnapshot>();
  private readonly idempotencyKeys = new Map<string, number>();
  private authRefreshRejects = 0;

  nextSequence(key: string): number {
    const next = (this.routeCounters.get(key) ?? 0) + 1;
    this.routeCounters.set(key, next);
    return next;
  }

  shouldFire(key: string, sequence: number, trigger: DeterministicTrigger, nowMs = Date.now()): boolean {
    switch (trigger.type) {
      case "always":
        return true;
      case "every":
        return trigger.n > 0 && sequence - (trigger.offset ?? 0) > 0 && (sequence - (trigger.offset ?? 0)) % trigger.n === 0;
      case "mask":
        return trigger.pattern.length > 0 && trigger.pattern[(sequence - 1) % trigger.pattern.length] === 1;
      case "rate": {
        const ratio = Math.max(0, Math.min(1, trigger.ratio));
        if (ratio === 0) return false;
        if (ratio === 1) return true;
        const accumulator = (this.rateAccumulators.get(key) ?? 0) + ratio;
        if (accumulator >= 1 - Number.EPSILON) {
          this.rateAccumulators.set(key, accumulator - 1);
          return true;
        }
        this.rateAccumulators.set(key, accumulator);
        return false;
      }
      case "burst": {
        const windowStart = nowMs - 1000;
        const recent = (this.burstTimestamps.get(key) ?? []).filter((timestamp) => timestamp > windowStart);
        recent.push(nowMs);
        this.burstTimestamps.set(key, recent);
        return recent.length > trigger.maxPerSecond;
      }
    }
  }

  raceLatency(sequence: number, slowMs = 1800, fastMs = 5): number {
    return sequence % 2 === 1 ? slowMs : fastMs;
  }

  sawtoothLatency(sequence: number, minMs = 50, spikeMs = 2500, period = 4): number {
    const safePeriod = Math.max(2, period);
    const step = (sequence - 1) % safePeriod;
    return step === safePeriod - 1 ? spikeMs : minMs + step * Math.floor((spikeMs - minMs) / safePeriod);
  }

  saveStaleSnapshot(path: string, body: Buffer, headers: Record<string, string>, ttlMs = 5000, nowMs = Date.now()): void {
    this.staleSnapshots.set(path, { body: Buffer.from(body), headers: { ...headers }, expiresAt: nowMs + ttlMs });
  }

  getStaleSnapshot(path: string, nowMs = Date.now()): StaleSnapshot | undefined {
    const snapshot = this.staleSnapshots.get(path);
    if (!snapshot) return undefined;
    if (nowMs >= snapshot.expiresAt) {
      this.staleSnapshots.delete(path);
      return undefined;
    }
    return { body: Buffer.from(snapshot.body), headers: { ...snapshot.headers }, expiresAt: snapshot.expiresAt };
  }

  checkAndRecordIdempotency(key: string, nowMs = Date.now(), ttlMs = 300_000, maxEntries = 10_000): boolean {
    const expiresAt = this.idempotencyKeys.get(key);
    if (expiresAt !== undefined && expiresAt > nowMs) return true;
    this.idempotencyKeys.delete(key);
    if (this.idempotencyKeys.size >= maxEntries) {
      for (const [candidate, candidateExpiry] of this.idempotencyKeys) {
        if (candidateExpiry <= nowMs || this.idempotencyKeys.size >= maxEntries) this.idempotencyKeys.delete(candidate);
        if (this.idempotencyKeys.size < maxEntries) break;
      }
    }
    this.idempotencyKeys.set(key, nowMs + ttlMs);
    return false;
  }

  shouldRejectAuth(burstSize = 3): boolean {
    if (this.authRefreshRejects >= burstSize) return false;
    this.authRefreshRejects += 1;
    return true;
  }

  reset(): void {
    this.routeCounters.clear();
    this.rateAccumulators.clear();
    this.burstTimestamps.clear();
    this.staleSnapshots.clear();
    this.idempotencyKeys.clear();
    this.authRefreshRejects = 0;
  }
}
