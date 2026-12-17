import { describe, expect, it } from 'vitest'
import { nodesInAnswer } from '@shared/treeFocus'

describe('passive nodes in an AI answer', () => {
  it('takes the nodes the AI tested and the (#id) it wrote', () => {
    const r = nodesInAnswer('Take Heavy Buffer (#12345), then drop Dexterity (#678).', [
      { name: 'test_passive_change', args: { add: ['#12345', 'Precise Point'], remove: ['678'] }, ok: true },
      { name: 'test_passive_change', args: { add: ['#99999'] }, ok: false },
      { name: 'gem_info', args: { name: 'Multishot' }, ok: true }
    ])
    expect(r.ids.sort((a, b) => a - b)).toEqual([678, 12345])
    expect(r.names).toEqual(['Precise Point'])
  })

  it('nothing when the answer is not about passives', () => {
    expect(nodesInAnswer('Get your fire resistance to 75%. +40 life on the helmet.', [])).toEqual({ ids: [], names: [] })
  })
})
