import { describe, expect, it } from 'vitest'
import { breakdownText, buildTools, describeDiff, type BuildCalc } from '../../src/core/ai/buildTools'
import type { ModImpact, TreeOptions } from '../../src/core/pob/PobBridge'

const d = (before: number, after: number) => ({ before, after, delta: after - before })
const base = { CombinedDPS: 1000, TotalEHP: 5000, FireResist: 75 }

/** The tools' text for the AI (the picture for the player is checked separately). */
function textTools(tools: ReturnType<typeof buildTools>) {
  return tools.map((t) => ({
    ...t,
    run: async (args: Record<string, unknown>) => {
      const r = await t.run(args)
      return typeof r === 'string' ? r : r.text
    }
  }))
}

function fakeCalc(log: unknown[] = []): BuildCalc {
  return {
    slots: () => ['Helmet', 'Boots'],
    treeOptions: async () => ({
      before: base,
      used: 50,
      level: 60,
      points: { used: 50, available: 82, questPoints: 24, campaignLevel: 62, level: 60, ascendancyUsed: 4 },
      adds: [
        { id: 1, name: 'Small Gain', kind: 'notable', stats: ['5% damage'], cost: 1, diff: { CombinedDPS: d(1000, 1030) }, via: [], pathIds: [1] },
        { id: 3, name: 'Dexterity', kind: 'small', stats: ['+8 to Dexterity'], cost: 2, diff: {}, via: [], pathIds: [3] },
        { id: 4, name: 'Dexterity', kind: 'small', stats: ['+8 to Dexterity'], cost: 4, diff: {}, via: [], pathIds: [4] },
        { id: 2, name: 'Heavy Buffer', kind: 'notable', stats: ['+20% armour'], cost: 3, diff: { TotalEHP: d(5000, 5600) }, via: ['a'], pathIds: [9, 10, 2] }
      ],
      removes: [{ id: 7, name: 'Useless Node', kind: 'notable', stats: [], cost: 2, diff: {}, ids: [7, 8] }]
    }) as TreeOptions,
    treeSwap: async (add, remove) => {
      log.push({ add, remove })
      return { diff: { TotalEHP: d(5000, 5600) } }
    },
    supportOptions: async (tryIds = []) => ({
      skill: 'Cyclone',
      before: base,
      current: [{ index: 1, name: 'Brutality', id: 'b', diff: { CombinedDPS: d(800, 1000) } }],
      candidates: [{ id: 'mt', name: 'Martial Tempo', lineage: false, reqStr: 0, reqDex: 0, reqInt: 0, diff: { CombinedDPS: d(1000, 1150) } }],
      swaps: tryIds.includes('mt') ? [{ remove: 'Brutality', add: 'Martial Tempo', addId: 'mt', diff: { CombinedDPS: d(1000, 1080) } }] : []
    }),
    modImpact: async (slot) => ({
      before: base,
      items: [
        {
          slot,
          item: 'Doom Crown',
          rarity: 'RARE',
          lines: [
            { kind: 'explicit', text: '+40% to Fire Resistance', crafted: false, diff: { FireResist: d(35, 75) } },
            { kind: 'explicit', text: '+60 to maximum Life', crafted: false, diff: {} }
          ]
        }
      ]
    }) as ModImpact,
    tradeWeights: async (slot) => ({ slot, weights: [{ tradeId: 'explicit.life', text: '+# to maximum Life', weight: 1, score: 3, typical: 80 }] }),
    tradePreview: async (_slot, mods, keepLines) => {
      log.push({ mods, keepLines })
      return { lines: [...mods.map((m) => m.text.replace('#', String(m.value))), ...(keepLines ?? [])], diff: { TotalEHP: d(5000, 5300) } }
    },
    compareItem: async (text) => {
      log.push({ compared: text })
      return { slot: 'Boots', item: { name: 'X', rarity: 'UNIQUE' }, before: base, after: base, diff: { TotalEHP: d(5000, 5250) } }
    },
    gemInfo: async (name) =>
      name === 'Brutality I'
        ? {
            found: true,
            name: 'Brutality I',
            support: true,
            tags: 'Support, Physical',
            description: 'Boosts Physical damage.',
            family: 'Brutality',
            requiresSkillTypes: ['Damage', 'Attack'],
            excludesSkillTypes: [],
            fitsMainSkill: true,
            usedOnCharacter: false
          }
        : { found: false, suggestions: ['Brutality I', 'Brutality II'] },
    searchPassives: async () => ({
      total: 2,
      nodes: [
        { id: 50, name: 'Sturdy', kind: 'small', stats: ['+10 to maximum Life'], allocated: true, ascendancy: false },
        { id: 60, name: 'Far Notable', kind: 'notable', stats: ['+30 to maximum Life'], allocated: false, ascendancy: false, cost: 7, pathIds: [61, 62, 60] }
      ]
    }),
    searchUniques: async () => ({
      total: 1,
      uniques: [{ name: "Atziri's Step", base: 'Cinched Boots', itemType: 'boots', levelRequirement: 65, lines: ['30% increased Movement Speed'], text: 'Rarity: Unique\nAtziri' }]
    }),
    priceOf: (name) => (name === "Atziri's Step" ? 12.5 : null)
  }
}

