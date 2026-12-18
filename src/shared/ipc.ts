import type { ChatVisual } from './chatVisual'
import type { KeyChange } from './statChanges'
import type { ImpactLine, ItemVerdict } from './impact'
export type { ImpactLine, ItemVerdict } from './impact'
// Types shared between the main process, the preload script and the renderer.
// Dates cross the IPC boundary as ISO strings. Currency values are in Divine Orbs.

export interface RunDTO {
  id: string
  areaId: string
  areaName: string | null
  areaLevel: number
  startedAt: string
  endedAt: string | null
  activeMs: number
  deaths: number
  reentries: number
  endReason: string | null
  kind?: 'map' | 'boss'
  outcome?: 'kill' | 'fail' | null
}

export type TrackerState = 'idle' | 'running' | 'pending_end'

export interface ProfitSummaryDTO {
  runs: number
  activeMs: number
  invested: number
  looted: number
  profit: number
  profitPerHour: number | null
  runsWithLoot: number
}

export interface ActiveBuildDTO {
  buildId: number
  name: string
  versionId: number
  versionLabel: string | null
  versionCount: number
}

export interface AppStatus {
  clientLogPath: string | null
  logWatching: boolean
  pob: { available: boolean; running: boolean; version: string | null; error: string | null }
  trackerState: TrackerState
  currentRun: RunDTO | null
  /** When the player last entered the current map; add (now - this) to activeMs for a live timer. */
  segmentStartedAt: string | null
  today: { runs: number; activeMs: number; deaths: number }
  todayProfit: ProfitSummaryDTO
  build: ActiveBuildDTO | null
  league: string | null
  prices: {
    count: number
    exaltedPerDivine: number | null
    error: string | null
    /** HTTP requests actually sent to poe.ninja (a fresh cache sends none; a 304 counts as one). */
    requestsLastHour: number
    requestsLast24h: number
  }
  activePresetId: number | null
  autoApplyPreset: boolean
  /** Interface language. */
  language: 'en' | 'fr'
  /** Text size, in percent of the normal size (90, 100, 115, 130, 150). */
  fontScale: number
  /** Automatic update checks (installed app). */
  updateChecks: boolean
  /** Hotkey that reads the clipboard once to compare the item copied in game (null = off). */
  compareHotkey: { accelerator: string | null; label: string | null; error: string | null }
  /** Small always-on-top window over the game (needs the game in windowed or windowed fullscreen). */
  overlay: OverlayStateDTO
  /** Optional AI explanations (off by default). */
  ai: AiStateDTO
  session: SessionSummaryDTO | null
}

export type AiProviderId = 'anthropic' | 'openai' | 'ollama'

/** Build coach, or the item comparison being shown. */
export type AiTopic = { kind: 'build' } | { kind: 'comparison'; comparison: ItemComparisonDTO }

export interface AiStateDTO {
  /** null = off. */
  provider: AiProviderId | null
  /** Model used for the chosen provider. */
  model: string | null
  /** Where the API key is kept: encrypted on this computer, only until the app closes, or none. */
  key: 'saved' | 'session' | null
}

/** A calculation the AI asked for while chatting. */
export interface AiToolCallDTO {
  name: string
  args: Record<string, unknown>
  ok: boolean
  /** Picture of the calculation (respec, support swap, item), drawn under the answer. */
  visual?: ChatVisual
}

export interface AiChatMessageDTO {
  role: 'user' | 'assistant'
  text: string
  calls?: AiToolCallDTO[]
}

export interface AiChatDTO {
  messages: AiChatMessageDTO[]
  busy: boolean
}

export interface AiAnswerDTO {
  answer: string
  provider: AiProviderId
  model: string
}

export interface OverlayStateDTO {
  /** Turned on in Settings. */
  enabled: boolean
  /** Shown right now (the show/hide hotkey switches it). */
  visible: boolean
  /** Locked: clicks go through to the game. Unlocked: it can be dragged to a new place. */
  locked: boolean
  hotkey: { accelerator: string | null; label: string | null; error: string | null }
}

