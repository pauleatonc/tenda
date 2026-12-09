import { describe, expect, it } from 'vitest'

import { mapPool } from '../mapPool'

describe('mapPool', () => {
  it('preserves order with limited concurrency', async () => {
    const started: number[] = []
    const active: number[] = []
    let peak = 0

    const results = await mapPool([10, 20, 30, 40, 50], 2, async (value, index) => {
      started.push(index)
      active.push(index)
      peak = Math.max(peak, active.length)
      await new Promise((resolve) => setTimeout(resolve, 15 - index))
      active.splice(active.indexOf(index), 1)
      return value * 2
    })

    expect(results).toEqual([20, 40, 60, 80, 100])
    expect(peak).toBeLessThanOrEqual(2)
    expect(started).toHaveLength(5)
  })

  it('returns an empty array for empty input', async () => {
    expect(await mapPool([], 3, async (value) => value)).toEqual([])
  })

  it('clamps concurrency to at least one', async () => {
    const results = await mapPool(['a', 'b'], 0, async (value) => value.toUpperCase())
    expect(results).toEqual(['A', 'B'])
  })
})
