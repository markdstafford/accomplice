import { PerformanceObserver } from 'node:perf_hooks';
import type { GateDiagnostic } from './permit.js';

type Telemetry = {
  mainLoopGapMs: number | null;
  mainLoopSampleAgeMs: number | null;
  mainGcMs: number | null;
  mainGcCoverage: 'complete' | 'partial' | 'unavailable';
  rssBytes: number | null;
  mainHeapUsedBytes: number | null;
  memorySampleAgeMs: number | null;
};
export type PublicationDiagnostic = GateDiagnostic & Telemetry;

/** Project only the declared fields across the worker log boundary. */
export function publicationDiagnostic(
  event: GateDiagnostic,
  telemetry?: SharedArrayBuffer,
): PublicationDiagnostic {
  const { code, writerWaitMs, readerState, readerKind, heldMs, queuedMs } =
    event;
  return {
    code,
    writerWaitMs,
    readerState,
    readerKind,
    heldMs,
    queuedMs,
    ...gateTelemetryAt(telemetry),
  };
}

const interval = 100;
const scale = 1000;
const tick = () => BigInt(Math.floor(performance.now() * scale));

// Numeric data only. An odd sequence is an interrupted publication: the
// worker never waits for the main thread to finish a sample.
export function samplePublicationTelemetry() {
  const buffer = new SharedArrayBuffer(7 * BigInt64Array.BYTES_PER_ELEMENT);
  const sample = new BigInt64Array(buffer);
  let prior = tick();
  let gcAvailable = false;
  let gcMs = 0;
  const gc = new PerformanceObserver((list) => {
    // Only attribute observations delivered within this heartbeat period.
    // Buffered observations cannot certify complete GC coverage of a stall.
    for (const entry of list.getEntries().slice(-64))
      if (entry.startTime >= Number(prior) / scale) gcMs += entry.duration;
  });
  if (PerformanceObserver.supportedEntryTypes.includes('gc')) {
    gc.observe({ entryTypes: ['gc'] });
    gcAvailable = true;
  }
  const timer = setInterval(() => {
    const at = tick();
    const memory = process.memoryUsage();
    Atomics.add(sample, 0, 1n);
    Atomics.store(sample, 1, at);
    Atomics.store(sample, 2, at - prior - BigInt(interval * scale));
    Atomics.store(
      sample,
      3,
      gcAvailable ? BigInt(Math.round(gcMs * scale)) : -1n,
    );
    Atomics.store(sample, 4, BigInt(memory.rss));
    Atomics.store(sample, 5, BigInt(memory.heapUsed));
    Atomics.store(sample, 6, tick());
    Atomics.add(sample, 0, 1n);
    prior = at;
    gcMs = 0;
  }, interval);
  timer.unref();
  return {
    buffer,
    close: () => {
      clearInterval(timer);
      gc.disconnect();
    },
  };
}

export function gateTelemetryAt(buffer?: SharedArrayBuffer): Telemetry {
  const missing: Telemetry = {
    mainLoopGapMs: null,
    mainLoopSampleAgeMs: null,
    mainGcMs: null,
    mainGcCoverage: 'unavailable',
    rssBytes: null,
    mainHeapUsedBytes: null,
    memorySampleAgeMs: null,
  };
  if (!buffer) return missing;
  const sample = new BigInt64Array(buffer);
  const sequence = Atomics.load(sample, 0);
  if (!sequence || sequence % 2n) return missing;
  const at = Atomics.load(sample, 1);
  const gap = Atomics.load(sample, 2);
  const gc = Atomics.load(sample, 3);
  const rss = Atomics.load(sample, 4);
  const heap = Atomics.load(sample, 5);
  const memory = Atomics.load(sample, 6);
  if (sequence !== Atomics.load(sample, 0)) return missing;
  const now = tick();
  const age = Number(now - at) / scale;
  return {
    mainLoopGapMs: Math.max(0, Number(gap) / scale, age - interval),
    mainLoopSampleAgeMs: age,
    mainGcMs: gc < 0n ? null : Number(gc) / scale,
    mainGcCoverage: gc < 0n ? 'unavailable' : 'partial',
    rssBytes: Number(rss),
    mainHeapUsedBytes: Number(heap),
    memorySampleAgeMs: Number(now - memory) / scale,
  };
}
