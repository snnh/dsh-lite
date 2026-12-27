/** A bounded message source summary must not pin the large caller string. */
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'
import { boundContextSummary } from '../src/message.ts'

setFlagsFromString('--expose-gc')
const collect = runInNewContext('gc') as () => void
const INPUT_CHARS = 32 * 1024 * 1024
const RETAINED_LIMIT = INPUT_CHARS / 4

function fullGc(): void {
  collect()
  collect()
}

it('drops the large source string behind a bounded context summary', () => {
  let retained = ''
  fullGc()
  const before = process.memoryUsage().heapUsed
  ;(() => {
    const source = 'y'.repeat(INPUT_CHARS)
    retained = boundContextSummary(source)
  })()
  fullGc()
  const bytes = process.memoryUsage().heapUsed - before
  expect(retained).toHaveLength(120)
  expect(retained.endsWith('…')).toBe(true)
  expect(bytes).toBeLessThan(RETAINED_LIMIT)
})