const tool = (calc: BuildCalc, name: string) => textTools(buildTools(calc)).find((t) => t.name === name)!

describe('build calculations for the AI', () => {
  it('describes changes with numbers and percentages', () => {
    expect(describeDiff({ CombinedDPS: d(1000, 1120), FireResist: d(75, 60) })).toBe(
      'Total DPS 1,000 → 1,120 (+12.0%); Fire res 75% → 60% (-20.0%)\nIn short: Fire resistance drops below the cap: 60%, +12% damage'
    )
    expect(describeDiff({})).toBe('No change to the key stats.')
  })

  it('passive options ranked per point; a change takes the whole path', async () => {
    const log: unknown[] = []
    const calc = fakeCalc(log)
    const tools = textTools(buildTools(calc))
    const options = await tools.find((t) => t.name === 'passive_options')!.run({})
    expect(options).toContain('50 used of 82 available (32 unspent)')
    // +12% effective HP for 3 points beats +3% damage for 1.
    expect(options.indexOf('Heavy Buffer')).toBeLessThan(options.indexOf('Small Gain'))
    expect(options).toContain('- Heavy Buffer (#2) [notable, 3 points]')
    const res = await tools.find((t) => t.name === 'test_passive_change')!.run({ add: ['Heavy Buffer (#2)'], remove: ['Useless Node'] })
    expect(log).toEqual([{ add: [9, 10, 2], remove: [7, 8] }])
    expect(res).toContain('Takes ~3 point(s), frees ~2.')
    expect(res).toContain('Effective HP')
    expect(await tools.find((t) => t.name === 'test_passive_change')!.run({ add: ['Made Up Node'] })).toMatch(/Not found.*Made Up Node/)
    expect(await tools.find((t) => t.name === 'test_passive_change')!.run({ add: ['#99'] })).toMatch(/no node #99/)
    expect(await tools.find((t) => t.name === 'test_passive_change')!.run({ add: ['Dexterity'] })).toMatch(/several nodes are named "Dexterity": use its #id \(#3, #4\)/)
  })

  it('with the respec planner: any node by id, lines lost and gained, the whole change', async () => {
    const plans: unknown[] = []
    const calc: BuildCalc = {
      ...fakeCalc(),
      treePlan: async (remove, add) => {
        plans.push({ remove, add })
        return {
          removedIds: [7, 8],
          addedIds: [9, 10, 2],
          lost: ['+5 to Strength', '+5 to Strength'],
          gained: ['+10% increased maximum Life'],
          before: { Life: 1000, TotalEHP: 2000 },
          diff: { Life: { before: 1000, after: 1100, delta: 100 } }
        }
      }
    }
    const tool = textTools(buildTools(calc)).find((t) => t.name === 'test_passive_change')!
    const res = await tool.run({ add: ['#12345'], remove: ['Useless Node'] })
    expect(plans).toEqual([{ remove: [7], add: [12345] }])
    expect(res).toContain('Removes 2 point(s)')
    expect(res).toContain('takes 3')
    expect(res).toContain('Lines lost: +10 to Strength')
    expect(res).toContain('Lines gained: +10% increased maximum Life')
  })

  it('support swap, item lines, slot checks', async () => {
    const calc = fakeCalc()
    expect(await tool(calc, 'test_support_swap').run({ remove: 'Brutality', add: 'Martial Tempo' })).toContain('Brutality → Martial Tempo: Total DPS 1,000 → 1,080')
    expect(await tool(calc, 'test_support_swap').run({ remove: 'Brutality', add: 'Invented Gem' })).toMatch(/not a compatible support/)
    expect(await tool(calc, 'item_lines').run({ slot: 'helmet' })).toContain('Helmet: Doom Crown (RARE)')
    await expect(tool(calc, 'item_lines').run({ slot: 'Ring 3' })).rejects.toThrow('Slots: Helmet, Boots')
  })

  it('item test keeps the current resistances unless told not to', async () => {
    const log: { keepLines?: string[] }[] = []
    const calc = fakeCalc(log)
    const res = await tool(calc, 'test_item_stats').run({ slot: 'Helmet', stats: [{ id: 'explicit.life', value: 90 }] })
    expect(res).toContain('Item tested: +90 to maximum Life | +40% to Fire Resistance')
    expect(log[0]!.keepLines).toEqual(['+40% to Fire Resistance'])
    await tool(calc, 'test_item_stats').run({ slot: 'Helmet', stats: [{ id: 'explicit.life', value: 90 }], keep_resistances: false })
    expect(log[1]!.keepLines).toEqual([])
    expect(await tool(calc, 'test_item_stats').run({ slot: 'Helmet', stats: [{ id: 'made.up', value: 1 }] })).toMatch(/Unknown stat ids/)
  })

  it('game data is looked up, never guessed: gems, passives anywhere on the tree, uniques', async () => {
    const log: unknown[] = []
    const calc = fakeCalc(log)
    const tools = textTools(buildTools(calc))
    const run = (name: string, args: Record<string, unknown>) => tools.find((t) => t.name === name)!.run(args)
    const gem = await run('gem_info', { name: 'Brutality I' })
    expect(gem).toContain('Brutality I — support gem')
    expect(gem).toContain('Supports skills of type: Damage, Attack')
    expect(gem).toContain('Fits the main skill.')
    expect(await run('gem_info', { name: 'Martial Tempo' })).toBe('No gem named "Martial Tempo". Close names: Brutality I, Brutality II')

    const found = await run('search_passives', { query: 'life' })
    expect(found).toContain('- Sturdy (#50) [small, already allocated]')
    expect(found).toContain('- Far Notable (#60) [notable, 7 points away]')
    // A node found by search can be tested, with its whole path.
    expect(await run('test_passive_change', { add: ['#60'] })).toContain('Takes ~7 point(s)')
    expect(log).toContainEqual({ add: [61, 62, 60], remove: [] })

    expect(await run('test_unique', { name: "Atziri's Step" })).toMatch(/search it first/)
    expect(await run('search_uniques', { query: 'movement speed', item_type: 'boots' })).toContain("- Atziri's Step (Cinched Boots, level 65, ~12.5 div): 30% increased Movement Speed")
    expect(await run('test_unique', { name: "atziri's step" })).toContain("Atziri's Step in Boots (average rolls): Effective HP")
  })

  it('build details in words for the AI', () => {
    const text = breakdownText({
      info: {},
      items: [{ slot: 'Weapon 1', name: 'Crude Bow', rarity: 'NORMAL' }],
      offence: { averageHit: 12, usesPerSecond: 0.93, projectiles: 3, damageTypes: [{ type: 'Lightning', average: 9, share: 0.9 }, { type: 'Physical', average: 1, share: 0.1 }] },
      defence: { life: 309, evasion: 7, meleeEvadeChance: 0, maxHits: { Physical: 309, Fire: 206 } },
      tree: { keystones: [], notables: ['Honed Instincts'], ascendancy: [] },
      skills: [{ enabled: true, gems: [{ name: 'Lightning Arrow', level: 5, quality: 0, support: false, enabled: true }, { name: 'Multishot I', level: 1, quality: 0, support: true, enabled: true }] }]
    })
    expect(text).toContain('Main skill damage by type: Lightning 90%, Physical 10%')
    expect(text).toContain('Offence: average hit 12, 0.93 uses per second, 3 projectile(s)')
    expect(text).toContain('Biggest hit survived: Physical 309, Fire 206')
    expect(text).toContain('Skill group: Lightning Arrow (level 5); supports: Multishot I')
    expect(text).toContain('Notables: Honed Instincts')
  })
})
