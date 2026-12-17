/**
 * Browser-local performance readings and display formatting for the runtime
 * governor panel: a sliding-window frame-rate sampler, heap availability,
 * DOM node count, and deterministic number formatting.
 */

import { useEffect, useState } from 'react'

declare global {
  interface Performance {
    readonly memory?: {
      readonly usedJSHeapSize: number
      readonly totalJSHeapSize?: number
      readonly jsHeapSizeLimit: number
    }
  }
}

/** Bytes in one binary megabyte, matching the Host memory sample units. */
export const BYTES_PER_MEGABYTE = 1024 * 1024
/** Number of recent frame intervals retained by the FPS sampler. */
export const FPS_WINDOW_SIZE = 300
/** Frame intervals above this duration count as dropped frames (below 30 fps). */
export const FPS_DROP_THRESHOLD_MS = 33
/** Interval between browser-metric UI publications while sampling. */
export const FPS_UI_INTERVAL_MS = 1000

const DEFAULT_FRAME_INTERVAL_MS = 16.67

/** Windowed frame-rate statistics from rAF frame intervals. */
export interface FpsStats {
  /** Median frame rate rounded to whole frames per second. */
  readonly fps50: number
  /** Frame rate at the 95th percentile interval rounded to whole frames per second. */
  readonly fps95: number
  /** Cumulative frame intervals longer than {@link FPS_DROP_THRESHOLD_MS}. */
  readonly droppedFrames: number
  /** Number of frame intervals in the sliding window. */
  readonly sampleCount: number
}

/** Browser-local readings shown beside the Host snapshot. */
export interface BrowserMetrics {
  readonly heapUsedBytes: number | undefined
  readonly heapLimitBytes: number | undefined
  readonly domNodes: number | undefined
  readonly fps50: number
  readonly fps95: number
  readonly droppedFrames: number
  readonly frameSamples: number
}

/** Sliding-window sampler over requestAnimationFrame timestamps. */
export interface FpsSampler {
  /**
   * Record one animation-frame timestamp and its interval from the previous frame.
   * @param timestamp - rAF timestamp in milliseconds.
   */
  record(timestamp: number): void
  /**
   * Compute the current windowed statistics.
   * @returns median and p95 frame rates, cumulative dropped frames, and window sample count.
   */
  stats(): FpsStats
}

function computeFpsStats(intervals: readonly number[], droppedFrames: number): FpsStats {
  if (intervals.length === 0) return { fps50: 0, fps95: 0, droppedFrames: 0, sampleCount: 0 }
  const sorted = [...intervals].sort((left, right) => left - right)
  const p50Interval = sorted[Math.floor(sorted.length * 0.5)] ?? DEFAULT_FRAME_INTERVAL_MS
  const p95Interval = sorted[Math.floor(sorted.length * 0.95)] ?? DEFAULT_FRAME_INTERVAL_MS
  return {
    fps50: Math.round(1000 / Math.max(1, p50Interval)),
    fps95: Math.round(1000 / Math.max(1, p95Interval)),
    droppedFrames,
    sampleCount: intervals.length,
  }
}

/**
 * Create one frame-interval sampler keeping the last 300 intervals.
 * @returns the sampler.
 */
export function createFpsSampler(): FpsSampler {
  let lastTimestamp: number | undefined
  let droppedFrames = 0
  const intervals: number[] = []
  return {
    record(timestamp) {
      if (lastTimestamp !== undefined) {
        const interval = timestamp - lastTimestamp
        intervals.push(interval)
        if (intervals.length > FPS_WINDOW_SIZE) intervals.shift()
        if (interval > FPS_DROP_THRESHOLD_MS) droppedFrames += 1
      }
      lastTimestamp = timestamp
    },
    stats() {
      return computeFpsStats(intervals, droppedFrames)
    },
  }
}

/**
 * Count document elements.
 * @returns the element count, or undefined outside a document.
 */
export function readDomNodeCount(): number | undefined {
  if (typeof document === 'undefined') return undefined
  return document.getElementsByTagName('*').length
}

/**
 * Read Chromium heap sizes when the browser exposes `performance.memory`.
 * @returns heap used and limit bytes, or undefined when unavailable or malformed.
 */
