import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { delimiter, join } from 'node:path'
import { createInterface } from 'node:readline'
import type { ItemAudit } from '../build/gearCheck'
import type { DetailedItem } from '../build/targetCompare'
import type { SkillGroup, TreeDetail } from '../build/treeGemsCompare'

/**
 * Runs the Path of Building (PoE 2) engine headless in a LuaJIT child process
 * and talks to it through `resources/pob/bridge.lua` (newline-delimited JSON).
 *
 * PoB itself is not modified: it is downloaded/updated separately
 * (see scripts/setup-pob.mjs) and only driven through its HeadlessWrapper.
 */

const RESPONSE_PREFIX = '@@POB@@'

export interface PobBridgeOptions {
  /** LuaJIT executable (must support compound assignment, LuaJIT ≥ 2026-07). */
  luajitPath: string
  /** Root of the PathOfBuilding-PoE2 checkout (contains `src/` and `runtime/`). */
  pobDir: string
  /** Path to resources/pob/bridge.lua. */
  bridgeScript: string
  /** Extra directories holding native Lua modules (lua-utf8). */
  luaCPath?: string[]
  /** Directories put first in PATH (native libraries such as zlib). */
  extraPath?: string[]
  /** Per-request timeout. Startup gets `startupTimeoutMs`. */
  requestTimeoutMs?: number
  startupTimeoutMs?: number
  onLog?: (line: string) => void
}

export type StatMap = Record<string, number>

export interface BuildInfo {
  className?: string
  ascendancy?: string
  level?: number
  mainSkill?: string
}

export interface EquippedItem {
  slot: string
  name: string
  rarity: string
  base?: string
}

export interface BuildSnapshot {
  info: BuildInfo
  stats: StatMap
  items?: EquippedItem[]
}

export interface StatChange {
  before: number
  after: number
  delta: number
}

export interface TradeWeights {
  slot: string
  category?: string
  minWeight?: number
  base?: string
  weights: { tradeId: string; text: string; weight: number; score: number; typical: number; affix?: 'prefix' | 'suffix'; current?: number }[]
  weaponDps?: { total: number; physical: number; elemental: number }
  bases?: { list: TradeBaseOption[] | Record<string, never>; best?: string; current?: string; characterLevel: number }
}

export interface TradeBaseOption {
  name: string
  /** Level required to wear the base. */
  level: number
  implicit?: string
  /** Weapons: base physical DPS (before mods), attacks per second, crit chance. */
  dps?: number
  aps?: number
  crit?: number
  /** Armour pieces: base defences. */
  armour?: number
  evasion?: number
  energyShield?: number
}


export interface ItemComparison {
  slot: string
  item: { name: string; rarity: string; base?: string }
  before: StatMap
  after: StatMap
  diff: Record<string, StatChange>
}

interface Pending {
  resolve: (v: unknown) => void
  reject: (e: Error) => void
  timer: NodeJS.Timeout
}

export class PobBridgeError extends Error {}

export class PobBridge {
  private proc: ChildProcessWithoutNullStreams | null = null
  private nextId = 1
  private readonly pending = new Map<number, Pending>()
  private readyPromise: Promise<void> | null = null
  private starts = 0

  constructor(private readonly opts: PobBridgeOptions) {}

  get running(): boolean {
    return this.proc !== null
  }

  /** Increases each time a new engine process is spawned (to detect restarts after a crash). */
  get startCount(): number {
    return this.starts
  }

  /** Kill the engine process (simulates a crash in tests; the next request restarts it). */
  kill(): void {
    this.proc?.kill()
  }

