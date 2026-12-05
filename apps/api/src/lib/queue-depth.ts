import { DEAD_LETTER_QUEUE, QUEUE_NAMES } from '@fixflow/contracts';

/**
 * Queue backlog measurement (P13-T5).
 *
 * The plan asks for an alert on queue backlog. An alert needs a number with a
 * threshold, and the honest place to get one is the queue itself: a worker that
 * has been down for an hour holds no metric, but Redis still knows how many jobs
 * are waiting.
 *
 * Two deliberate choices:
 *
 * - **`waiting + delayed` is the backlog.** `active` is work in progress, not a
 *   backlog — an alert that fires while the worker is busy is noise. `failed`
 *   belongs to the dead-letter queue and to Sentry's own error signal.
 * - **A queue that cannot be read is a failure, not a zero.** A probe that
 *   answers "fine" while Redis is unreachable is worse than no probe: the
 *   incident then starts with a user.
 *
 * The endpoint is mounted at `/health/queues` rather than inside `/health/ready`
 * on purpose: a backlog is an operations signal, and a saturated queue must not
 * take the API out of a load balancer.
 */

/** The counts BullMQ reports for a queue. */
export interface QueueCounts {
  waiting: number;
  delayed: number;
  active: number;
  failed: number;
}

/** A single queue's measurement, with the part an alert watches. */
interface QueueDepth extends QueueCounts {
  backlog: number;
}

/** Where the counts come from. BullMQ's `Queue` satisfies the shape. */
export interface QueueDepthSource {
  counts(name: string): Promise<QueueCounts>;
}

/** The slice of a BullMQ queue this module needs. */
export interface QueueCountsReader {
  /** The four job states the report distinguishes. */
  getJobCounts: () => Promise<Record<string, number>>;
  close: () => Promise<void>;
}

/**
 * Adapts BullMQ queues to `QueueDepthSource`.
 *
 * The queue is opened on the first measurement rather than up front: seven idle
 * `Queue` handles at boot would be seven objects nothing asked for, and the probe
 * is the only caller. `open` is injected so a test can supply a fake without a
 * Redis server, and `close` is returned separately because idle handles still
 * hold a connection reference at shutdown.
 */
export function createQueueDepthSource(open: (name: string) => QueueCountsReader): {
  source: QueueDepthSource;
  close: () => Promise<void>;
} {
  const readers = new Map<string, QueueCountsReader>();

  const readerFor = (name: string): QueueCountsReader => {
    const existing = readers.get(name);
    if (existing !== undefined) return existing;

    const reader = open(name);
    readers.set(name, reader);
    return reader;
  };

  return {
    source: {
      async counts(name) {
        const counts = await readerFor(name).getJobCounts();

        // A missing key is "no such jobs", not a failure: BullMQ only returns
        // the states it was asked for, and a test double may return fewer.
        return {
          waiting: counts['waiting'] ?? 0,
          delayed: counts['delayed'] ?? 0,
          active: counts['active'] ?? 0,
          failed: counts['failed'] ?? 0,
        };
      },
    },

    async close() {
      await Promise.all([...readers.values()].map((reader) => reader.close()));
      readers.clear();
    },
  };
}

export interface QueueBacklogReport {
  /** `ok` when every queue is readable and under the threshold. */
  status: 'ok' | 'backlogged' | 'unavailable';
  threshold: number;
  /** Every queue, including the dead-letter one. */
  queues: Record<string, QueueDepth>;
  /** Queues whose counts could not be read. */
  unreadable: string[];
  /** The sum of every queue's backlog; what a single alert rule watches. */
  totalBacklog: number;
}

/** The queues a probe measures: every declared queue plus the dead-letter box. */
export function measurableQueues(): string[] {
  return [...QUEUE_NAMES, DEAD_LETTER_QUEUE];
}

/**
 * Reads every queue and compares the total backlog to `threshold`.
 *
 * A read failure is recorded per queue and reported as `unavailable` rather than
 * thrown: the probe endpoint must always produce a body an uptime monitor can
 * read, and one unreachable queue is information the operator needs.
 */
export async function measureQueueBacklog(
  source: QueueDepthSource,
  threshold: number,
): Promise<QueueBacklogReport> {
  const names = measurableQueues();

  const results = await Promise.all(
    names.map(async (name) => {
      try {
        return [name, await source.counts(name)] as const;
      } catch {
        return [name, null] as const;
      }
    }),
  );

  const queues: Record<string, QueueDepth> = {};
  const unreadable: string[] = [];

  for (const [name, counts] of results) {
    if (counts === null) {
      unreadable.push(name);
      continue;
    }

    /**
     * Negative counts are impossible from Redis, but a source that is not
     * BullMQ (a test double, a future driver) must not be able to produce a
     * negative backlog that silently satisfies the threshold.
     */
    const waiting = Math.max(0, counts.waiting);
    const delayed = Math.max(0, counts.delayed);

    queues[name] = {
      waiting,
      delayed,
      active: Math.max(0, counts.active),
      failed: Math.max(0, counts.failed),
      backlog: waiting + delayed,
    };
  }

  const totalBacklog = Object.values(queues).reduce((sum, entry) => sum + entry.backlog, 0);

  const status: QueueBacklogReport['status'] =
    unreadable.length > 0 ? 'unavailable' : totalBacklog > threshold ? 'backlogged' : 'ok';

  return { status, threshold, queues, unreadable, totalBacklog };
}
