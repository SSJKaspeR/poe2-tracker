import { keyChanges, sumModLines } from '../../shared/statChanges'
import type {
  BuildBreakdown,
  GemInfo,
  ItemComparison,
  ModImpact,
  PassiveSearchNode,
  StatChange,
  StatMap,
  SupportOptions,
  TradeWeights,
  TreeOptions,
  UniqueInfo
} from '../pob/PobBridge'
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
  /** Any respec: allocated nodes removed with what hangs on them, nodes taken with their path. */
  treePlan?(
    remove: number[],
    add: number[]
  ): Promise<{ removedIds: number[]; addedIds: number[]; lost: string[]; gained: string[]; before: StatMap; diff: Record<string, StatChange> }>
  supportOptions(tryIds?: string[]): Promise<SupportOptions>
  modImpact(slot: string): Promise<ModImpact>
  tradeWeights(slot: string): Promise<TradeWeights>
  tradePreview(
    slot: string,
    mods: { tradeId: string; text: string; value: number }[],
    keepLines?: string[]
  ): Promise<{ lines: string[]; diff: Record<string, StatChange> }>
  compareItem(itemText: string): Promise<ItemComparison>
  gemInfo(name: string): Promise<GemInfo>
  searchPassives(query: string): Promise<{ total: number; nodes: PassiveSearchNode[] }>
  searchUniques(query: string, itemType?: string): Promise<{ total: number; uniques: UniqueInfo[] }>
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
  /** Nodes found by search_passives, so they can be tested too. */
  const searched = new Map<number, PassiveSearchNode>()
  /** Uniques found by search_uniques, by name. */
  const uniques = new Map<string, UniqueInfo>()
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
        'Calculates a passive tree change on the build, all together: nodes to take (their shortest path is included) and allocated nodes to remove (the nodes that hang on them go too). Any node of the tree works, by "#id" (from passive_options, search_passives or the build details).',
      parameters: {
        type: 'object',
        properties: {
          add: { type: 'array', items: { type: 'string' }, description: 'Nodes to take, as "#id"' },
          remove: { type: 'array', items: { type: 'string' }, description: 'Allocated nodes to remove, as "#id"' }
        },
        additionalProperties: false
      },
      async run(args) {
        const t = await treeData()
        // Any node by id: PoB adds the path / the dependent nodes itself.
        if (calc.treePlan) {
          const reachable = [...t.adds, ...[...searched.values()].map((n) => ({ ...n, cost: n.cost ?? 1, pathIds: n.pathIds ?? [n.id] }))]
          const problems: string[] = []
          const resolve = (arg: string, list: { id: number; name: string }[]): number | null => {
            const m = /^#?(\d+)$/.exec(arg.trim())
            if (m) return Number(m[1])
            const n = findNode(list as never, arg) as unknown
            if (typeof n === 'string') {
              problems.push(n)
              return null
            }
            return (n as { id: number }).id
          }
          const add = strings(args.add).map((a) => resolve(a, reachable)).filter((x): x is number => x !== null)
          const remove = strings(args.remove).map((a) => resolve(a, t.removes)).filter((x): x is number => x !== null)
          if (problems.length) return `Not found (use #ids from passive_options or search_passives): ${problems.join('; ')}`
          if (!add.length && !remove.length) return 'Nothing to test: give nodes to add and/or remove.'
          const r = await calc.treePlan(remove, add)
          const lost = sumModLines(r.lost).map((l) => l.text)
          const gained = sumModLines(r.gained).map((l) => l.text)
          const text = [
            `Removes ${r.removedIds.length} point(s) (with the nodes hanging on them), takes ${r.addedIds.length} (paths included).`,
            lost.length ? `Lines lost: ${lost.join('; ')}` : null,
            gained.length ? `Lines gained: ${gained.join('; ')}` : null,
            describeDiff(r.diff, r.before)
          ]
            .filter(Boolean)
            .join('\n')
          return {
            text,
            visual: { kind: 'respec', removedIds: r.removedIds, addedIds: r.addedIds, lost, gained, changes: keyChanges(r.diff) }
          }
        }
        const addIds = new Set<number>()
        const removeIds = new Set<number>()
        const problems: string[] = []
        let cost = 0
        let freed = 0
        const reachable = [
          ...t.adds,
          ...[...searched.values()]
            .filter((n) => !n.allocated && !n.ascendancy && n.pathIds?.length && !t.adds.some((a) => a.id === n.id))
            .map((n) => ({ ...n, cost: n.cost ?? n.pathIds!.length, pathIds: n.pathIds! }))
        ]
        for (const arg of strings(args.add)) {
          const a = findNode(reachable, arg)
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
        if (problems.length) return `Not found (use #ids from passive_options or search_passives): ${problems.join('; ')}`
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
        return {
          text: `${cur.name} → ${cand.name}: ${describeDiff(swap.diff, tried.before)}`,
          visual: {
            kind: 'support',
            skill: s.skill ?? null,
            link: s.current.map((c) => c.name),
            remove: cur.name,
            add: cand.name,
            changes: keyChanges(swap.diff)
          }
        }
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
        return {
          text: `Item tested: ${res.lines.join(' | ')}\n${describeDiff(res.diff)}`,
          visual: { kind: 'item', title: `${slot}: ${res.lines.join(' · ')}`, changes: keyChanges(res.diff) }
        }
      }
    },
    {
      name: 'gem_info',
      description:
        "Looks up a skill or support gem in Path of Building's game data: what it does, its tags, the skill types it supports, whether it fits the main skill and whether the character already uses it. Use it instead of your memory: gem names and effects change between leagues.",
      parameters: { type: 'object', properties: { name: { type: 'string', description: 'Gem name, e.g. "Brutality I"' } }, required: ['name'], additionalProperties: false },
      async run(args) {
        const g = await calc.gemInfo(String(args.name ?? ''))
        if (!g.found) {
          return g.suggestions.length
            ? `No gem named "${String(args.name)}". Close names: ${g.suggestions.join(', ')}`
            : `No gem named "${String(args.name)}" in the game data.`
        }
        const out = [`${g.name} — ${g.support ? 'support gem' : `${g.gemType ?? 'skill'} gem`}${g.tier ? `, tier ${g.tier}` : ''}`]
        if (g.tags) out.push(`Tags: ${g.tags}`)
        if (g.description) out.push(`Effect: ${g.description}`)
        if (g.family) out.push(`Family: ${g.family} (only one support of a family per skill)`)
        if (g.support) {
          if (g.requiresSkillTypes.length) out.push(`Supports skills of type: ${g.requiresSkillTypes.join(', ')}`)
          if (g.excludesSkillTypes.length) out.push(`Cannot support: ${g.excludesSkillTypes.join(', ')}`)
          if (g.fitsMainSkill !== undefined) out.push(g.fitsMainSkill ? 'Fits the main skill.' : 'Does NOT fit the main skill.')
        } else {
          const req = [g.reqStr ? `${g.reqStr} Str` : '', g.reqDex ? `${g.reqDex} Dex` : '', g.reqInt ? `${g.reqInt} Int` : ''].filter(Boolean)
          if (req.length) out.push(`Attribute weighting: ${req.join(', ')}`)
        }
        out.push(g.usedOnCharacter ? 'Already used on this character.' : 'Not used on this character.')
        const price = calc.priceOf(g.name)
        if (price !== null) out.push(`Market price: ~${price.toFixed(2)} div`)
        return out.join('\n')
      }
    },
    {
      name: 'search_passives',
      description:
        'Searches the whole passive tree for nodes whose name or stats contain a text (e.g. "lightning damage", "evasion", "spirit"), with the points needed to reach them from the current tree. Found nodes can then be tested with test_passive_change by #id.',
      parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
      async run(args) {
        const res = await calc.searchPassives(String(args.query ?? ''))
        if (!res.nodes.length) return `No passive node mentions "${String(args.query)}".`
        res.nodes.forEach((n) => searched.set(n.id, n))
        const out = [`${res.total} node(s) mention "${String(args.query)}"${res.total > res.nodes.length ? `, the ${res.nodes.length} closest` : ''}:`]
        for (const n of res.nodes) {
          const where = n.allocated ? 'already allocated' : n.ascendancy ? 'ascendancy (not testable here)' : n.cost ? `${n.cost} point${n.cost > 1 ? 's' : ''} away` : 'not reachable'
          out.push(`- ${n.name} (#${n.id}) [${n.kind}, ${where}]: ${n.stats.join(' / ')}`)
        }
        return out.join('\n')
      }
    },
    {
      name: 'search_uniques',
      description:
        "Searches Path of Building's unique item database for uniques whose name or lines contain a text (e.g. \"movement speed\", \"Spirit\"), optionally of one item type (boots, gloves, helmet, body armour, belt, ring, amulet, bow, …). Gives their lines and market price; test one with test_unique.",
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' }, item_type: { type: 'string' } },
        required: ['query'],
        additionalProperties: false
      },
      async run(args) {
        const res = await calc.searchUniques(String(args.query ?? ''), args.item_type ? String(args.item_type) : undefined)
        if (!res.uniques.length) return `No unique mentions "${String(args.query)}".`
        const out = [`${res.total} unique(s) found${res.total > res.uniques.length ? `, first ${res.uniques.length}` : ''}:`]
        for (const u of res.uniques) {
          uniques.set(norm(u.name), u)
          const price = calc.priceOf(u.name)
          out.push(
            `- ${u.name} (${u.base ?? u.itemType}${u.levelRequirement ? `, level ${u.levelRequirement}` : ''}${price !== null ? `, ~${price.toFixed(1)} div` : ', no price'}): ${u.lines.join(' / ')}`
          )
        }
        return out.join('\n')
      }
    },
    {
      name: 'test_unique',
      description: 'Calculates equipping a unique found with search_uniques (average rolls) instead of the current item of its slot.',
      parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false },
      async run(args) {
        const u = uniques.get(norm(String(args.name ?? '')))
        if (!u) return `"${String(args.name)}" was not found by search_uniques yet: search it first.`
        const res = await calc.compareItem(u.text)
        return {
          text: `${u.name} in ${res.slot} (average rolls): ${describeDiff(res.diff, res.before)}`,
          visual: { kind: 'item', title: `${u.name} → ${res.slot}`, changes: keyChanges(res.diff) }
        }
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
        return {
          text: `${res.item.name} in ${res.slot}: ${describeDiff(res.diff, res.before)}`,
          visual: { kind: 'item', title: `${res.item.name} → ${res.slot}`, changes: keyChanges(res.diff) }
        }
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

/** The build in detail, for the AI's starting context. */
export function breakdownText(b: BuildBreakdown): string {
  const out: string[] = []
  const o = b.offence
  const pct = (v: number | undefined) => (v === undefined ? null : `${Math.round(v)}%`)
  const n = (v: number | undefined, digits = 0) => (v === undefined ? null : v.toLocaleString('en', { maximumFractionDigits: digits }))
  if (Array.isArray(o.damageTypes) && o.damageTypes.length) {
    out.push(`Main skill damage by type: ${o.damageTypes.map((d) => `${d.type} ${Math.round(d.share * 100)}%`).join(', ')}`)
  }
  const gains = Array.isArray(o.gains) ? o.gains.filter((g) => g.pct >= 5) : []
  for (const g of gains) {
    const src = Array.isArray(g.sources) && g.sources.length ? ` (from ${g.sources.filter((s) => !/^\d+$/.test(s)).join(', ') || 'the passive tree'})` : ''
    out.push(
      g.kind === 'gain'
        ? `${Math.round(g.pct)}% of ${g.from === 'All' ? 'all' : g.from} damage is gained as extra ${g.to}${src}: base damage of the source types raises the ${g.to} part too, so their flat damage stats are worth more than they look.`
        : `${Math.round(g.pct)}% of ${g.from} damage is converted to ${g.to}${src}: ${g.from} stats still count, then get ${g.to} modifiers.`
    )
  }
  const offence = [
    o.averageHit !== undefined ? `average hit ${n(o.averageHit)}` : null,
    o.usesPerSecond !== undefined ? `${n(o.usesPerSecond, 2)} uses per second` : null,
    o.critChance !== undefined ? `crit chance ${n(o.critChance, 1)}%` : null,
    o.hitChance !== undefined ? `hit chance ${pct(o.hitChance)}` : null,
    o.projectiles ? `${n(o.projectiles)} projectile(s)` : null,
    o.areaRadiusMetres ? `area radius ${n(o.areaRadiusMetres, 1)} m` : null,
    o.dotDps ? `damage over time ${n(o.dotDps)}/s` : null,
    o.bleedDps ? `bleed ${n(o.bleedDps)}/s` : null,
    o.igniteDps ? `ignite ${n(o.igniteDps)}/s` : null,
    o.poisonDps ? `poison ${n(o.poisonDps)}/s` : null
  ].filter(Boolean)
  if (offence.length) out.push(`Offence: ${offence.join(', ')}`)
  const d = b.defence
  const defence = [
    d.life ? `life ${n(d.life)}` : null,
    d.energyShield ? `energy shield ${n(d.energyShield)}` : null,
    d.armour ? `armour ${n(d.armour)} (${pct(d.physicalReduction) ?? '?'} physical reduction)` : null,
    d.evasion ? `evasion ${n(d.evasion)} (evade ${pct(d.meleeEvadeChance) ?? '?'} of melee hits)` : null,
    d.deflectChance ? `deflect ${pct(d.deflectChance)}` : null,
    d.blockChance ? `block ${pct(d.blockChance)}` : null,
    d.spellBlockChance ? `spell block ${pct(d.spellBlockChance)}` : null,
    d.lifeRegen ? `life regen ${n(d.lifeRegen, 1)}/s` : null,
    d.lifeLeech ? `life leech ${n(d.lifeLeech, 1)}/s` : null,
    d.energyShieldRecharge ? `ES recharge ${n(d.energyShieldRecharge, 1)}/s` : null,
    d.stunThreshold ? `stun threshold ${n(d.stunThreshold)}` : null
  ].filter(Boolean)
  if (defence.length) out.push(`Defences: ${defence.join(', ')}`)
  const hits = Object.entries(d.maxHits).filter(([, v]) => v !== undefined)
  if (hits.length) out.push(`Biggest hit survived: ${hits.map(([k, v]) => `${k} ${n(v)}`).join(', ')}`)
  for (const g of b.skills.filter((x) => x.enabled)) {
    const gems = g.gems.filter((x) => x.enabled)
    if (!gems.length) continue
    const active = gems.filter((x) => !x.support).map((x) => `${x.name} (level ${x.level}${x.quality ? `, ${x.quality}% quality` : ''})`)
    const sup = gems.filter((x) => x.support).map((x) => (x.removed ? `${x.name} (no longer in the game: replace it)` : x.name))
    out.push(`Skill group${g.slot ? ` in ${g.slot}` : ''}: ${active.join(', ') || '—'}${sup.length ? `; supports: ${sup.join(', ')}` : ''}`)
  }
  if (b.tree.ascendancy.length) out.push(`Ascendancy nodes: ${b.tree.ascendancy.join(', ')}`)
  if (b.tree.keystones.length) out.push(`Keystones: ${b.tree.keystones.join(', ')}`)
  if (b.tree.notables.length) out.push(`Notables: ${b.tree.notables.join(', ')}`)
  if (b.items.length) out.push(`Equipped: ${b.items.map((i) => `${i.slot}: ${i.name}${i.rarity === 'UNIQUE' ? ' (unique)' : ''}`).join('; ')}`)
  return out.join('\n')
}