  /** Spawn LuaJIT and wait until PoB has finished loading. Idempotent. */
  start(): Promise<void> {
    if (this.readyPromise) return this.readyPromise
    const { luajitPath, pobDir, bridgeScript } = this.opts
    const runtimeLua = join(pobDir, 'runtime', 'lua')
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LUA_PATH: [join(runtimeLua, '?.lua'), join(runtimeLua, '?', 'init.lua'), ''].join(';') + ';',
      LUA_CPATH: [...(this.opts.luaCPath ?? []).map((d) => join(d, process.platform === 'win32' ? '?.dll' : '?.so')), ''].join(';') + ';'
    }
    // Native libraries next to luajit (lua51.dll, zlib1.dll, MSVC runtime on Windows).
    if (this.opts.extraPath?.length) {
      const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH'
      env[key] = [...this.opts.extraPath, env[key] ?? ''].join(delimiter)
    }

    this.readyPromise = new Promise<void>((resolve, reject) => {
      const proc = spawn(luajitPath, [bridgeScript], { cwd: join(pobDir, 'src'), env, windowsHide: true })
      this.proc = proc
      this.starts += 1

      const startupTimer = setTimeout(() => {
        reject(new PobBridgeError('Path of Building did not start in time'))
        this.stop()
      }, this.opts.startupTimeoutMs ?? 60_000)

      this.pending.set(0, {
        resolve: () => {
          clearTimeout(startupTimer)
          resolve()
        },
        reject: (e) => {
          clearTimeout(startupTimer)
          reject(e)
        },
        timer: startupTimer
      })

      createInterface({ input: proc.stdout }).on('line', (line) => this.onStdout(line))
      createInterface({ input: proc.stderr }).on('line', (line) => this.opts.onLog?.(line))

      proc.on('error', (err) => this.failAll(new PobBridgeError(`Failed to start LuaJIT: ${err.message}`)))
      proc.on('exit', (code, signal) => {
        this.proc = null
        this.readyPromise = null
        this.failAll(new PobBridgeError(`Path of Building exited (code ${code}, signal ${signal})`))
      })
    })
    return this.readyPromise
  }

  async stop(): Promise<void> {
    const proc = this.proc
    if (!proc) return
    try {
      await this.request('quit', {}, 2000)
    } catch {
      // ignore
    }
    if (this.proc) proc.kill()
    this.proc = null
    this.readyPromise = null
  }

  ping(): Promise<{ pong: boolean; version?: string }> {
    return this.request('ping')
  }

  newBuild(): Promise<BuildSnapshot> {
    return this.request('new_build')
  }

  /** Import a PoB build code (as shared on pobb.in / exported by PoB). */
  loadCode(code: string, name?: string): Promise<BuildSnapshot> {
    return this.request('load_code', { code, name })
  }

  loadXml(xml: string, name?: string): Promise<BuildSnapshot> {
    return this.request('load_xml', { xml, name })
  }

  exportCode(): Promise<{ code: string }> {
    return this.request('export_code')
  }

  /** The loaded build as Path of Building XML. */
  exportXml(): Promise<{ xml: string }> {
    return this.request('export_xml')
  }

  stats(): Promise<BuildSnapshot> {
    return this.request('stats')
  }

  /** Compare an item (text copied in game with Ctrl+C) against what is equipped in its slot. */
  compareItem(itemText: string, slot?: string): Promise<ItemComparison> {
    return this.request('compare_item', { itemText, slot })
  }

  /** Equip an item in its slot (replacing the current one) and return the new build stats. */
  equipItem(itemText: string, slot?: string): Promise<BuildSnapshot & { slot: string }> {
    return this.request('equip_item', { itemText, slot })
  }

  /** Facts about every equipped item (sockets, modifiers, base level…) for the gear check. */
  auditItems(): Promise<{ characterLevel: number; items: ItemAudit[] }> {
    return this.request('audit_items')
  }

  /** Every equipped item with raw text and resolved mod lines. */
  itemsDetail(): Promise<{ items: DetailedItem[] }> {
    return this.request('items_detail')
  }

  treeDetail(): Promise<TreeDetail> {
    return this.request('tree_detail')
  }

  skillsDetail(): Promise<{ groups: SkillGroup[] }> {
    return this.request('skills_detail')
  }

  /** PoB's trade weights for upgrading the item in this slot. */
  /**
   * What each mod line of the equipped items brings (the item recalculated without it).
   * `diff` goes from "without the line" to "with it": positive delta = the line helps.
   */
  modImpact(slot?: string): Promise<ModImpact> {
    return this.request('mod_impact', slot ? { slot } : {}, 120_000)
  }

  /** Passive tree: reachable nodes (with path), removable nodes, used points. */
  treeOptions(maxDepth = 5): Promise<TreeOptions> {
    return this.request('tree_options', { maxDepth }, 120_000)
  }

  /** Passive points used vs available (PoB's counting). */
  passivePoints(): Promise<PassivePoints> {
    return this.request('passive_points')
  }

  /** Real result of removing and adding passive nodes as one change. */
  treeSwap(add: number[], remove: number[]): Promise<{ diff: Record<string, StatChange> }> {
    return this.request('tree_swap', { add, remove }, 60_000)
  }

  /** Main skill supports: current value, compatible unused supports, replacements of `tryIds`. */
  supportOptions(tryIds: string[] = []): Promise<SupportOptions> {
    return this.request('support_options', { tryIds }, 120_000)
  }

  /** Empty rune sockets and what each compatible rune / soul core would change. */
  runeOptions(slot?: string): Promise<RuneOptions> {
    return this.request('rune_options', slot ? { slot } : {}, 120_000)
  }

  tradeWeights(slot: string): Promise<TradeWeights> {
    return this.request('trade_weights', { slot }, 120_000)
  }

  /** What an item with these stats would change in this slot. */
  tradePreview(
    slot: string,
    mods: { tradeId: string; text: string; value: number }[],
    base?: string,
    /** Item lines added as they are (e.g. resistances kept from the current item). */
    keepLines?: string[]
  ): Promise<{ slot: string; lines: string[]; before: StatMap; after: StatMap; diff: Record<string, StatChange> }> {
    return this.request('trade_preview', { slot, mods, base, keepLines })
  }

  /** The build in detail: where the damage comes from, defences, skills, keystones (for the AI). */
  buildBreakdown(): Promise<BuildBreakdown> {
    return this.request('build_breakdown')
  }

  /** A gem from PoB's data: what it does, tags, what it can support, whether it fits the main skill. */
  gemInfo(name: string): Promise<GemInfo> {
    return this.request('gem_info', { name })
  }

  /** Passive nodes whose name or stats contain a text, with the points to reach them. */
  searchPassives(query: string, limit = 20): Promise<{ total: number; nodes: PassiveSearchNode[] }> {
    return this.request('search_passives', { query, limit })
  }

  /** A respec: nodes removed (with dependents) and taken (with paths), calculated together. */
  treePlan(remove: number[], add: number[]): Promise<{
    removedIds: number[] | Record<string, never>
    addedIds: number[] | Record<string, never>
    lost: string[] | Record<string, never>
    gained: string[] | Record<string, never>
    before: StatMap
    diff: Record<string, StatChange>
  }> {
    return this.request('tree_plan', { remove, add })
  }

  /** Every skill group with an active skill and its DPS as the main skill. */
  skillChoices(): Promise<{ groups: SkillChoice[] | Record<string, never>; main: number }> {
    return this.request('skill_choices')
  }

  /** Make another skill group the main skill (every calculation follows it). */
  setMainSkill(group: number): Promise<BuildSnapshot> {
    return this.request('set_main_skill', { group })
  }

  /** The passive tree to draw: positions, kinds, stats, links, allocated nodes. */
  treeLayout(): Promise<TreeLayout> {
    return this.request('tree_layout')
  }

  /** What taking (with its path) or removing (with what hangs on it) one node would change. */
  nodeImpact(id: number): Promise<NodeImpact> {
    return this.request('node_impact', { node: id })
  }

  /** Uniques of PoB's database whose name or lines contain a text. */
  searchUniques(query: string, itemType?: string, limit = 8): Promise<{ total: number; uniques: UniqueInfo[] }> {
    return this.request('search_uniques', { query, itemType, limit })
  }

  compareNode(nodeId: number): Promise<{ node: { id: number; name: string } } & Omit<ItemComparison, 'slot' | 'item'>> {
    return this.request('compare_node', { nodeId })
  }

  private async request<T>(cmd: string, payload: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
    if (cmd !== 'quit') await this.start()
    const proc = this.proc
    if (!proc) throw new PobBridgeError('Path of Building is not running')
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new PobBridgeError(`Path of Building request "${cmd}" timed out`))
      }, timeoutMs ?? this.opts.requestTimeoutMs ?? 30_000)
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer })
      proc.stdin.write(JSON.stringify({ id, cmd, ...payload }) + '\n')
    })
  }

  private onStdout(line: string): void {
    if (!line.startsWith(RESPONSE_PREFIX)) {
      this.opts.onLog?.(line)
      return
    }
    let msg: { id?: number; ok?: boolean; result?: unknown; error?: string }
    try {
      msg = JSON.parse(line.slice(RESPONSE_PREFIX.length))
    } catch {
      this.opts.onLog?.(`unparseable PoB response: ${line}`)
      return
    }
    if (typeof msg.id !== 'number') return
    const p = this.pending.get(msg.id)
    if (!p) return
    this.pending.delete(msg.id)
    clearTimeout(p.timer)
    if (msg.ok) p.resolve(msg.result)
    else p.reject(new PobBridgeError(firstLine(msg.error ?? 'unknown PoB error')))
  }

  private failAll(err: Error): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(err)
      this.pending.delete(id)
    }
  }
}

