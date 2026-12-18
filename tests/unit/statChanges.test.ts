import { describe, expect, it } from 'vitest'
import { keyChanges, sumModLines } from '@shared/statChanges'

describe('respec and gem change summaries', () => {
  it('adds up passive lines of the same kind', () => {
    expect(
      sumModLines(['+10% increased Energy Shield', '+10% increased Energy Shield', '+5 to Intelligence', 'Adds 2 to 4 Fire Damage', 'Adds 2 to 4 Fire Damage', ''])
    ).toEqual([
      { text: '+20% increased Energy Shield', count: 2 },
      { text: '+5 to Intelligence', count: 1 },
      { text: 'Adds 2 to 4 Fire Damage', count: 2 }
    ])
  })

  it('keeps the key numbers that really move, in a fixed order', () => {
    const d = (before: number, after: number) => ({ before, after, delta: after - before })
    expect(keyChanges({ Life: d(1000, 1000.2), FireResist: d(75, 60), CombinedDPS: d(1000, 1200), Foo: d(1, 2) })).toEqual([
      { key: 'CombinedDPS', before: 1000, after: 1200, delta: 200 },
      { key: 'FireResist', before: 75, after: 60, delta: -15 }
    ])
    expect(keyChanges(null)).toEqual([])
  })
})
