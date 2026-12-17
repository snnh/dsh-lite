// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import {
  BYTES_PER_MEGABYTE, createFpsSampler, FPS_DROP_THRESHOLD_MS, FPS_WINDOW_SIZE, formatCount, formatDecimal,
  formatFps, formatMegabytes, formatMilliseconds, formatTimestamp, readDomNodeCount, readPerformanceMemory,
} from '../src/client/metrics.ts'

afterEach(() => {
  Reflect.deleteProperty(performance, 'memory')
})

describe('browser metrics helpers', () => {
  it('reports zeroed frame statistics before the first interval', () => {
    const sampler = createFpsSampler()
    expect(sampler.stats()).toEqual({ fps50: 0, fps95: 0, droppedFrames: 0, sampleCount: 0 })
    sampler.record(123)
    expect(sampler.stats()).toEqual({ fps50: 0, fps95: 0, droppedFrames: 0, sampleCount: 0 })
  })

  it('computes median and p95 frame rates from frame intervals', () => {
    const steady = createFpsSampler()
    for (const timestamp of [0, 16, 32, 48]) steady.record(timestamp)
    expect(steady.stats()).toEqual({ fps50: 63, fps95: 63, droppedFrames: 0, sampleCount: 3 })
    const mixed = createFpsSampler()
    for (const timestamp of [0, 10, 30, 70, 120]) mixed.record(timestamp)
    expect(mixed.stats()).toEqual({ fps50: 25, fps95: 20, droppedFrames: 2, sampleCount: 4 })
    expect(FPS_DROP_THRESHOLD_MS).toBe(33)
  })

  it('keeps the last 300 intervals while accumulating dropped frames', () => {
    const sampler = createFpsSampler()
    sampler.record(0)
    sampler.record(100)
    let timestamp = 100
    for (let index = 0; index <= FPS_WINDOW_SIZE + 4; index += 1) {
      timestamp += 16
      sampler.record(timestamp)
    }
    const stats = sampler.stats()
    expect(stats.sampleCount).toBe(FPS_WINDOW_SIZE)
    expect(stats.droppedFrames).toBe(1)
    expect(stats.fps50).toBe(63)
    expect(FPS_WINDOW_SIZE).toBe(300)
  })

  it('formats memory, counts, durations, and timestamps', () => {
    expect(formatDecimal(12.345, 1)).toBe('12.3')
    expect(formatDecimal(Number.NaN)).toBe('0')
    expect(formatMegabytes(512 * BYTES_PER_MEGABYTE)).toBe('512')
    expect(formatMegabytes(1.5 * BYTES_PER_MEGABYTE)).toBe('1.5')
    expect(formatCount(4.6)).toBe('5')
    expect(formatFps(59.94)).toBe('59.9')
    expect(formatMilliseconds(120.5)).toBe('120.5')
    expect(formatTimestamp(1_700_000_000_000, 'en').length).toBeGreaterThan(0)
    expect(formatTimestamp(1_700_000_000_000, 'not a locale tag!').length).toBeGreaterThan(0)
  })

  it('reads DOM nodes and guarded performance.memory', () => {
    expect(readDomNodeCount()).toBe(document.getElementsByTagName('*').length)
    expect(readPerformanceMemory()).toBeUndefined()
    Object.defineProperty(performance, 'memory', {
      configurable: true,
      value: { usedJSHeapSize: 1024, totalJSHeapSize: 2048, jsHeapSizeLimit: 4096 },
    })
    expect(readPerformanceMemory()).toEqual({ usedBytes: 1024, limitBytes: 4096 })
    Object.defineProperty(performance, 'memory', {
      configurable: true,
      value: { usedJSHeapSize: Number.NaN, jsHeapSizeLimit: 4096 },
    })
    expect(readPerformanceMemory()).toBeUndefined()
    Object.defineProperty(performance, 'memory', {
      configurable: true,
      value: { usedJSHeapSize: -1, jsHeapSizeLimit: 4096 },
    })
    expect(readPerformanceMemory()).toBeUndefined()
    Object.defineProperty(performance, 'memory', {
      configurable: true,
      value: { usedJSHeapSize: 1, jsHeapSizeLimit: 0 },
    })
    expect(readPerformanceMemory()).toBeUndefined()
  })
})
