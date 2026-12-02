import type { ItemComparison, ModImpact, StatChange, SupportOptions, TradeWeights, TreeOptions } from '../pob/PobBridge'
import { summarizeImpact } from '../../shared/impact'
import { EXTRA_STAT_LABELS, STAT_LABELS, formatStat } from '../../renderer/src/format'
import type { ChatTool } from './chat'

/**
 * Calculations the AI can ask for while chatting about the build. Everything is computed by
 * Path of Building on the player's build; nothing is changed for real (each test is undone).
 * Results are short English texts with the numbers, for the AI to quote.
 */
export interface BuildCalc {
  /** Equipment slots of the build (e.g. "Helmet", "Body Armour", "Weapon 1"). */
  slots(): string[]
  treeOptions(): Promise<TreeOptions>
  treeSwap(add: number[], remove: number[]): Promise<{ diff: Record<string, StatChange> }>
  supportOptions(tryIds?: string[]): Promise<SupportOptions>
  modImpact(slot: string): Promise<ModImpact>
  tradeWeights(slot: string): Promise<TradeWeights>
  tradePreview(
    slot: string,
    mods: { tradeId: string; text: string; value: number }[],
    keepLines?: string[]
  ): Promise<{ lines: string[]; diff: Record<string, StatChange> }>
  compareItem(itemText: string): Promise<ItemComparison>
  /** Market price in divine of a gem or unique, null when unknown. */
  priceOf(name: string): number | null
}

const SHOWN = [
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
  'EffectiveMovementSpeedMod',
  'Armour',
  'Evasion',
  'PhysicalMaximumHitTaken',
  'ManaPerSecondCost'
]