function firstLine(s: string): string {
  return s.split('\n')[0] ?? s
}

export interface RuneOption {
  name: string
  kind: string
  lines: string[]
  level: number
  /** Sockets it would fill (some runes are limited to one per item). */
  count: number
  diff: Record<string, { before: number; after: number; delta: number }>
}

export interface RuneOptions {
  characterLevel: number
  before: Record<string, number>
  slots: { slot: string; item: string; sockets: number; empty: number; options: RuneOption[] }[]
}

export interface ModImpact {
  before: Record<string, number>
  items: {
    slot: string
    item: string
    rarity: string
    lines: { kind: 'implicit' | 'explicit'; text: string; crafted: boolean; fractured?: boolean; diff: Record<string, { before: number; after: number; delta: number }> }[]
  }[]
}

export interface TreeNodeOption {
  id: number
  name: string
  kind: 'keystone' | 'notable' | 'jewel' | 'small'
  stats: string[]
  /** Points it costs (path included) or frees (dependents included). */
  cost: number
  diff: Record<string, { before: number; after: number; delta: number }>
}

export interface PassivePoints {
  used: number
  /** Level - 1 + all quest points + bonus points. */
  available: number
  questPoints: number
  /** Level of the last campaign quest giving points: below it, some may not be collected yet. */
  campaignLevel: number
  level: number
  ascendancyUsed: number
}

