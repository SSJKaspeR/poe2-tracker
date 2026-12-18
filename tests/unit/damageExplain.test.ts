import { describe, expect, it } from 'vitest'
import { explainDamage } from '@shared/damageExplain'

describe('why these stats: damage gained as extra or converted', () => {
  it('chaos gained from all damage: base damage of any type counts', () => {
    const lines = explainDamage({
      skill: 'Shadow Assault',
      types: [
        { type: 'Chaos', share: 0.79 },
        { type: 'Lightning', share: 0.13 },
        { type: 'Physical', share: 0.05 }
      ],
      gains: [{ kind: 'gain', from: 'All', to: 'Chaos', pct: 370, sources: ['Into the Breach'] }]
    })
    expect(lines[0]).toBe(
      '79% of your hits are Chaos, gained as extra from all your damage (Into the Breach): base damage of any type raises it, so the biggest flat damage (often elemental) is worth the most.'
    )
    expect(lines).toHaveLength(1)
  })

  it('conversion and small gains; nothing to say for a plain build', () => {
    const lines = explainDamage({
      skill: 'X',
      types: [{ type: 'Fire', share: 1 }],
      gains: [
        { kind: 'convert', from: 'Physical', to: 'Fire', pct: 60, sources: [] },
        { kind: 'gain', from: 'All', to: 'Cold', pct: 5, sources: [] }
      ]
    })
    expect(lines).toEqual(['60% of your Physical damage is converted to Fire: those stats still count, then get your Fire bonuses.'])
    expect(explainDamage({ skill: 'X', types: [{ type: 'Physical', share: 1 }], gains: [] })).toEqual([])
  })
})