export type StatMap = Record<string, number>

export interface BuildSnapshotDTO {
  info: { className?: string; ascendancy?: string; level?: number; mainSkill?: string }
  stats: StatMap
  items?: { slot: string; name: string; rarity: string; base?: string }[]
}

export interface ItemComparisonDTO {
  slot: string
  item: { name: string; rarity: string; base?: string }
  before: StatMap
  after: StatMap
  diff: Record<string, { before: number; after: number; delta: number }>
  /** Raw item text, so the UI can equip it. */
  itemText?: string
  /** Plain-language verdict ("Upgrade: +12% damage…"), using the player's recent death rate. */
  verdict?: ItemVerdict
  /** Main effects, most important first. */
  impact?: ImpactLine[]
}

export interface VersionPerformanceDTO {
  versionId: number
  label: string | null
  createdAt: string
  runs: number
  activeMs: number
  deaths: number
  profit: ProfitSummaryDTO
}

export interface RunDetailDTO extends RunDTO {
  strategyName: string | null
  versionLabel: string | null
  invested: number
  looted: number
  hasLoot: boolean
}

export interface BuildVersionDTO {
  versionId: number
  label: string | null
  createdAt: string
  /** Stats as computed by PoB when the version was saved. */
  stats: StatMap | null
  performance: { runs: number; activeMs: number; deaths: number; profit: ProfitSummaryDTO }
}

export interface GearFindingDTO {
  kind: string
  level: 'easy' | 'upgrade' | 'info'
  message: string
}

export interface GearCheckDTO {
  slot: string
  name: string
  rarity: string
  findings: GearFindingDTO[]
}

export interface GuideModGapDTO {
  text: string
  want: number
  have: number | null
}

export interface GuideSlotDTO {
  slot: string
  guide: { name: string; rarity: string; base?: string; title?: string } | null
  player: { name: string; rarity: string; base?: string; title?: string } | null
  status: 'match' | 'close' | 'missing_unique' | 'different' | 'empty' | 'not_in_guide'
  missing: GuideModGapDTO[]
  lower: GuideModGapDTO[]
  /** What equipping the guide item would change on the player's build (PoB). */
  impact: Record<string, { before: number; after: number; delta: number }> | null
  impactScore: number
  /** poe.ninja price of the guide unique when the player doesn't have it. */
  uniquePrice: number | null
}

export interface GuideNodeDTO {
  id: number
  name: string
  kind: 'keystone' | 'notable' | 'normal' | 'ascendancy' | 'jewel'
  /** What allocating this guide node would change on the player's build (PoB). */
  impact?: Record<string, { before: number; after: number; delta: number }> | null
  impactScore?: number
}

export interface GuideTreeSideDTO {
  keystones: GuideNodeDTO[]
  notables: GuideNodeDTO[]
  ascendancy: GuideNodeDTO[]
  jewels: number
  normal: number
}

export interface GuideTreeDTO {
  playerPoints: number
  guidePoints: number
  sameAscendancy: boolean
  playerAscendancy?: string
  guideAscendancy?: string
  missing: GuideTreeSideDTO
  extra: GuideTreeSideDTO
  coverage: number
}

export interface GuideSkillDTO {
  skill: string
  status: 'match' | 'partial' | 'missing'
  guideLevel: number
  playerLevel: number | null
  guideQuality: number
  playerQuality: number | null
  missingSupports: string[]
  extraSupports: string[]
}

export interface GuideComparisonDTO {
  guideName: string
  importedAt: string
  guideInfo: { className?: string; ascendancy?: string; level?: number; mainSkill?: string }
  stats: { key: string; player: number; guide: number }[]
  slots: GuideSlotDTO[]
  /** Null for guides saved before tree/gem support: re-import the guide. */
  tree: GuideTreeDTO | null
  skills: { skills: GuideSkillDTO[]; extraSkills: string[] } | null
}

