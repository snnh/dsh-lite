/**
 * Memory retention of truncated output: a bounded result must not keep the huge
 * source string alive through a V8 sliced-string parent. Scans a large input,
 * retains only its truncated prefix, forces full GC, and checks heap usage
 * returns near baseline.
 */
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'
import { truncateWithoutSplittingSurrogatePair } from '../src/index.ts'

setFlagsFromString('--expose-gc')
const collect = runInNewContext('gc') as () => void
const INPUT_CHARS = 32 * 1024 * 1024
const RETAINED_LIMIT = INPUT_CHARS / 4

function fullGc(): void {
  collect()
  collect()
}

it('drops the large source string behind a truncated prefix', () => {
  let retained = ''
  fullGc()
  const before = process.memoryUsage().heapUsed
  ;(() => {
    const source = 'x'.repeat(INPUT_CHARS)
    retained = truncateWithoutSplittingSurrogatePair(source, 16_000)
  })()
  fullGc()
  const bytes = process.memoryUsage().heapUsed - before
  expect(retained).toHaveLength(16_000)
  expect(retained.startsWith('x')).toBe(true)
  expect(bytes).toBeLessThan(RETAINED_LIMIT)
})
