import { KeyedSerialQueue } from './serial-queue.js';

/** The exact 3 cursor-bearing entities whose monotonic integer IDs replace SQLite AUTOINCREMENT. */
export const MONOTONIC_SEQUENCE_ENTITY_TYPES = [
  'goal_progress',
  'recent_message',
  'recent_jsonl_chunk',
] as const;

export type MonotonicSequenceEntityType = (typeof MONOTONIC_SEQUENCE_ENTITY_TYPES)[number];

export interface MaxSeqReader {
  /**
   * Returns the global maximum integer primary key currently persisted on Primary across
   * ALL PAs for `entityType` (or `0` when empty).
   */
  maxSeq(entityType: MonotonicSequenceEntityType): Promise<number>;
}

export type MaxSeqProvider = MaxSeqReader | (() => MaxSeqReader);

/**
 * Allocates strictly increasing positive integer IDs globally per `entityType` across ALL PAs,
 * serialized via a per-`entityType` in-process async queue.
 *
 * Lazily seeds once on first call from `primaryReader.maxSeq(entityType)` (scanning all PAs on
 * SQLite v2 or the full table on unified SQLite v1) so two PAs on a split v2 Primary never
 * allocate colliding integer PKs when replicated to a unified v1 Peer.
 *
 * Maintains a per-entity in-process high-water `floors` map preserved across `reset()` so
 * rollback, deletion, or primary switches can never regress below a previously allocated ID
 * within the same writer process. Multi-process concurrent writers must hold exclusive ownership
 * (`exclusive: true`); concurrent non-exclusive multi-process writes are unsupported.
 */
export class MonotonicIdAllocator {
  private readonly counters = new Map<MonotonicSequenceEntityType, number>();
  private readonly floors = new Map<MonotonicSequenceEntityType, number>();
  private readonly queue = new KeyedSerialQueue<MonotonicSequenceEntityType>();
  private epoch = 0;

  constructor(private readonly readerProvider: MaxSeqProvider) {}

  private resolveReader(): MaxSeqReader {
    return typeof this.readerProvider === 'function' ? this.readerProvider() : this.readerProvider;
  }

  private async ensureSeeded(entityType: MonotonicSequenceEntityType): Promise<number> {
    while (true) {
      const existing = this.counters.get(entityType);
      if (existing !== undefined) return existing;
      const seedEpoch = this.epoch;
      const max = await this.resolveReader().maxSeq(entityType);
      if (!Number.isSafeInteger(max) || max < 0) {
        throw new RangeError(
          `Invalid maxSeq(${entityType}): expected non-negative safe integer, got ${String(max)}`,
        );
      }
      if (this.epoch === seedEpoch) {
        const seeded = Math.max(max, this.floors.get(entityType) ?? 0);
        this.floors.set(entityType, seeded);
        this.counters.set(entityType, seeded);
        return seeded;
      }
    }
  }

  /** Allocates the next globally unique monotonic integer ID for `entityType`. */
  async next(entityType: MonotonicSequenceEntityType): Promise<number> {
    return this.queue.run(entityType, async () => {
      const current = await this.ensureSeeded(entityType);
      const nextValue = current + 1;
      this.counters.set(entityType, nextValue);
      this.floors.set(entityType, Math.max(this.floors.get(entityType) ?? 0, nextValue));
      return nextValue;
    });
  }

  /** Allocates `count` consecutive globally unique monotonic integer IDs in one atomic step. */
  async allocate(entityType: MonotonicSequenceEntityType, count: number): Promise<number[]> {
    if (!Number.isInteger(count) || count < 0) {
      throw new RangeError(`Invalid allocation count: ${String(count)}`);
    }
    if (count === 0) return [];
    return this.queue.run(entityType, async () => {
      const current = await this.ensureSeeded(entityType);
      const result: number[] = [];
      for (let i = 1; i <= count; i++) {
        result.push(current + i);
      }
      const nextFloor = current + count;
      this.counters.set(entityType, nextFloor);
      this.floors.set(entityType, Math.max(this.floors.get(entityType) ?? 0, nextFloor));
      return result;
    });
  }

  /** Returns the currently cached global high-water mark for `entityType`, or `undefined`. */
  peek(entityType: MonotonicSequenceEntityType): number | undefined {
    return this.counters.get(entityType);
  }

  /**
   * Clears cached counters so the next allocation re-seeds from Primary (MUST be called on
   * `switchPrimary`), while preserving in-process `floors` so IDs never regress.
   */
  reset(): void {
    this.epoch += 1;
    this.counters.clear();
  }
}