export interface TradeWeightsDTO {
  slot: string
  category?: string
  /** PoB's suggested minimum weighted sum (≈ your current item): results are upgrades. */
  minWeight?: number
  base?: string
  /** affix: prefix or suffix for explicit stats (a rare has at most 3 of each). */
  weights: { tradeId: string; text: string; weight: number; score: number; typical: number; affix?: 'prefix' | 'suffix'; current?: number }[]
  /** Weapons: DPS of the current weapon (mods included), for a minimum on the trade site. */
  weaponDps?: { total: number; physical: number; elemental: number }
  /** Bases of the same kind; `best` = highest the character can wear; `current` = equipped one. */
  bases?: { list: TradeBaseOption[]; best?: string; current?: string; characterLevel: number }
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


export interface TradePreviewDTO {
  slot: string
  lines: string[]
  diff: Record<string, { before: number; after: number; delta: number }>
}

export interface PriceDTO {
  id: string
  name: string
  value: number
  currency: string
}

export type InvestmentKind = 'waystone' | 'tablet' | 'currency' | 'other'

export interface PresetItemDTO {
  kind: InvestmentKind
  label: string
  itemId?: string
  quantity: number
  manualValue?: number
}

export interface PresetDTO {
  id: number
  name: string
  items: PresetItemDTO[]
  costPerMap: number
  unpriced: string[]
}

export interface RunLinesDTO {
  runId: string
  kind: 'map' | 'boss'
  outcome: 'kill' | 'fail' | null
  strategyId: number | null
  investments: { id: number; label: string; quantity: number; unitValue: number | null }[]
  loot: { id: number; label: string; quantity: number; unitValue: number | null }[]
}

export type SessionMode = 'maps' | 'boss' | 'hideout'

export interface StartSessionDTO {
  mode: SessionMode
  targetCount?: number | null
  bossName?: string | null
  activity?: 'stash' | 'craft' | null
}

export interface SessionSummaryDTO {
  id: number
  mode: SessionMode
  targetCount: number | null
  bossName: string | null
  activity: 'stash' | 'craft' | null
  startedAt: string
  endedAt: string | null
  durationMs: number
  runs: number
  completedRuns: number
  runActiveMs: number
  deaths: number
  kills: number
  fails: number
  invested: number
  looted: number
  spent: number
  gained: number
  profit: number
  profitPerHour: number | null
  hasEconomy: boolean
  objectiveReached: boolean
}

export interface SessionLineDTO {
  id: number
  direction: 'spent' | 'gained'
  label: string
  quantity: number
  unitValue: number | null
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: string }

export interface TrackerApi {
  getStatus(): Promise<AppStatus>
  getRecentRuns(limit?: number): Promise<RunDTO[]>
  chooseClientLog(): Promise<AppStatus>
  endCurrentRun(): Promise<AppStatus>