/** "Total DPS 10,000 → 11,200 (+12%); Fire res 75% → 60%" + readable summary. */
export function describeDiff(diff: Record<string, StatChange>, before: Record<string, number> = {}): string {
  const changes = SHOWN.filter((k) => diff[k] && Math.abs(diff[k]!.delta) > 1e-6).map((k) => {
    const d = diff[k]!
    const pct = d.before ? ` (${d.delta > 0 ? '+' : ''}${((d.delta / Math.abs(d.before)) * 100).toFixed(1)}%)` : ''
    const label = k === 'ManaPerSecondCost' ? 'Mana cost per second' : (STAT_LABELS[k] ?? EXTRA_STAT_LABELS[k] ?? k)
    return `${label} ${formatStat(k, d.before)} → ${formatStat(k, d.after)}${pct}`
  })
  if (!changes.length) return 'No change to the key stats.'
  const summary = summarizeImpact(diff, before).lines.map((l) => l.text)
  return `${changes.join('; ')}${summary.length ? `\nIn short: ${summary.join(', ')}` : ''}`
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

function findByName<T extends { name: string }>(list: T[], name: unknown): T | undefined {
  const n = norm(String(name ?? ''))
  return list.find((x) => norm(x.name) === n) ?? list.find((x) => norm(x.name).includes(n) && n.length >= 4)
}

/** A tree node by "#id", "Name (#id)" or a name used by only one node. */
function findNode<T extends { id: number; name: string }>(list: T[], arg: string): T | string {
  const id = /#(\d+)\)?\s*$/.exec(arg)?.[1] ?? (/^\d+$/.test(arg.trim()) ? arg.trim() : null)
  if (id) return list.find((x) => x.id === Number(id)) ?? `no node #${id} here`
  const n = norm(arg)
  const same = list.filter((x) => norm(x.name) === n)
  if (same.length === 1) return same[0]!
  if (same.length > 1) return `several nodes are named "${arg}": use its #id (${same.map((x) => `#${x.id}`).join(', ')})`
  return `"${arg}" is not in the list`
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.map(String).filter(Boolean) : typeof v === 'string' && v ? [v] : []
}

function slotArg(calc: BuildCalc, v: unknown): string {
  const slots = calc.slots()
  const s = slots.find((x) => norm(x) === norm(String(v ?? '')))
  if (!s) throw new Error(`Unknown slot "${String(v)}". Slots: ${slots.join(', ')}`)
  return s
}

export function buildTools(calc: BuildCalc): ChatTool[] {
  let tree: TreeOptions | null = null
  const treeData = async () => (tree ??= await calc.treeOptions())
  let supports: SupportOptions | null = null
  const supportData = async () => (supports ??= await calc.supportOptions())
  const weights = new Map<string, TradeWeights>()
  const weightsOf = async (slot: string) => {
    let w = weights.get(slot)
    if (!w) {
      w = await calc.tradeWeights(slot)
      weights.set(slot, w)
    }
    return w
  }

  return [
    {
      name: 'passive_options',
      description:
        'Passive tree: the best nodes reachable within 5 points (gain per point, path included) and the allocated nodes that bring the least. Call it before suggesting passive changes. Refer to nodes by their #id (several small nodes share a name).',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      async run() {
        const t = await treeData()
        const p = t.points
        const out = [`Points: ${p.used} used of ${p.available} available (${Math.max(0, p.available - p.used)} unspent).`, '', 'Best reachable nodes:']
        const adds = [...t.adds].sort((a, b) => score(b.diff) / b.cost - score(a.diff) / a.cost).slice(0, 12)
        for (const a of adds) out.push(`- ${a.name} (#${a.id}) [${a.kind}, ${a.cost} point${a.cost > 1 ? 's' : ''}]: ${a.stats.slice(0, 2).join(' / ')} → ${describeDiff(a.diff, t.before)}`)
        out.push('', 'Allocated nodes bringing the least (removing them frees points):')
        const removes = [...t.removes].sort((a, b) => score(b.diff) - score(a.diff)).slice(0, 8)
        for (const r of removes) out.push(`- ${r.name} (#${r.id}) [frees ${r.cost}]: removing it → ${describeDiff(r.diff, t.before)}`)
        return out.join('\n')
      }
    },
    {
      name: 'test_passive_change',
      description:
        'Calculates a passive tree change on the build: nodes to take (their path is included) and nodes to remove, together. Nodes come from passive_options.',
      parameters: {
        type: 'object',
        properties: {
          add: { type: 'array', items: { type: 'string' }, description: 'Nodes to take, as "#id" from passive_options' },
          remove: { type: 'array', items: { type: 'string' }, description: 'Allocated nodes to remove, as "#id" from passive_options' }
        },
        additionalProperties: false
      },
      async run(args) {
        const t = await treeData()
        const addIds = new Set<number>()
        const removeIds = new Set<number>()
        const problems: string[] = []
        let cost = 0
        let freed = 0
        for (const arg of strings(args.add)) {
          const a = findNode(t.adds, arg)
          if (typeof a === 'string') problems.push(a)
          else {
            a.pathIds.forEach((id) => addIds.add(id))
            cost += a.cost
          }
        }
        for (const arg of strings(args.remove)) {
          const r = findNode(t.removes, arg)
          if (typeof r === 'string') problems.push(r)
          else {
            r.ids.forEach((id) => removeIds.add(id))
            freed += r.cost
          }
        }
        if (problems.length) return `Not in passive_options (call it first): ${problems.join('; ')}`
        if (!addIds.size && !removeIds.size) return 'Nothing to test: give nodes to add and/or remove.'
        const res = await calc.treeSwap([...addIds], [...removeIds])
        return `Takes ~${cost} point(s), frees ~${freed}.\n${describeDiff(res.diff, t.before)}`
      }
    },
    {
      name: 'support_options',
      description:
        'Support gems of the main skill: what each current support brings, the strongest compatible supports not used elsewhere (each support gem can be used once per character in PoE 2; supports have no attribute requirement), and better replacements already found.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      async run() {
        const s = await supportData()
        if (!s.skill) return 'No skill gem in the main skill group: nothing to test.'
        const out = [`Main skill: ${s.skill}`, '', 'Current supports (what removing each would cost — the diff goes from without to with):']
        for (const c of s.current) out.push(`- ${c.name}${c.family ? ` (family ${c.family})` : ''}: ${describeDiff(c.diff, s.before)}`)
        out.push('', 'Best supports not used (as an extra support):')
        const cand = [...s.candidates].sort((a, b) => score(b.diff) - score(a.diff)).slice(0, 12)
        for (const c of cand) {
          const price = c.lineage ? calc.priceOf(c.name) : null
          out.push(
            `- ${c.name}${c.family ? ` (family ${c.family})` : ''}${c.lineage ? `, lineage${price !== null ? `, ~${price.toFixed(1)} div` : ''}` : ''}: ${describeDiff(c.diff, s.before)}`
          )
        }
        if (s.swaps.length) {
          out.push('', 'Replacements found:')
          for (const w of s.swaps.slice(0, 5)) out.push(`- ${w.remove} → ${w.add}: ${describeDiff(w.diff, s.before)}`)
        }
        return out.join('\n')
      }
    },
    {
      name: 'test_support_swap',
      description: 'Calculates replacing one current support of the main skill by another support (names from support_options).',
      parameters: {
        type: 'object',
        properties: { remove: { type: 'string' }, add: { type: 'string' } },
        required: ['remove', 'add'],
        additionalProperties: false
      },
      async run(args) {
        const s = await supportData()
        const cand = findByName(s.candidates, args.add)
        if (!cand) return `"${String(args.add)}" is not a compatible support from support_options.`
        const cur = findByName(s.current, args.remove)
        if (!cur) return `"${String(args.remove)}" is not a current support. Current: ${s.current.map((c) => c.name).join(', ')}`
        const tried = await calc.supportOptions([cand.id])
        const swap = tried.swaps.find((w) => norm(w.remove) === norm(cur.name) && norm(w.add) === norm(cand.name))
        if (!swap) return `Could not calculate ${cur.name} → ${cand.name}.`
        return `${cur.name} → ${cand.name}: ${describeDiff(swap.diff, tried.before)}`
      }
    },
    {
      name: 'item_lines',
      description: "Lines of the item equipped in a slot, and what each line brings to the build (calculated by removing it). Shows what a replacement must keep.",
      parameters: { type: 'object', properties: { slot: { type: 'string' } }, required: ['slot'], additionalProperties: false },
      async run(args) {
        const slot = slotArg(calc, args.slot)
        const m = await calc.modImpact(slot)
        const it = m.items.find((i) => i.slot === slot)
        if (!it) return `Nothing equipped in ${slot}.`
        const out = [`${slot}: ${it.item} (${it.rarity})`]
        for (const l of it.lines) out.push(`- ${l.kind === 'implicit' ? '(implicit) ' : ''}${l.text}: ${describeDiff(l.diff, m.before)}`)
        return out.join('\n')
      }
    },
    {
      name: 'slot_stat_options',
      description:
        'For a slot: the stats that can roll there on a rare, ranked by how much they help this build at a typical value. Use the ids with test_item_stats.',
      parameters: { type: 'object', properties: { slot: { type: 'string' } }, required: ['slot'], additionalProperties: false },
      async run(args) {
        const slot = slotArg(calc, args.slot)
        const w = await weightsOf(slot)
        const top = [...w.weights].sort((a, b) => b.score - a.score).slice(0, 15)
        if (!top.length) return `No stat data for ${slot}.`
        return [`Stats for ${slot}${w.base ? ` (base ${w.base})` : ''}, best first:`, ...top.map((x) => `- id ${x.tradeId}: ${x.text} (typical ${x.typical})`)].join(
          '\n'
        )
      }
    },
    {
      name: 'test_item_stats',
      description:
        'Calculates a rare item with the given stats in a slot, replacing the current item. Stat ids come from slot_stat_options. By default the resistances of the current item are kept (set keep_resistances false to drop them).',
      parameters: {
        type: 'object',
        properties: {
          slot: { type: 'string' },
          stats: {
            type: 'array',
            items: { type: 'object', properties: { id: { type: 'string' }, value: { type: 'number' } }, required: ['id', 'value'] }
          },
          keep_resistances: { type: 'boolean' }
        },
        required: ['slot', 'stats'],
        additionalProperties: false
      },
      async run(args) {
        const slot = slotArg(calc, args.slot)
        const w = await weightsOf(slot)
        const mods: { tradeId: string; text: string; value: number }[] = []
        const unknown: string[] = []
        for (const s of Array.isArray(args.stats) ? (args.stats as { id?: unknown; value?: unknown }[]) : []) {
          const found = w.weights.find((x) => x.tradeId === String(s.id))
          const value = Number(s.value)
          if (!found || !Number.isFinite(value)) unknown.push(String(s.id))
          else mods.push({ tradeId: found.tradeId, text: found.text, value })
        }
        if (unknown.length) return `Unknown stat ids for ${slot} (use slot_stat_options): ${unknown.join(', ')}`
        if (!mods.length) return 'No stats given.'
        let keep: string[] = []
        if (args.keep_resistances !== false) {
          const m = await calc.modImpact(slot)
          keep = (m.items.find((i) => i.slot === slot)?.lines ?? []).filter((l) => /Resistance/i.test(l.text)).map((l) => l.text)
        }
        const res = await calc.tradePreview(slot, mods, keep)
        return `Item tested: ${res.lines.join(' | ')}\n${describeDiff(res.diff)}`
      }
    },
    {
      name: 'compare_item',
      description: 'Compares an item the player pasted (text copied in game with Ctrl+C) with what is equipped in its slot.',
      parameters: {
        type: 'object',
        properties: { item_text: { type: 'string', description: 'The full item text as pasted' } },
        required: ['item_text'],
        additionalProperties: false
      },
      async run(args) {
        const res = await calc.compareItem(String(args.item_text ?? ''))
        return `${res.item.name} in ${res.slot}: ${describeDiff(res.diff, res.before)}`
      }
    }
  ]
}

/** Rough worth of a change, to sort: damage and survivability in percent. */
function score(diff: Record<string, StatChange>): number {
  const pct = (k: string) => {
    const d = diff[k]
    return d && d.before ? (d.delta / Math.abs(d.before)) * 100 : 0
  }
  return pct('CombinedDPS') + pct('TotalEHP')
}