export function readPerformanceMemory(): { readonly usedBytes: number; readonly limitBytes: number } | undefined {
  if (typeof performance === 'undefined') return undefined
  const memory = performance.memory
  if (memory === undefined) return undefined
  const { usedJSHeapSize, jsHeapSizeLimit } = memory
  if (!Number.isFinite(usedJSHeapSize) || !Number.isFinite(jsHeapSizeLimit)) return undefined
  if (usedJSHeapSize < 0 || jsHeapSizeLimit <= 0) return undefined
  return { usedBytes: usedJSHeapSize, limitBytes: jsHeapSizeLimit }
}

const EMPTY_FPS_STATS: FpsStats = { fps50: 0, fps95: 0, droppedFrames: 0, sampleCount: 0 }

function readBrowserMetrics(stats: FpsStats): BrowserMetrics {
  const memory = readPerformanceMemory()
  return {
    heapUsedBytes: memory?.usedBytes,
    heapLimitBytes: memory?.limitBytes,
    domNodes: readDomNodeCount(),
    fps50: stats.fps50,
    fps95: stats.fps95,
    droppedFrames: stats.droppedFrames,
    frameSamples: stats.sampleCount,
  }
}

/**
 * Sample browser heap, DOM node count, and frame intervals while live sampling is active.
 * @param live - whether frame sampling is running.
 * @returns the latest browser readings.
 */
export function useBrowserMetrics(live: boolean): BrowserMetrics {
  const [metrics, setMetrics] = useState<BrowserMetrics>(() => readBrowserMetrics(EMPTY_FPS_STATS))
  useEffect(() => {
    if (!live) return
    if (typeof requestAnimationFrame !== 'function' || typeof cancelAnimationFrame !== 'function') return
    const sampler = createFpsSampler()
    let frame: number | undefined
    let nextPublishAt: number | undefined
    const tick = (timestamp: number): void => {
      sampler.record(timestamp)
      if (nextPublishAt === undefined) {
        nextPublishAt = timestamp + FPS_UI_INTERVAL_MS
      } else if (timestamp >= nextPublishAt) {
        nextPublishAt = timestamp + FPS_UI_INTERVAL_MS
        setMetrics(readBrowserMetrics(sampler.stats()))
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
    }
  }, [live])
  return metrics
}

function trimTrailingZeros(text: string): string {
  return text.includes('.') ? text.replace(/\.?0+$/u, '') : text
}

/**
 * Format a finite number with at most the requested fraction digits.
 * @param value - numeric value.
 * @param fractionDigits - maximum fraction digits.
 * @returns the trimmed decimal text.
 */
export function formatDecimal(value: number, fractionDigits = 1): string {
  if (!Number.isFinite(value)) return '0'
  return trimTrailingZeros(value.toFixed(fractionDigits))
}

/**
 * Format a byte count in binary megabytes.
 * @param bytes - byte count.
 * @returns decimal megabytes without the unit.
 */
export function formatMegabytes(bytes: number): string {
  return formatDecimal(bytes / BYTES_PER_MEGABYTE, 1)
}

/**
 * Format a whole count for tabular display.
 * @param value - numeric value.
 * @returns rounded decimal text.
 */
export function formatCount(value: number): string {
  return formatDecimal(value, 0)
}

/**
 * Format a frame rate.
 * @param value - frames per second.
 * @returns decimal frames per second without the unit.
 */
export function formatFps(value: number): string {
  return formatDecimal(value, 1)
}

/**
 * Format a duration in milliseconds.
 * @param value - duration in milliseconds.
 * @returns decimal milliseconds without the unit.
 */
export function formatMilliseconds(value: number): string {
  return formatDecimal(value, 1)
}

/**
 * Format an epoch timestamp in the active UI language.
 * @param timestamp - milliseconds since epoch.
 * @param locale - active UI locale tag.
 * @returns a localized date and time.
 */
export function formatTimestamp(timestamp: number, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).format(timestamp)
  } catch {
    // Unsupported locale tags fall back to a fixed numeric date-time form.
    return new Date(timestamp).toISOString().replace('T', ' ').slice(0, 19)
  }
}