  // Build
  getBuildSnapshot(): Promise<Result<BuildSnapshotDTO | null>>
  /** PoB code or build link (pobb.in, poe.ninja, Maxroll, poe2db, Pastebin). */
  importBuild(codeOrLink: string, opts: { newBuild: boolean; name?: string }): Promise<Result<BuildSnapshotDTO>>
  compareItem(itemText: string): Promise<Result<ItemComparisonDTO>>
  equipItem(itemText: string): Promise<Result<BuildSnapshotDTO>>
  getVersionPerformance(): Promise<VersionPerformanceDTO[]>
  /** Versions of the active build, newest first, with stats and results. */
  getBuildVersions(): Promise<BuildVersionDTO[]>
  /** Easy wins left on equipped items (empty sockets, open modifiers, old bases…). */
  getGearCheck(): Promise<Result<GearCheckDTO[]>>
  /** Guide build to compare against (PoB code from a build guide). One per build. */
  setGuideBuild(code: string, name?: string): Promise<Result<GuideComparisonDTO>>
  clearGuideBuild(): Promise<void>
  getGuideComparison(): Promise<Result<GuideComparisonDTO | null>>
  /** Trade upgrade search: PoB weights for a slot, and what chosen stats would give. */
  getTradeWeights(slot: string): Promise<Result<TradeWeightsDTO>>
  previewTradeItem(slot: string, mods: { tradeId: string; text: string; value: number }[]): Promise<Result<TradePreviewDTO>>
  /** Completed runs with economy; `sinceDays` null = all time. */
  getRunsDetailed(sinceDays: number | null): Promise<RunDetailDTO[]>
  setLanguage(lang: 'en' | 'fr'): Promise<AppStatus>
  setFontScale(scale: number): Promise<AppStatus>
  /** Clipboard text, read once on a player click ("Paste & import"). */
  readClipboardOnce(): Promise<string>
  /** Change the compare hotkey (Electron accelerator), null to turn it off. */
  setCompareHotkey(accelerator: string | null): Promise<AppStatus>
  setOverlay(change: { enabled?: boolean; visible?: boolean; locked?: boolean }): Promise<AppStatus>
  setOverlayHotkey(accelerator: string | null): Promise<AppStatus>
  /** Overlay window only: size of its content, so the window fits it. */
  overlayResize(width: number, height: number): void
  setAi(change: { provider?: AiProviderId | null; model?: string; apiKey?: string | null }): Promise<AppStatus>
  ollamaModels(): Promise<Result<string[]>>
  /** Exactly what would be sent to the AI (nothing is sent). */
  aiPreview(topic: AiTopic): Promise<Result<{ system: string; user: string }>>
  askAi(topic: AiTopic): Promise<Result<AiAnswerDTO>>
  aiChat(): Promise<AiChatDTO>
  aiChatSend(message: string): Promise<Result<AiChatDTO>>
  aiChatReset(): Promise<AiChatDTO>
  /** A calculation the AI just ran (while a chat answer is coming). */
  onAiProgress(cb: (call: AiToolCallDTO) => void): () => void
  /** Hotkey pressed but the clipboard held no equipment. */
  onHotkeyMiss(listener: (reason: 'not-item' | 'not-gear') => void): () => void
  onItemCompared(listener: (r: Result<ItemComparisonDTO>) => void): () => void

  // Economy
  searchPrices(query: string): Promise<PriceDTO[]>
  getPresets(): Promise<PresetDTO[]>
  savePreset(preset: { id?: number; name: string; items: PresetItemDTO[] }): Promise<PresetDTO[]>
  deletePreset(id: number): Promise<PresetDTO[]>
  setActivePreset(id: number | null, autoApply: boolean): Promise<AppStatus>
  getRunLines(runId: string): Promise<RunLinesDTO>
  applyPresetToRun(runId: string, presetId: number): Promise<RunLinesDTO>
  addLoot(runId: string, item: { label: string; itemId?: string; quantity: number; manualValue?: number }): Promise<RunLinesDTO>
  removeLine(runId: string, kind: 'loot' | 'investment', lineId: number): Promise<RunLinesDTO>
  refreshPrices(): Promise<AppStatus>
  /** Passive tree and support gem suggestions (a few seconds the first time per build version). */
  getOptimisations(): Promise<Result<OptimisationsDTO>>
  getTreeLayout(): Promise<Result<TreeLayoutDTO>>
  getSkillChoices(): Promise<Result<SkillChoicesDTO>>
  /** Respec plan: remove some nodes, take others, all calculated together. */
  getTreePlan(remove: number[], add: number[]): Promise<Result<TreePlanDTO>>
  /** Use another skill for every calculation (saved as a new build version). */
  setMainSkill(group: number): Promise<Result<BuildSnapshotDTO>>
  getDamageProfile(): Promise<Result<DamageProfileDTO>>
  getNodeImpact(id: number): Promise<Result<NodeImpactDTO>>
  /** Equipped items line by line, with what each line brings. */
  getItemSheets(): Promise<Result<ItemSheetDTO[]>>
  /** Best runes for empty sockets, with prices. */
  getRuneAdvice(): Promise<Result<RuneAdviceDTO[]>>
  /** Slots ranked by potential gain (a few seconds the first time per build version). */
  getUpgradePriorities(): Promise<Result<UpgradePriorityDTO[]>>
  onUpgradeProgress(listener: (p: { done: number; total: number }) => void): () => void
  /** Rule-based observations on maps, bosses, economy and build, most important first. */
  getVerdicts(): Promise<VerdictDTO[]>
  /** App updates (GitHub Releases). null in dev. */
  getUpdateState(): Promise<UpdateStateDTO | null>
  checkForUpdates(): Promise<UpdateStateDTO | null>
  installUpdate(): Promise<boolean>
  setAutoUpdates(on: boolean): Promise<boolean>
  onUpdateChanged(listener: (s: UpdateStateDTO) => void): () => void
  /** Loot filter analysis: priced items the player's filter hides. */
  getLootFilter(minExalted?: number): Promise<LootFilterDTO>
  /** Use this filter file (null = automatic). */
  setLootFilter(path: string | null): Promise<LootFilterDTO>
  /** File dialog to pick a .filter file. */
  browseLootFilter(): Promise<LootFilterDTO>
  /** Stop reading the loot filter. */
  disableLootFilter(): Promise<LootFilterDTO>