export interface TreeOptions {
  before: Record<string, number>
  used: number
  level: number
  points: PassivePoints
  adds: (TreeNodeOption & { via: string[]; pathIds: number[] })[]
  removes: (TreeNodeOption & { ids: number[] })[]
}

export interface SupportOptions {
  skill: string | null
  before: Record<string, number>
  current: { index: number; name: string; id: string; family?: string; diff: Record<string, { before: number; after: number; delta: number }> }[]
  candidates: {
    id: string
    name: string
    tier?: number
    family?: string
    lineage: boolean
    reqStr: number
    reqDex: number
    reqInt: number
    diff: Record<string, { before: number; after: number; delta: number }>
  }[]
  swaps: { remove: string; add: string; addId: string; diff: Record<string, { before: number; after: number; delta: number }> }[]
}

export interface BuildBreakdown {
  info: { className?: string; ascendancy?: string; level?: number; mainSkill?: string }
  items: { slot: string; name: string; rarity: string; base?: string }[]
  offence: BreakdownOffence
  defence: BreakdownDefence
  tree: { keystones: string[]; notables: string[]; ascendancy: string[] }
  skills: SkillGroup[]
}

export type GemInfo =
  | { found: false; suggestions: string[] }
  | {
      found: true
      name: string
      support: boolean
      gemType?: string
      tags?: string
      description?: string
      family?: string
      tier?: number
      maxLevel?: number
      reqStr?: number
      reqDex?: number
      reqInt?: number
      requiresSkillTypes: string[]
      excludesSkillTypes: string[]
      fitsMainSkill?: boolean
      usedOnCharacter: boolean
    }

