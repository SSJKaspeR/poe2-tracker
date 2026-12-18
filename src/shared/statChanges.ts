/**
 * The key numbers of a change (passive respec, support swap…), before → after, for the
 * visual bars: damage, effective HP, life, energy shield, resistances, Spirit…
 */
export interface KeyChange {
  key: string
  before: number
  after: number
  delta: number
}

export const KEY_STATS = [
  'CombinedDPS',
  'TotalEHP',
  'Life',
  'EnergyShield',
  'Mana',
  'Spirit',
  'FireResist',
  'ColdResist',
  'LightningResist',
  'ChaosResist',
  'Armour',
  'Evasion',
  'EffectiveMovementSpeedMod'
] as const

export function keyChanges(diff: Record<string, { before: number; after: number; delta: number }> | undefined | null): KeyChange[] {
  if (!diff) return []
  const out: KeyChange[] = []
  for (const key of KEY_STATS) {
    const d = diff[key]
    if (!d) continue
    // Ignore noise (rounding, tiny regen changes).
    const rel = d.before !== 0 ? Math.abs(d.delta / d.before) : Math.abs(d.delta)
    if (Math.abs(d.delta) < 1e-6 || rel < 0.001) continue
    out.push({ key, before: d.before, after: d.after, delta: d.delta })
  }
  return out
}

/**
 * Passive node lines added up: "+10% increased Energy Shield" twice → "+20% increased Energy
 * Shield". Lines with several numbers, or none, are kept as they are (counted when repeated).
 */
export function sumModLines(lines: string[]): { text: string; count: number }[] {
  const groups = new Map<string, { template: string; sum: number; count: number; plain: boolean; text: string }>()
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    const nums = line.match(/-?\d+(?:\.\d+)?/g) ?? []
    if (nums.length === 1) {
      const template = line.replace(/-?\d+(?:\.\d+)?/, '#')
      const g = groups.get(template)
      if (g) {
        g.sum += Number(nums[0])
        g.count++
      } else groups.set(template, { template, sum: Number(nums[0]), count: 1, plain: false, text: line })
    } else {
      const g = groups.get(line)
      if (g) g.count++
      else groups.set(line, { template: line, sum: 0, count: 1, plain: true, text: line })
    }
  }
  return [...groups.values()].map((g) => ({
    text: g.plain ? g.text : g.template.replace('#', String(Math.round(g.sum * 100) / 100)),
    count: g.count
  }))
}