  // Sessions
  startSession(s: StartSessionDTO): Promise<AppStatus>
  endSession(): Promise<AppStatus>
  getSessions(): Promise<SessionSummaryDTO[]>
  setRunOutcome(runId: string, outcome: 'kill' | 'fail' | null): Promise<RunLinesDTO>
  getSessionLines(sessionId: number): Promise<SessionLineDTO[]>
  addSessionLine(
    sessionId: number,
    line: { direction: 'spent' | 'gained'; label: string; itemId?: string; quantity: number; manualValue?: number }
  ): Promise<SessionLineDTO[]>
  removeSessionLine(sessionId: number, lineId: number): Promise<SessionLineDTO[]>

  onStatusChanged(listener: (status: AppStatus) => void): () => void
}

export interface LootFilterDTO {
  /** false until the player asks to analyse their filter: nothing is read before. */
  enabled: boolean
  /** Filter analysed (null when none was found). */
  path: string | null
  /** true when guessed (in-game selection or most recent file), false when chosen by the player. */
  auto: boolean
  candidates: { path: string; name: string; online: boolean }[]
  info: { title: string | null; version: string | null; type: string | null; blocks: number } | null
  /** Area level used to evaluate the filter (last map played). */
  areaLevel: number
  minExalted: number
  /** Priced items the filter hides, most valuable first. */
  hidden: { name: string; valueDivine: number; valueExalted: number | null; line: number | null; uncertain: boolean }[]
  error: string | null
}

export interface UpdateStateDTO {
  /** disabled: dev build, Linux, or turned off by the player. */
  status: 'disabled' | 'idle' | 'checking' | 'up-to-date' | 'downloading' | 'ready' | 'error'
  current: string
  available: string | null
  /** Download progress in %. */
  progress: number | null
  error: string | null
}

export interface VerdictDTO {
  id: string
  area: 'maps' | 'economy' | 'bosses' | 'build'
  severity: 'warn' | 'tip' | 'good'
  title: string
  detail: string
  tab: 'dashboard' | 'maps' | 'sessions' | 'build'
}

/** Best runes / soul cores for the empty sockets of one item. */
export interface RuneAdviceDTO {
  slot: string
  item: string
  empty: number
  sockets: number
  options: {
    name: string
    kind: string
    lines: string[]
    count: number
    /** Total price in divine for `count` runes, null when unpriced. */
    price: number | null
    dps: number
    ehp: number
    score: number
    impact: ImpactLine[]
  }[]
  /** Cheaper option giving ≥ 80% of the best gain. */
  bestValue: string | null
}

/** One slot in the "what to upgrade first" list. */
export interface UpgradePriorityDTO {
  slot: string
  item: string
  /** Gain from a good, realistic rare with the most useful stats (%). */
  dps: number
  ehp: number
  score: number
  impact: ImpactLine[]
  /** Stats to look for, most useful first, with good values. */
  lookFor: string[]
  /** Defences of the current item the good rare keeps (resistances, life, ES). */
  kept: string[]
  /** Affixes still free on the current item (an Exalted Orb can add one). */
  freeAffixes: number
}

/** One equipped item, line by line: what each line brings to the build. */
export interface ItemSheetDTO {
  slot: string
  item: string
  rarity: string
  lines: { kind: 'implicit' | 'explicit'; text: string; crafted: boolean; fractured: boolean; effects: string[]; score: number }[]
  /** Explicit line to replace first, null if none stands out. */
  weakest: number | null
}

/** Passive tree and support gem suggestions for the active build. */
/** A respec plan calculated by PoB: what really goes, what comes, what changes. */
export interface TreePlanDTO {
  /** Every node removed (with the ones hanging on them) and taken (with their paths). */
  removedIds: number[]
  addedIds: number[]
  /** Passive lines lost / gained, added up ("+20% increased Energy Shield"). */
  lost: { text: string; count: number }[]
  gained: { text: string; count: number }[]
  changes: KeyChange[]
  impact: ImpactLine[]
}

/** Skills the calculations can use, with their DPS as the main skill. */
export interface SkillChoicesDTO {
  groups: { group: number; name: string; label: string | null; dps: number; main: boolean }[]
}

/** Where the main skill's damage comes from: types, and damage gained as extra / converted. */
export interface DamageProfileDTO {
  skill: string | null
  types: { type: string; share: number }[]
  gains: { kind: 'gain' | 'convert'; from: string; to: string; pct: number; sources: string[] }[]
}

export interface TreeNodeDTO {
  id: number
  x: number
  y: number
  name: string
  kind: 'keystone' | 'notable' | 'jewel' | 'small' | 'mastery' | 'start'
  stats: string[]
  alloc: boolean
  asc: boolean
  attr: boolean
  links: number[]
}

export interface TreeLayoutDTO {
  nodes: TreeNodeDTO[]
  points: { used: number; available: number }
}

export interface NodeImpactDTO {
  id: number
  name: string
  kind: string
  stats: string[]
  allocated: boolean
  /** Points: taking it (path included), or freed (negative) by removing it. */
  cost: number
  /** Nodes taken (path) or removed (with it) by this change. */
  pathIds: number[]
  impact: ImpactLine[]
  score: number
  error?: 'start' | 'unreachable'
}

export interface OptimisationsDTO {
  tree: {
    /** Passive points: unspent is null when none (or quest points maybe not all collected yet). */
    points: { used: number; available: number; unspent: number | null }
    /** Best next points, by gain per point spent. */
    adds: { id: number; name: string; kind: string; stats: string[]; cost: number; via: string[]; pathIds?: number[]; score: number; perPoint: number; impact: ImpactLine[] }[]
    /** Allocated points that bring the least (respec candidates). */
    removes: { id: number; name: string; kind: string; stats: string[]; cost: number; ids?: number[]; loss: number; impact: ImpactLine[] }[]
    /** Remove + add, calculated together by PoB. */
    swaps: { remove: string; removeId: number; removePoints: number; add: string; addId: number; addPoints: number; score: number; impact: ImpactLine[] }[]
  }
  supports: {
    skill: string | null
    current: { name: string; score: number; impact: ImpactLine[]; note: string | null; changes: KeyChange[] }[]
    /** Compatible supports not used elsewhere (PoE 2: one copy each), best of each family. */
    candidates: {
      id: string
      name: string
      tier: number | null
      family: string | null
      lineage: boolean
      price: number | null
      score: number
      impact: ImpactLine[]
      /** Current support of the same family it would replace (they don't stack). */
      replaces: string | null
      /** Cost problems: mana per use, mana running out, not enough Spirit. */
      costs: ImpactLine[]
      changes: KeyChange[]
    }[]
    swaps: { remove: string; add: string; score: number; impact: ImpactLine[]; costs: ImpactLine[]; changes: KeyChange[] }[]
    error?: string
  } | null
}