export interface TreeLayoutNode {
  id: number
  x: number
  y: number
  name: string
  kind: 'keystone' | 'notable' | 'jewel' | 'small' | 'mastery' | 'start'
  /** Empty lists may arrive as {} from Lua. */
  stats: string[] | Record<string, never>
  alloc?: boolean
  asc?: boolean
  attr?: boolean
  links: number[] | Record<string, never>
}

export interface TreeLayout {
  nodes: TreeLayoutNode[]
  points: { used: number; available: number }
  ascendancy?: string
}

export interface NodeImpact {
  id: number
  name: string
  kind: string
  stats: string[] | Record<string, never>
  allocated: boolean
  /** Points: positive to take it (path included), negative when removing frees points. */
  cost?: number
  pathIds?: number[]
  diff?: Record<string, StatChange>
  before?: StatMap
  error?: 'start' | 'unreachable'
}

export interface PassiveSearchNode {
  id: number
  name: string
  kind: 'keystone' | 'notable' | 'jewel' | 'small'
  stats: string[]
  allocated: boolean
  ascendancy: boolean
  cost?: number
  pathIds?: number[]
}

export interface UniqueInfo {
  name: string
  base?: string
  itemType: string
  levelRequirement?: number
  lines: string[]
  /** Item text, to compare it with what is equipped. */
  text: string
}


export interface BreakdownOffence {
  hitDps?: number
  dotDps?: number
  combinedDps?: number
  averageHit?: number
  usesPerSecond?: number
  critChance?: number
  critMultiplier?: number
  hitChance?: number
  projectiles?: number
  areaRadiusMetres?: number
  bleedDps?: number
  igniteDps?: number
  poisonDps?: number
  manaCost?: number
  damageTypes: { type: string; average: number; share: number }[]
  /** Damage gained as extra / converted to another type by the main skill, with its sources. */
  gains?: DamageGain[] | Record<string, never>
}

export interface DamageGain {
  kind: 'gain' | 'convert'
  /** Source type, or "All" for "Gain x% of Damage as Extra …". */
  from: string
  to: string
  pct: number
  sources: string[] | Record<string, never>
}

export interface SkillChoice {
  group: number
  name: string
  label?: string
  slot?: string
  main: boolean
  dps: number
}

export interface BreakdownDefence {
  life?: number
  energyShield?: number
  mana?: number
  ward?: number
  armour?: number
  evasion?: number
  physicalReduction?: number
  meleeEvadeChance?: number
  projectileEvadeChance?: number
  deflectChance?: number
  blockChance?: number
  spellBlockChance?: number
  fireResist?: number
  coldResist?: number
  lightningResist?: number
  chaosResist?: number
  stunThreshold?: number
  ailmentThreshold?: number
  lifeRegen?: number
  lifeLeech?: number
  energyShieldRecharge?: number
  manaRegen?: number
  spirit?: number
  spiritUnreserved?: number
  movementSpeed?: number
  maxHits: Record<string, number | undefined>
}
