import { checkClipboard, DEFAULT_HOTKEY, hotkeyLabel, type ClipboardCheck } from '../core/clipboard/compareHotkey'
import { DEFAULT_OVERLAY_HOTKEY, overlayHotkeyLabel } from '../shared/hotkeys'
import { AI_PROVIDERS, AiError, askAi, DEFAULT_AI_MODELS, DEFAULT_OLLAMA_URL, listOllamaModels, type AiProvider, type Http } from '../core/ai/providers'
import { buildCoachPrompt, chatSystem, comparisonPrompt } from '../core/ai/prompts'
import { ToolChat } from '../core/ai/chat'
import { breakdownText, buildTools, type BuildCalc } from '../core/ai/buildTools'
import { existsSync, readFileSync, statSync } from 'node:fs'
import axios from 'axios'
import { isLang, langFromLocale, translator, type Lang, type Translator } from '../shared/i18n'
import { itemVerdict, summarizeImpact } from '../shared/impact'
import { normalizeFontScale, type FontScale } from '../shared/fontScale'
import { keyChanges, sumModLines } from '../shared/statChanges'
import { resolveBuildCode, type FetchText } from '../core/pob/buildSource'
import { computeVerdicts, type VerdictBuild } from '../core/verdicts/verdicts'
import { formatCurrency } from '../renderer/src/format'
import { guessActiveFilter, listFilters, poe2DocumentsDirs } from '../core/filter/findLootFilter'
import { hiddenValuable, parseFilter, type ParsedFilter } from '../core/filter/LootFilter'
import { EventEmitter } from 'node:events'
import { checkGear } from '../core/build/gearCheck'
import { pointsSummary, rankSupports, rankSupportSwaps, rankTree, swapCandidates } from '../core/build/optimisations'
import { goodItemMods, itemSheets, rankRuneOptions, rankSlots, defensiveLines, type SlotPreview } from '../core/build/gearAdvice'
import { compareGear, impactScore, type DetailedItem } from '../core/build/targetCompare'
import { compareSkills, compareTree, type SkillGroup, type TreeDetail } from '../core/build/treeGemsCompare'
import { BuildRepository } from '../core/db/BuildRepository'
import { AppDatabase } from '../core/db/Database'
import { RunRepository, type StoredRun } from '../core/db/RunRepository'
import { SqlitePriceCache } from '../core/db/SqlitePriceCache'
import { Economy, type ProfitSummary } from '../core/economy/Economy'
import { LogTailer } from '../core/logs/LogTailer'
import { findClientLog } from '../core/logs/findClientLog'
import { parseLine } from '../core/logs/parseLine'
import { PobBridge, type PobBridgeOptions } from '../core/pob/PobBridge'
import { PoeNinjaClient } from '../core/pricing/PoeNinjaClient'
import { EXCHANGE_TYPES, PriceBook, STASH_TYPES } from '../core/pricing/PriceBook'
import { RunTracker, type Run } from '../core/runs/RunTracker'
import { SessionRepository, type SessionSummary } from '../core/sessions/SessionRepository'
import type {
  ActiveBuildDTO,
  AiAnswerDTO,
  AiChatDTO,
  AiTopic,
  AppStatus,
  BuildSnapshotDTO,
  BuildVersionDTO,
  GearCheckDTO,
  GuideComparisonDTO,
  LootFilterDTO,
  RuneAdviceDTO,
  OptimisationsDTO,
  TreeLayoutDTO,
  SkillChoicesDTO,
  TreePlanDTO,
  DamageProfileDTO,
  NodeImpactDTO,
  ItemSheetDTO,
  UpgradePriorityDTO,
  VerdictDTO,
  ItemComparisonDTO,
  PresetDTO,
  PresetItemDTO,
  PriceDTO,
  ProfitSummaryDTO,
  Result,
  RunDTO,
  RunDetailDTO,
  RunLinesDTO,
  SessionLineDTO,
  SessionSummaryDTO,
  StartSessionDTO,
  TradePreviewDTO,
  TradeWeightsDTO,
  VersionPerformanceDTO
} from '../shared/ipc'

const PRICE_REFRESH_MS = 60 * 60 * 1000

/**
 * Wires the core modules together. No Electron imports here, so it stays testable.
 * Emits 'status' (AppStatus) and 'item-compared' (Result<ItemComparisonDTO>).
 */
/** Encrypts secrets on this computer (Electron safeStorage); null when it can't. */
export interface Secrets {
  encrypt(plain: string): string | null
  decrypt(stored: string): string | null
}

export class TrackerService extends EventEmitter {
  private readonly database: AppDatabase
  private readonly runs: RunRepository
  private readonly builds: BuildRepository
  private readonly economy: Economy
  private readonly sessions: SessionRepository
  private readonly tracker = new RunTracker()
  private readonly pricing: PoeNinjaClient
  private readonly pob: PobBridge | null
  private priceBook = new PriceBook()
  private priceError: string | null = null
  private league: string | null = null
  private tailer: LogTailer | null = null
  private clientLogPath: string | null = null
  private timers: NodeJS.Timeout[] = []
  private pobVersion: string | null = null
  private pobError: string | null = null
  private pobReady: Promise<void> = Promise.resolve()
  /** PoB holds one build at a time: every engine operation goes through this queue. */
  private pobQueue: Promise<unknown> = Promise.resolve()
  /** Engine process generation whose build is the player's (reloaded after a crash). */
  private loadedGeneration = -1
  private readonly tradeWeightCache = new Map<string, TradeWeightsDTO>()
  private refreshing: Promise<void> | null = null
  private priorityCache: { versionId: number; lang: Lang; value: UpgradePriorityDTO[] } | null = null
  private optimisationCache: { versionId: number; lang: Lang; value: OptimisationsDTO } | null = null
  private treeLayoutCache: { versionId: number; lang: Lang; value: TreeLayoutDTO } | null = null
  private skillChoicesCache: { versionId: number; lang: Lang; value: SkillChoicesDTO } | null = null
  private damageProfileCache: { versionId: number; lang: Lang; value: DamageProfileDTO } | null = null
  private stopped = false
  private readonly filterDirs: string[]
  private readonly logFn?: (msg: string) => void
  private readonly fetchText: FetchText
  private readonly systemLang: Lang
  /** Set by the main process when the hotkey can't be registered (taken by another app). */
  hotkeyError: string | null = null
  private readonly secrets: Secrets | null
  private readonly http: Http
  private readonly ollamaUrl: string
  /** Build chat: one conversation per build version, provider, model and language. */
  private chat: { key: string; chat: ToolChat; messages: AiChatDTO['messages'] } | null = null
  private chatBusy = false
  /** API keys kept only until the app closes (no secure storage available). */
  private readonly sessionKeys = new Map<AiProvider, string>()
  overlayHotkeyError: string | null = null
  /** Overlay unlocked to be moved (never kept after a restart). */
  private overlayUnlocked = false
  private parsedFilter: { path: string; mtime: number; filter: ParsedFilter } | null = null

  constructor(opts: {
    dbPath: string
    pob: Omit<PobBridgeOptions, 'onLog'> | null
    log?: (msg: string) => void
    pricing?: PoeNinjaClient
    /** Sent to poe.ninja, e.g. "PoE2Tracker/0.1.0 (+https://github.com/…)". */
    userAgent?: string
    /** Where PoE 2 keeps loot filters (Documents/My Games/Path of Exile 2…). */
    filterDirs?: string[]
    /** Downloads a build code from a sharing site (faked in tests). */
    fetchText?: FetchText
    /** Default language until the player picks one ("fr", "en-US"…); English when unset. */
    locale?: string
    /** Encrypts the AI API key on disk (Electron safeStorage); without it the key is kept in memory only. */
    secrets?: Secrets | null
    /** HTTP for the AI providers (faked in tests). */
    http?: Http
    /** Local Ollama server. */
    ollamaUrl?: string
  }) {
    super()
    this.systemLang = langFromLocale(opts.locale)
    this.secrets = opts.secrets ?? null
    this.http = opts.http ?? ((url, init) => fetch(url, init))
    this.ollamaUrl = opts.ollamaUrl ?? DEFAULT_OLLAMA_URL
    const ua = opts.userAgent ?? 'PoE2Tracker (+https://github.com/SSJKaspeR/poe2-tracker)'
    this.fetchText =
      opts.fetchText ??
      (async (url) =>
        (
          await axios.get<string>(url, {
            responseType: 'text',
            timeout: 15_000,
            maxContentLength: 2_000_000,
            headers: { 'User-Agent': ua }
          })
        ).data)
    this.logFn = opts.log
    this.filterDirs = opts.filterDirs ?? []
    this.database = new AppDatabase(opts.dbPath)
    this.runs = new RunRepository(this.database.db)
    this.builds = new BuildRepository(this.database.db)
    this.economy = new Economy(this.database.db, () => this.priceBook)
    this.sessions = new SessionRepository(this.database.db, () => this.priceBook)
    this.tracker.setTrackOtherAreas(this.sessions.active()?.mode === 'boss')
    this.pricing = opts.pricing ?? new PoeNinjaClient({ cache: new SqlitePriceCache(this.database.db), userAgent: opts.userAgent })
    this.pob = opts.pob ? new PobBridge({ ...opts.pob, onLog: (l) => opts.log?.(`[pob] ${l}`) }) : null
    if (!opts.pob) this.pobError = 'not-installed'

    this.tracker.on((e) => {
      if (this.stopped) return
      if (e.type === 'run_started') {
        this.runs.upsert(e.run, { buildVersionId: this.activeVersionId() })
        const session = this.sessions.active()
        if (session) this.sessions.attachRun(e.run.id, session.id, session.mode === 'boss' ? 'boss' : 'map')
        // The map strategy (waystone + tablets) doesn't apply to boss attempts.
        const presetId = this.activePresetId()
        if (presetId !== null && session?.mode !== 'boss' && this.getSetting('autoApplyPreset') === '1') {
          try {
            this.economy.applyPreset(e.run.id, presetId)
          } catch (err) {
            opts.log?.(`auto-apply preset failed: ${String(err)}`)
          }
        }
      } else if (e.type === 'run_completed') {
        this.runs.upsert(e.run, { endReason: e.reason })
        this.saveLogPosition()
      } else {
        this.runs.upsert(e.run)
      }
      this.emitStatus()
    })
  }

  async start(): Promise<void> {
    const override = process.env.POE2_CLIENT_LOG
    const saved = this.getSetting('clientLogPath')
    const path = override && existsSync(override) ? override : saved && existsSync(saved) ? saved : findClientLog()
    if (path) await this.watchLog(path)
    this.timers.push(
      setInterval(() => {
        this.tracker.tick(new Date())
        this.saveLogPosition()
      }, 30_000)
    )
    this.timers.push(setInterval(() => void this.refreshPrices(), PRICE_REFRESH_MS))
    // Slow work in the background: PoB loads in a few seconds, prices need the network.
    this.pobReady = this.startPob()
    void this.refreshPrices()
  }

  async stop(): Promise<void> {
    if (this.stopped) return
    for (const t of this.timers) clearInterval(t)
    await this.tailer?.stop()
    this.saveLogPosition()
    const current = this.tracker.endCurrentRun(new Date())
    this.stopped = true
    if (current) this.runs.upsert(current, { endReason: 'manual' })
    await this.pob?.stop()
    // Let in-flight work (price refresh, engine queue) settle before closing the database.
    await this.pobQueue.catch(() => undefined)
    this.database.close()
  }

  async watchLog(path: string): Promise<void> {
    await this.tailer?.stop()
    this.clientLogPath = path
    this.setSetting('clientLogPath', path)
    // Resume where the last session stopped reading (maps played while the app was
    // closed are picked up, nothing is counted twice). First time on this file:
    // replay its end so a map in progress is found.
    const saved = this.getLogState()
    this.tailer = new LogTailer(
      path,
      (line) => {
        const event = parseLine(line)
        if (event) this.tracker.handle(event)
      },
      { replayBytes: 64 * 1024, ...(saved && saved.path === path ? { startPosition: saved.offset } : {}) }
    )
    await this.tailer.start()
    this.saveLogPosition()
    this.emitStatus()
  }

  private getLogState(): { path: string; offset: number } | null {
    const raw = this.getSetting('logState')
    if (!raw) return null
    try {
      return JSON.parse(raw) as { path: string; offset: number }
    } catch {
      return null
    }
  }

  private saveLogPosition(): void {
    if (this.stopped || !this.tailer || !this.clientLogPath) return
    this.setSetting('logState', JSON.stringify({ path: this.clientLogPath, offset: this.tailer.consumedPosition }))
  }

  endCurrentRun(): void {
    this.tracker.endCurrentRun(new Date())
  }

  // ── Status ────────────────────────────────────────────────────────────────

  status(): AppStatus {
    const startOfDay = new Date()
    startOfDay.setHours(0, 0, 0, 0)
    const current = this.tracker.getCurrentRun()
    const exalted = this.priceBook.get('exalted')
    return {
      clientLogPath: this.clientLogPath,
      logWatching: this.tailer !== null,
      pob: {
        available: this.pob !== null,
        running: this.pob?.running ?? false,
        version: this.pobVersion,
        error: this.pobError === null ? null : this.pobMessage()
      },
      trackerState: this.tracker.getState(),
      currentRun: current ? toDTO(current, null) : null,
      segmentStartedAt: this.tracker.getSegmentStart()?.toISOString() ?? null,
      today: this.runs.statsSince(startOfDay),
      todayProfit: toProfitDTO(this.economy.summary({ since: startOfDay })),
      build: this.activeBuild(),
      league: this.league,
      prices: {
        count: this.priceBook.size,
        exaltedPerDivine: exalted && exalted.value > 0 ? 1 / exalted.value : null,
        error: this.priceError,
        requestsLastHour: this.pricing.usage().lastHour,
        requestsLast24h: this.pricing.usage().last24h
      },
      activePresetId: this.activePresetId(),
      autoApplyPreset: this.getSetting('autoApplyPreset') === '1',
      language: this.getLanguage(),
      fontScale: this.getFontScale(),
      updateChecks: this.getUpdateChecks(),
      compareHotkey: {
        accelerator: this.getCompareHotkey(),
        label: hotkeyLabel(this.getCompareHotkey()),
        error: this.hotkeyError
      },
      overlay: {
        enabled: this.getSetting('overlayEnabled') !== '0',
        visible: this.getSetting('overlayVisible') !== '0',
        locked: !this.overlayUnlocked,
        hotkey: { accelerator: this.getOverlayHotkey(), label: overlayHotkeyLabel(this.getOverlayHotkey()), error: this.overlayHotkeyError }
      },
      ai: this.aiState(),
      session: this.activeSessionSummary()
    }
  }

  recentRuns(limit = 50): RunDTO[] {
    return this.runs.recent(limit).map((r) => toDTO(r, r.endReason))
  }

  // ── Build ─────────────────────────────────────────────────────────────────

  async buildSnapshot(): Promise<Result<BuildSnapshotDTO | null>> {
    if (!this.pob || this.activeVersionId() === null) return { ok: true, value: null }
    await this.pobReady
    return wrap(() => this.withPob(() => this.pob!.stats()))
  }

  /** Import the player's build from a PoB code or a build link (pobb.in, poe.ninja, Maxroll…). */
  async importBuild(input: string, opts: { newBuild: boolean; name?: string }): Promise<Result<BuildSnapshotDTO>> {
    if (!this.pob) return { ok: false, error: this.pobMessage() }
    const resolved = await wrap(() => resolveBuildCode(input, this.fetchText, this.t))
    if (!resolved.ok) return resolved
    const code = resolved.value
    await this.pobReady
    const res = await wrap(() => this.withPob(() => this.pob!.loadCode(code.trim())))
    if (!res.ok) return res
    const snap = res.value
    const active = this.activeBuild()
    let buildId: number
    if (!active || opts.newBuild) {
      const name = opts.name?.trim() || defaultBuildName(snap)
      buildId = this.builds.createBuild(name)
    } else {
      buildId = active.buildId
    }
    const label = active && !opts.newBuild ? 'Re-imported' : 'Imported'
    const v = this.builds.addVersion(buildId, { pobCode: code.trim(), label, stats: snap.stats })
    this.setSetting('activeBuildVersionId', String(v.id))
    this.emitStatus()
    return res
  }

  async compareItem(itemText: string): Promise<Result<ItemComparisonDTO>> {
    if (!this.pob) return { ok: false, error: this.pobMessage() }
    await this.pobReady
    const res = await wrap(() => this.withPob(() => this.pob!.compareItem(itemText)))
    if (!res.ok) return res
    const impact = summarizeImpact(res.value.diff, res.value.before, this.t)
    return {
      ok: true,
      value: { ...res.value, itemText, impact: impact.lines, verdict: itemVerdict(impact, this.recentDeathRate(), this.t) }
    }
  }

  /** Share of maps with a death over the last 30 days (null below 8 maps: not enough to judge). */
  recentDeathRate(): number | null {
    const since = new Date(Date.now() - 30 * 24 * 3600_000)
    const maps = this.runs.detailed({ since, limit: 300 }).filter((r) => r.endedAt && r.kind === 'map')
    if (maps.length < 8) return null
    return maps.filter((r) => r.deaths > 0).length / maps.length
  }

  /**
   * The player pressed the compare hotkey: the clipboard was read once (GGG overlay rules).
   * Equipment is compared and pushed to the UI; anything else is reported, so the player
   * knows why nothing happened.
   */
  async onCompareHotkey(clipboardText: string): Promise<ClipboardCheck> {
    const check = checkClipboard(clipboardText)
    if (check === 'gear') this.emit('item-compared', await this.compareItem(clipboardText))
    else this.emit('hotkey-miss', check)
    return check
  }

  /** Equip an item for real: becomes a new version of the active build. */
  async equipItem(itemText: string): Promise<Result<BuildSnapshotDTO>> {
    if (!this.pob) return { ok: false, error: this.pobMessage() }
    const active = this.activeBuild()
    if (!active) return { ok: false, error: this.t('Import your build first') }
    await this.pobReady
    const res = await wrap(() => this.withPob(async () => {
      const snap = await this.pob!.equipItem(itemText)
      const { code } = await this.pob!.exportCode()
      const itemName = firstItemName(itemText)
      const v = this.builds.addVersion(active.buildId, {
        pobCode: code,
        label: this.t('Equipped {item} ({slot})', { item: itemName, slot: snap.slot }),
        stats: snap.stats
      })
      this.setSetting('activeBuildVersionId', String(v.id))
      return snap
    }))
    this.emitStatus()
    return res
  }

  // ── Verdicts ───────────────────────────────────────────────────────────────

  /**
   * Rule-based observations on the last 30 days of maps and bosses, and on the active
   * build (PoB stats + gear check). Same data, same verdicts: no AI, no network.
   */
  async verdicts(): Promise<VerdictDTO[]> {
    const since = new Date(Date.now() - 30 * 24 * 3600_000)
    const runs = this.runs.detailed({ since, limit: 300 }).map((r) => ({
      areaName: r.areaName,
      areaId: r.areaId,
      areaLevel: r.areaLevel,
      activeMs: r.activeMs,
      deaths: r.deaths,
      ended: r.endedAt !== null,
      kind: r.kind,
      outcome: r.outcome,
      invested: r.invested,
      looted: r.looted,
      hasLoot: r.hasLoot,
      strategyName: r.strategyName,
      versionLabel: r.versionLabel,
      versionId: r.buildVersionId
    }))
    let build: VerdictBuild | null = null
    if (this.pob && this.activeVersionId() !== null) {
      try {
        await this.pobReady
        const snap = await this.withPob(() => this.pob!.stats())
        const gear = await this.gearCheck()
        const points = await wrap(() => this.withPob(() => this.pob!.passivePoints()))
        build = {
          level: snap.info.level ?? null,
          stats: snap.stats,
          points: points.ok ? points.value : undefined,
          easyGearFixes: gear.ok ? gear.value.reduce((a, g) => a + g.findings.filter((f) => f.level === 'easy').length, 0) : 0
        }
      } catch (err) {
        this.logFn?.(`[verdicts] build skipped: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    const exalted = this.priceBook.get('exalted')
    const rate = exalted && exalted.value > 0 ? 1 / exalted.value : null
    const t = this.t
    const out = computeVerdicts({ runs, build, money: (d) => formatCurrency(d, rate), t })
    // Optimisations already calculated for this build version (never computed here: it takes seconds).
    const opt = this.cached(this.optimisationCache)
    const extra: VerdictDTO[] = []
    const swap = opt?.supports?.swaps[0]
    if (swap && swap.score >= 5) {
      extra.push({
        id: 'build.support-swap',
        area: 'build',
        severity: 'tip',
        title: t('Better support: {add} instead of {remove}', { add: swap.add, remove: swap.remove }),
        detail: t('{effects} according to Path of Building.', { effects: swap.impact.slice(0, 2).map((l) => l.text).join(', ') }),
        tab: 'build'
      })
    }
    const node = opt?.tree.adds[0]
    if (node && node.perPoint >= 2) {
      extra.push({
        id: 'build.next-point',
        area: 'build',
        severity: 'tip',
        title:
          node.cost > 1
            ? t('Next passive: {name} ({n} points)', { name: node.name, n: node.cost })
            : t('Next passive: {name} ({n} point)', { name: node.name, n: node.cost }),
        detail: t('{effects} according to Path of Building.', { effects: node.impact.slice(0, 2).map((l) => l.text).join(', ') }),
        tab: 'build'
      })
    }
    const rank = { warn: 0, tip: 1, good: 2 } as const
    return [...out, ...extra].sort((a, b) => rank[a.severity] - rank[b.severity])
  }

  // ── Loot filter ────────────────────────────────────────────────────────────

  /**
   * The player's loot filter and the priced items it hides (value never seen on the ground).
   * Only currency-like items (named by base type) are checked: uniques are matched by base,
   * which poe.ninja names don't give.
   */
  lootFilter(minExalted = 1): LootFilterDTO {
    // Nothing is read until the player asks for it (Maps → Loot filter → Analyse).
    if (this.getSetting('lootFilterConsent') !== '1') {
      return { path: null, auto: true, candidates: [], info: null, areaLevel: 80, minExalted, hidden: [], error: null, enabled: false }
    }
    const chosen = this.getSetting('lootFilterPath')
    const candidates = listFilters(this.filterDirs).map((c) => ({ path: c.path, name: c.name, online: c.online }))
    const path = chosen && existsSync(chosen) ? chosen : guessActiveFilter(this.filterDirs)
    const areaLevel = this.runs.recent(1)[0]?.areaLevel ?? 80
    const exalted = this.priceBook.get('exalted')
    const exPerDiv = exalted && exalted.value > 0 ? 1 / exalted.value : null
    const base: LootFilterDTO = {
      enabled: true,
      path,
      auto: !(chosen && existsSync(chosen)),
      candidates,
      info: null,
      areaLevel,
      minExalted,
      hidden: [],
      error: null
    }
    if (!path) return { ...base, error: this.t('No loot filter found. Choose your .filter file.') }
    try {
      const filter = this.loadFilter(path)
      const minValue = exPerDiv ? minExalted / exPerDiv : Number.POSITIVE_INFINITY
      const priced = this.priceBook.all().filter((p) => p.kind === 'exchange').map((p) => ({ name: p.name, value: p.value }))
      const hidden = hiddenValuable(filter, priced, { areaLevel, minValue }).map((h) => ({
        name: h.name,
        valueDivine: h.value,
        valueExalted: exPerDiv ? h.value * exPerDiv : null,
        line: h.line,
        uncertain: h.uncertain
      }))
      return {
        ...base,
        info: { ...filter.info, blocks: filter.blocks.length },
        hidden,
        error: exPerDiv ? null : this.t('Prices not loaded yet')
      }
    } catch (err) {
      return { ...base, error: this.t("Can't read the filter: {error}", { error: err instanceof Error ? err.message : String(err) }) }
    }
  }

  /** Interface language: the player's choice, else the system's. */
  getLanguage(): Lang {
    const v = this.getSetting('language')
    return isLang(v) ? v : this.systemLang
  }

  /** Text size of the interface (percent), kept between restarts. */
  getFontScale(): FontScale {
    return normalizeFontScale(this.getSetting('fontScale'))
  }

  setFontScale(scale: unknown): void {
    this.setSetting('fontScale', String(normalizeFontScale(scale)))
    this.emitStatus()
  }

  setLanguage(lang: Lang): void {
    this.setSetting('language', lang)
    this.emitStatus()
  }

  /** Translator for texts generated here (verdicts, advice, errors). */
  get t(): Translator {
    return translator(this.getLanguage())
  }

  /** A cached result, only if it is for the active build version and the current language. */
  private cached<T>(c: { versionId: number; lang: Lang; value: T } | null): T | null {
    return c && c.versionId === this.activeVersionId() && c.lang === this.getLanguage() ? c.value : null
  }

  private pobMessage(): string {
    if (this.pobError === 'not-installed') return this.t('Path of Building engine not installed (run `npm run setup:pob`)')
    return this.pobError ?? this.t('PoB unavailable')
  }

  /** Automatic update checks (GitHub Releases), on by default. */
  getUpdateChecks(): boolean {
    return this.getSetting('updateChecks') !== '0'
  }

  setUpdateChecks(on: boolean): void {
    this.setSetting('updateChecks', on ? '1' : '0')
  }

  /** Use this filter (null = automatic). Choosing is also the player's go-ahead to read it. */
  setLootFilter(path: string | null): void {
    this.setSetting('lootFilterConsent', '1')
    this.setSetting('lootFilterPath', path ?? '')
    this.parsedFilter = null
  }

  /** Stop reading the loot filter. */
  disableLootFilter(): void {
    this.setSetting('lootFilterConsent', '0')
    this.parsedFilter = null
  }

  private loadFilter(path: string): ParsedFilter {
    const mtime = statSync(path).mtimeMs
    if (this.parsedFilter?.path === path && this.parsedFilter.mtime === mtime) return this.parsedFilter.filter
    const filter = parseFilter(readFileSync(path, 'utf8'))
    this.parsedFilter = { path, mtime, filter }
    return filter
  }

  versionPerformance(): VersionPerformanceDTO[] {
    const active = this.activeBuild()
    if (!active) return []
    return this.builds.performanceByVersion(active.buildId).map((p) => ({
      versionId: p.versionId,
      label: p.label,
      createdAt: p.createdAt.toISOString(),
      runs: p.runs,
      activeMs: p.activeMs,
      deaths: p.deaths,
      profit: toProfitDTO(this.economy.summary({ buildVersionId: p.versionId }))
    }))
  }

  buildVersions(): BuildVersionDTO[] {
    const active = this.activeBuild()
    if (!active) return []
    const perf = new Map(this.builds.performanceByVersion(active.buildId).map((p) => [p.versionId, p]))
    return this.builds.versionsOf(active.buildId).map((v) => {
      const p = perf.get(v.id)
      return {
        versionId: v.id,
        label: v.label,
        createdAt: v.createdAt.toISOString(),
        stats: v.stats,
        performance: {
          runs: p?.runs ?? 0,
          activeMs: p?.activeMs ?? 0,
          deaths: p?.deaths ?? 0,
          profit: toProfitDTO(this.economy.summary({ buildVersionId: v.id }))
        }
      }
    })
  }

  async gearCheck(): Promise<Result<GearCheckDTO[]>> {
    if (!this.pob || this.activeVersionId() === null) return { ok: true, value: [] }
    await this.pobReady
    return wrap(() => this.withPob(async () => checkGear(await this.pob!.auditItems(), this.t)))
  }

  // ── Guide build ───────────────────────────────────────────────────────────

  /**
   * Read a guide build once (stats + gear), then put the player's build back in
   * the engine. The snapshot is stored per build, so the guide is only parsed once.
   */
  async setGuideBuild(input: string, name?: string): Promise<Result<GuideComparisonDTO>> {
    if (!this.pob) return { ok: false, error: this.pobMessage() }
    const active = this.activeBuild()
    if (!active) return { ok: false, error: this.t('Import your own build first') }
    const resolved = await wrap(() => resolveBuildCode(input, this.fetchText, this.t))
    if (!resolved.ok) return resolved
    const code = resolved.value
    await this.pobReady
    const res = await wrap(() =>
      this.withPob(async () => {
        try {
          const snap = await this.pob!.loadCode(code.trim(), 'Guide')
          const { items } = await this.pob!.itemsDetail()
          const tree = await this.pob!.treeDetail()
          const { groups } = await this.pob!.skillsDetail()
          const guide: StoredGuide = {
            code: code.trim(),
            name: name?.trim() || defaultBuildName(snap),
            importedAt: new Date().toISOString(),
            info: snap.info,
            stats: snap.stats,
            items,
            tree,
            skills: groups
          }
          this.setSetting(`guide:${active.buildId}`, JSON.stringify(guide))
        } finally {
          await this.loadActiveVersion()
        }
      })
    )
    if (!res.ok) return res
    const cmp = await this.guideComparison()
    return cmp.ok && cmp.value ? { ok: true, value: cmp.value } : { ok: false, error: cmp.ok ? this.t('No guide') : cmp.error }
  }

  clearGuideBuild(): void {
    const active = this.activeBuild()
    if (active) this.deleteSetting(`guide:${active.buildId}`)
  }

  async guideComparison(): Promise<Result<GuideComparisonDTO | null>> {
    const active = this.activeBuild()
    const raw = active ? this.getSetting(`guide:${active.buildId}`) : null
    if (!raw || !this.pob) return { ok: true, value: null }
    const guide = JSON.parse(raw) as StoredGuide
    await this.pobReady
    return wrap(() =>
      this.withPob(async () => {
        const [{ items: playerItems }, playerSnap] = [await this.pob!.itemsDetail(), await this.pob!.stats()]
        const slots = await Promise.all(
          compareGear(guide.items, playerItems).map(async (c) => {
            const g = guide.items.find((i) => i.slot === c.slot)
            let impact: GuideComparisonDTO['slots'][number]['impact'] = null
            // Ask PoB what the guide's item would do on the player's build.
            if (g?.raw && c.status !== 'match' && c.status !== 'not_in_guide') {
              try {
                impact = (await this.pob!.compareItem(g.raw, c.slot)).diff
              } catch {
                impact = null
              }
            }
            const uniquePrice =
              g?.rarity === 'UNIQUE' && (c.status === 'missing_unique' || c.status === 'empty')
                ? (this.priceBook.getUnique(g.title ?? g.name, g.base)?.value ?? null)
                : null
            return {
              ...c,
              missing: c.missing.map(({ text, want, have }) => ({ text, want, have })),
              lower: c.lower.map(({ text, want, have }) => ({ text, want, have })),
              impact,
              impactScore: impact ? impactScore(impact) : 0,
              uniquePrice
            }
          })
        )
        slots.sort((a, b) => b.impactScore - a.impactScore)
        const keys = ['CombinedDPS', 'Life', 'EnergyShield', 'TotalEHP', 'Spirit', 'Armour', 'Evasion', 'FireResist', 'ColdResist', 'LightningResist', 'ChaosResist', 'EffectiveMovementSpeedMod']
        const stats = keys
          .filter((k) => guide.stats[k] !== undefined && playerSnap.stats[k] !== undefined)
          .map((k) => ({ key: k, player: playerSnap.stats[k]!, guide: guide.stats[k]! }))

        let tree: GuideComparisonDTO['tree'] = null
        if (guide.tree) {
          const t = compareTree(guide.tree, await this.pob!.treeDetail())
          // PoB: what each missing keystone / notable / ascendancy node would give
          // (path ignored), to show which ones matter most. Capped to keep it fast.
          const rate = async (nodes: TreeDetail['nodes']) => {
            const out = []
            for (const node of nodes.slice(0, 30)) {
              let impact = null
              try {
                impact = (await this.pob!.compareNode(node.id)).diff
              } catch {
                impact = null
              }
              out.push({ ...node, impact, impactScore: impact ? impactScore(impact) : 0 })
            }
            return out.sort((a, b) => b.impactScore - a.impactScore)
          }
          tree = {
            ...t,
            missing: {
              ...t.missing,
              keystones: await rate(t.missing.keystones),
              notables: await rate(t.missing.notables),
              ascendancy: t.missing.ascendancy
            }
          }
        }
        const skills = guide.skills ? compareSkills(guide.skills, (await this.pob!.skillsDetail()).groups) : null

        return { guideName: guide.name, importedAt: guide.importedAt, guideInfo: guide.info, stats, slots, tree, skills }
      })
    )
  }

  // ── Trade upgrade search ──────────────────────────────────────────────────

  /** PoB weights per stat for upgrading this slot (cached per build version and slot). */
  // ── Gear advice ───────────────────────────────────────────────────────────

  /**
   * Passive tree and support gem suggestions (PoB): best next points per point spent, least
   * useful points, respecs checked as a whole, supports of the main skill and better ones.
   * About 1–3 s per build version (cached).
   */
  async optimisations(): Promise<Result<OptimisationsDTO>> {
    if (!this.pob) return { ok: false, error: this.pobMessage() }
    const versionId = this.activeVersionId()
    if (versionId === null) return { ok: false, error: this.t('Import your build first') }
    const cachedOpt = this.cached(this.optimisationCache)
    if (cachedOpt) return { ok: true, value: cachedOpt }
    const t = this.t
    const lang = this.getLanguage()
    await this.pobReady
    const res = await wrap(() =>
      this.withPob(async () => {
        const treeData = await this.pob!.treeOptions(5)
        const tree = rankTree(treeData, 5, t)
        const swaps: OptimisationsDTO['tree']['swaps'] = []
        for (const c of swapCandidates(tree.adds, tree.removes)) {
          const r = await this.pob!.treeSwap(c.add.pathIds, c.remove.ids)
          const imp = summarizeImpact(r.diff, {}, t)
          if (imp.score > 0.5) {
            swaps.push({ remove: c.remove.name, removeId: c.remove.id, removePoints: c.remove.cost, add: c.add.name, addId: c.add.id, addPoints: c.add.cost, score: imp.score, impact: imp.lines })
          }
        }
        swaps.sort((a, b) => b.score - a.score)

        let supports: OptimisationsDTO['supports'] = null
        try {
          const priceOf = (name: string) => this.priceBook.get(name)?.value ?? null
          const first = await this.pob!.supportOptions([])
          const ranked = rankSupports(first, priceOf, 6, t)
          const tried = ranked.current.length ? await this.pob!.supportOptions(ranked.candidates.map((c) => c.id)) : first
          const keep = ranked.current.filter((c) => c.note !== null).map((c) => c.name)
          supports = { ...ranked, swaps: rankSupportSwaps(tried, keep, 3, t) }
        } catch (err) {
          const raw = (err instanceof Error ? err.message : String(err)).replace(/^.*?\.lua:\d+:\s*/, '')
          const error = /no main skill|no active skill/i.test(raw)
            ? t('No skill gem in your main skill group (default attack only): nothing to suggest for supports.')
            : raw
          supports = { skill: null, current: [], candidates: [], swaps: [], error }
        }
        return { tree: { points: pointsSummary(treeData), adds: tree.adds, removes: tree.removes, swaps: swaps.slice(0, 3) }, supports }
      })
    )
    if (res.ok && this.activeVersionId() === versionId) this.optimisationCache = { versionId, lang, value: res.value }
    return res
  }

  /** A respec plan (nodes to remove and to take), calculated together by PoB. */
  async treePlan(remove: number[], add: number[]): Promise<Result<TreePlanDTO>> {
    if (!this.pob) return { ok: false, error: this.pobMessage() }
    if (!this.activeBuild()) return { ok: false, error: this.t('Import your build first') }
    await this.pobReady
    const ints = (xs: unknown) => (Array.isArray(xs) ? xs.map(Number).filter(Number.isFinite) : [])
    const res = await wrap(() => this.withPob(() => this.pob!.treePlan(ints(remove), ints(add))))
    if (!res.ok) return res
    const r = res.value
    const list = <T,>(v: T[] | Record<string, never>): T[] => (Array.isArray(v) ? v : [])
    const imp = summarizeImpact(r.diff, r.before, this.t)
    return {
      ok: true,
      value: {
        removedIds: list(r.removedIds),
        addedIds: list(r.addedIds),
        lost: sumModLines(list(r.lost)),
        gained: sumModLines(list(r.gained)),
        changes: keyChanges(r.diff),
        impact: imp.lines
      }
    }
  }

  /** Skills the calculations can use, with their DPS as the main skill (cached per version). */
  async skillChoices(): Promise<Result<SkillChoicesDTO>> {
    if (!this.pob) return { ok: false, error: this.pobMessage() }
    const versionId = this.activeVersionId()
    if (versionId === null) return { ok: false, error: this.t('Import your build first') }
    const hit = this.cached(this.skillChoicesCache)
    if (hit) return { ok: true, value: hit }
    const lang = this.getLanguage()
    await this.pobReady
    const res = await wrap(() => this.withPob(() => this.pob!.skillChoices()))
    if (!res.ok) return res
    const groups = Array.isArray(res.value.groups) ? res.value.groups : []
    const value: SkillChoicesDTO = {
      groups: groups.map((g) => ({ group: g.group, name: g.name, label: g.label ?? null, dps: g.dps, main: g.main }))
    }
    if (this.activeVersionId() === versionId) this.skillChoicesCache = { versionId, lang, value }
    return { ok: true, value }
  }

  /** Use another skill for every calculation: saved as a new version of the build. */
  async setMainSkill(group: number): Promise<Result<BuildSnapshotDTO>> {
    if (!this.pob) return { ok: false, error: this.pobMessage() }
    const active = this.activeBuild()
    if (!active) return { ok: false, error: this.t('Import your build first') }
    await this.pobReady
    const res = await wrap(() => this.withPob(async () => {
      const snap = await this.pob!.setMainSkill(group)
      const { code } = await this.pob!.exportCode()
      const v = this.builds.addVersion(active.buildId, {
        pobCode: code,
        label: this.t('Main skill: {skill}', { skill: snap.info.mainSkill ?? '?' }),
        stats: snap.stats
      })
      this.setSetting('activeBuildVersionId', String(v.id))
      return snap
    }))
    this.emitStatus()
    return res
  }

  /** Where the main skill's damage comes from (types, gained as extra, converted). */
  async damageProfile(): Promise<Result<DamageProfileDTO>> {
    if (!this.pob) return { ok: false, error: this.pobMessage() }
    const versionId = this.activeVersionId()
    if (versionId === null) return { ok: false, error: this.t('Import your build first') }
    const hit = this.cached(this.damageProfileCache)
    if (hit) return { ok: true, value: hit }
    const lang = this.getLanguage()
    await this.pobReady
    const res = await wrap(() => this.withPob(() => this.pob!.buildBreakdown()))
    if (!res.ok) return res
    const o = res.value.offence
    const gains = Array.isArray(o.gains) ? o.gains : []
    const value: DamageProfileDTO = {
      skill: res.value.info.mainSkill ?? null,
      types: (Array.isArray(o.damageTypes) ? o.damageTypes : []).map((d) => ({ type: d.type, share: d.share })),
      gains: gains.map((g) => ({
        kind: g.kind,
        from: g.from,
        to: g.to,
        pct: g.pct,
        // A passive node shows up as its id: name it as the tree.
        sources: [...new Set((Array.isArray(g.sources) ? g.sources : []).map((s) => (/^\d+$/.test(s) ? this.t('passive tree') : s)))]
      }))
    }
    if (this.activeVersionId() === versionId) this.damageProfileCache = { versionId, lang, value }
    return { ok: true, value }
  }

  /** The passive tree of the build, to draw (cached per build version). */
  async treeLayout(): Promise<Result<TreeLayoutDTO>> {
    if (!this.pob) return { ok: false, error: this.pobMessage() }
    const versionId = this.activeVersionId()
    if (versionId === null) return { ok: false, error: this.t('Import your build first') }
    const hit = this.cached(this.treeLayoutCache)
    if (hit) return { ok: true, value: hit }
    const lang = this.getLanguage()
    await this.pobReady
    const res = await wrap(() => this.withPob(() => this.pob!.treeLayout()))
    if (!res.ok) return res
    const list = <T,>(v: T[] | Record<string, never> | undefined): T[] => (Array.isArray(v) ? v : [])
    const value: TreeLayoutDTO = {
      points: { used: res.value.points.used, available: res.value.points.available },
      nodes: res.value.nodes.map((n) => ({
        id: n.id,
        x: n.x,
        y: n.y,
        name: n.name,
        kind: n.kind,
        stats: list(n.stats),
        alloc: !!n.alloc,
        asc: !!n.asc,
        attr: !!n.attr,
        links: list(n.links)
      }))
    }
    if (this.activeVersionId() === versionId) this.treeLayoutCache = { versionId, lang, value }
    return { ok: true, value }
  }

  /** What taking or removing one passive node would change (PoB, path included). */
  async nodeImpact(id: number): Promise<Result<NodeImpactDTO>> {
    if (!this.pob) return { ok: false, error: this.pobMessage() }
    if (!this.activeBuild()) return { ok: false, error: this.t('Import your build first') }
    await this.pobReady
    const res = await wrap(() => this.withPob(() => this.pob!.nodeImpact(id)))
    if (!res.ok) return res
    const n = res.value
    const imp = n.diff ? summarizeImpact(n.diff, n.before ?? {}, this.t) : { score: 0, lines: [] }
    return {
      ok: true,
      value: {
        id: n.id,
        name: n.name,
        kind: n.kind,
        stats: Array.isArray(n.stats) ? n.stats : [],
        allocated: n.allocated,
        cost: n.cost ?? 0,
        pathIds: Array.isArray(n.pathIds) ? n.pathIds : [],
        impact: imp.lines,
        score: imp.score,
        ...(n.error ? { error: n.error } : {})
      }
    }
  }

  /** Every equipped item, line by line, with what each line brings to the build. */
  async itemSheets(): Promise<Result<ItemSheetDTO[]>> {
    if (!this.pob) return { ok: false, error: this.pobMessage() }
    if (!this.activeBuild()) return { ok: true, value: [] }
    await this.pobReady
    const res = await wrap(() => this.withPob(() => this.pob!.modImpact()))
    return res.ok ? { ok: true, value: itemSheets(res.value, this.t) } : res
  }

  /** Best runes / soul cores for every empty socket of the equipped gear, with poe.ninja prices. */
  async runeAdvice(): Promise<Result<RuneAdviceDTO[]>> {
    if (!this.pob) return { ok: false, error: this.pobMessage() }
    if (!this.activeBuild()) return { ok: true, value: [] }
    await this.pobReady
    const res = await wrap(() => this.withPob(() => this.pob!.runeOptions()))
    if (!res.ok) return res
    return { ok: true, value: rankRuneOptions(res.value, (name) => this.priceBook.get(name)?.value ?? null, 5, this.t) }
  }

  /**
   * Which slot to upgrade first: for each equipped slot, PoB builds a good, realistic rare
   * with the stats that help this build most (the trade search weights) and measures the gain.
   * A few seconds per build version (cached). `onProgress` reports slots done / total.
   */
  async upgradePriorities(onProgress?: (done: number, total: number) => void): Promise<Result<UpgradePriorityDTO[]>> {
    if (!this.pob) return { ok: false, error: this.pobMessage() }
    const versionId = this.activeVersionId()
    if (versionId === null) return { ok: true, value: [] }
    const cachedPrio = this.cached(this.priorityCache)
    if (cachedPrio) return { ok: true, value: cachedPrio }
    const t = this.t
    const lang = this.getLanguage()
    await this.pobReady
    const audit = await wrap(() => this.withPob(() => this.pob!.auditItems()))
    if (!audit.ok) return audit
    const items = audit.value.items.filter((i) => !/^Flask|^Charm/.test(i.slot))
    const details = await wrap(() => this.withPob(() => this.pob!.itemsDetail()))
    const explicits = new Map(details.ok ? details.value.items.map((d) => [d.slot, d.explicits] as const) : [])
    const previews: SlotPreview[] = []
    const free = new Map<string, number>()
    for (const it of items) free.set(it.slot, Math.max(0, it.affixLimit - it.explicitLines))
    let done = 0
    for (const it of items) {
      onProgress?.(done, items.length)
      const w = await this.tradeWeights(it.slot)
      done++
      if (!w.ok) continue
      // A good realistic rare: your current defences (resistances, life, ES) + the most useful stats.
      const keep = defensiveLines(explicits.get(it.slot) ?? [])
      const mods = goodItemMods(w.value.weights, Math.max(2, 6 - keep.length), keep)
      if (!mods.length) continue
      const p = await wrap(() =>
        this.withPob(() =>
          this.pob!.tradePreview(
            it.slot,
            mods.map((m) => ({ tradeId: m.tradeId, text: m.text, value: m.typical })),
            undefined,
            keep
          )
        )
      )
      if (!p.ok) continue
      const added = p.value.lines.filter((l) => !keep.includes(l))
      previews.push({ slot: it.slot, item: it.name, mods: added, kept: keep, before: {}, diff: p.value.diff })
    }
    onProgress?.(items.length, items.length)
    const value: UpgradePriorityDTO[] = rankSlots(previews, t).map((p) => ({
      ...p,
      freeAffixes: items.find((i) => i.slot === p.slot && !i.corrupted && !i.mirrored && (i.rarity === 'RARE' || i.rarity === 'MAGIC'))
        ? (free.get(p.slot) ?? 0)
        : 0
    }))
    if (this.activeVersionId() === versionId) this.priorityCache = { versionId, lang, value }
    return { ok: true, value }
  }

  async tradeWeights(slot: string): Promise<Result<TradeWeightsDTO>> {
    if (!this.pob) return { ok: false, error: this.pobMessage() }
    if (!this.activeBuild()) return { ok: false, error: this.t('Import your build first') }
    const key = `${this.activeVersionId()}|${slot}`
    const cached = this.tradeWeightCache.get(key)
    if (cached) return { ok: true, value: cached }
    await this.pobReady
    const raw = await wrap(() => this.withPob(() => this.pob!.tradeWeights(slot)))
    if (!raw.ok) return raw
    const b = raw.value.bases
    const value: TradeWeightsDTO = {
      ...raw.value,
      bases: b ? { ...b, list: Array.isArray(b.list) ? b.list : [] } : undefined
    }
    this.tradeWeightCache.set(key, value)
    return { ok: true, value }
  }

  async tradePreview(slot: string, mods: { tradeId: string; text: string; value: number }[]): Promise<Result<TradePreviewDTO>> {
    if (!this.pob) return { ok: false, error: this.pobMessage() }
    await this.pobReady
    const res = await wrap(() => this.withPob(() => this.pob!.tradePreview(slot, mods)))
    return res.ok ? { ok: true, value: { slot: res.value.slot, lines: res.value.lines, diff: res.value.diff } } : res
  }

  runsDetailed(sinceDays: number | null): RunDetailDTO[] {
    let since: Date | undefined
    if (sinceDays !== null) {
      since = new Date()
      since.setHours(0, 0, 0, 0)
      since.setDate(since.getDate() - (sinceDays - 1))
    }
    return this.runs.detailed({ since }).map((r) => ({
      ...toDTO(r, r.endReason),
      strategyName: r.strategyName,
      versionLabel: r.versionLabel,
      invested: r.invested,
      looted: r.looted,
      hasLoot: r.hasLoot
    }))
  }

  /** Compare hotkey (Electron accelerator), null when turned off. */
  getCompareHotkey(): string | null {
    const v = this.getSetting('compareHotkey')
    if (v === null) return this.getSetting('clipboardWatch') === '0' ? null : DEFAULT_HOTKEY // old "Auto" switch
    return v === '' ? null : v
  }

  setCompareHotkey(accelerator: string | null): void {
    this.setSetting('compareHotkey', accelerator ?? '')
    this.emitStatus()
  }

  // ── AI explanations (optional) ────────────────────────────────────────────

  private aiProvider(): AiProvider | null {
    const v = this.getSetting('aiProvider')
    return v && (AI_PROVIDERS as string[]).includes(v) ? (v as AiProvider) : null
  }

  private aiModel(p: AiProvider): string {
    return this.getSetting(`aiModel.${p}`) || DEFAULT_AI_MODELS[p]
  }

  /** The API key of a provider, null when none (or it can't be decrypted any more). */
  private aiKey(p: AiProvider): string | null {
    const mem = this.sessionKeys.get(p)
    if (mem) return mem
    const stored = this.getSetting(`aiKey.${p}`)
    if (!stored || !this.secrets) return null
    return this.secrets.decrypt(stored)
  }

  private aiState(): AppStatus['ai'] {
    const p = this.aiProvider()
    if (!p) return { provider: null, model: null, key: null }
    const key = p === 'ollama' ? null : this.sessionKeys.has(p) ? 'session' : this.aiKey(p) ? 'saved' : null
    return { provider: p, model: this.aiModel(p), key }
  }

  /** provider null = off; apiKey '' or null = forget the key of the current provider. */
  setAi(change: { provider?: AiProvider | null; model?: string; apiKey?: string | null }): void {
    if (change.provider !== undefined) this.setSetting('aiProvider', change.provider ?? '')
    const p = this.aiProvider()
    if (p && change.model !== undefined) this.setSetting(`aiModel.${p}`, change.model.trim())
    if (p && p !== 'ollama' && change.apiKey !== undefined) {
      const key = change.apiKey?.trim() ?? ''
      this.sessionKeys.delete(p)
      this.setSetting(`aiKey.${p}`, '')
      if (key) {
        const enc = this.secrets?.encrypt(key) ?? null
        if (enc) this.setSetting(`aiKey.${p}`, enc)
        else this.sessionKeys.set(p, key)
      }
    }
    this.emitStatus()
  }

  async ollamaModels(): Promise<Result<string[]>> {
    try {
      return { ok: true, value: await listOllamaModels(this.http, this.ollamaUrl) }
    } catch (err) {
      return { ok: false, error: this.aiErrorMessage(err) }
    }
  }

  /** Exactly what would be sent (nothing is sent). */
  async aiPreview(topic: AiTopic): Promise<Result<{ system: string; user: string }>> {
    if (topic.kind === 'comparison') return { ok: true, value: comparisonPrompt(this.getLanguage(), topic.comparison) }
    const snap = await this.buildSnapshot()
    if (!snap.ok) return snap
    if (!snap.value) return { ok: false, error: this.t('Import your build first') }
    const gear = await this.gearCheck()
    const prompt = buildCoachPrompt(this.getLanguage(), {
      snapshot: snap.value,
      verdicts: await this.verdicts(),
      gear: gear.ok ? gear.value : [],
      optimisations: this.cached(this.optimisationCache)
    })
    return { ok: true, value: { system: prompt.system, user: prompt.user } }
  }

  async askAi(topic: AiTopic): Promise<Result<AiAnswerDTO>> {
    const p = this.aiProvider()
    if (!p) return { ok: false, error: this.t('AI explanations are off: turn them on in Settings.') }
    const prompt = await this.aiPreview(topic)
    if (!prompt.ok) return prompt
    const model = this.aiModel(p)
    try {
      const answer = await askAi(
        { provider: p, model, apiKey: this.aiKey(p), ollamaUrl: this.ollamaUrl },
        { ...prompt.value, maxTokens: topic.kind === 'comparison' ? 400 : 700 },
        this.http
      )
      return { ok: true, value: { answer, provider: p, model } }
    } catch (err) {
      this.logFn?.(`AI (${p}, ${model}) failed: ${err instanceof Error ? err.message : String(err)}`)
      return { ok: false, error: this.aiErrorMessage(err) }
    }
  }

  // ── Build chat with calculations ──────────────────────────────────────────

  private chatKey(): string | null {
    const p = this.aiProvider()
    const v = this.activeVersionId()
    return p && v !== null ? `${v}|${p}|${this.aiModel(p)}|${this.getLanguage()}` : null
  }

  aiChat(): AiChatDTO {
    const key = this.chatKey()
    return { messages: this.chat && this.chat.key === key ? this.chat.messages : [], busy: this.chatBusy }
  }

  aiChatReset(): AiChatDTO {
    this.chat = null
    return this.aiChat()
  }

  async aiChatSend(message: string): Promise<Result<AiChatDTO>> {
    const text = message.trim()
    if (!text) return { ok: true, value: this.aiChat() }
    const p = this.aiProvider()
    if (!p) return { ok: false, error: this.t('AI explanations are off: turn them on in Settings.') }
    if (!this.pob) return { ok: false, error: this.pobMessage() }
    if (this.activeVersionId() === null) return { ok: false, error: this.t('Import your build first') }
    if (this.chatBusy) return { ok: false, error: this.t('The AI is still answering the previous question.') }
    this.chatBusy = true
    try {
      const key = this.chatKey()!
      if (!this.chat || this.chat.key !== key) {
        const brief = await this.aiPreview({ kind: 'build' })
        if (!brief.ok) return brief
        const snap = await this.buildSnapshot()
        const slots = snap.ok && snap.value ? (snap.value.items ?? []).map((i) => i.slot) : []
        // The build in detail (damage types, defences, gems, keystones), so the AI understands why it works.
        const details = await wrap(() => this.withPob(() => this.pob!.buildBreakdown()))
        const context = await this.aiChatContext()
        const chat = new ToolChat(
          { provider: p, model: this.aiModel(p), apiKey: this.aiKey(p), ollamaUrl: this.ollamaUrl },
          chatSystem(this.getLanguage(), brief.value.user, slots, details.ok ? breakdownText(details.value) : null, context),
          buildTools(this.buildCalc(slots)),
          this.http
        )
        this.chat = { key, chat, messages: [] }
      }
      const session = this.chat
      if (session.chat.length > 80) return { ok: false, error: this.t('This conversation is long: start a new one.') }
      session.messages = [...session.messages, { role: 'user', text }]
      try {
        const reply = await session.chat.send(text, (call) => this.emit('ai-progress', call))
        session.messages = [...session.messages, { role: 'assistant', text: reply.text, calls: reply.calls }]
        return { ok: true, value: this.aiChat() }
      } catch (err) {
        // The question is dropped, so the player can send it again.
        session.messages = session.messages.slice(0, -1)
        this.logFn?.(`AI chat failed: ${err instanceof Error ? err.message : String(err)}`)
        return { ok: false, error: this.aiErrorMessage(err) }
      }
    } finally {
      this.chatBusy = false
    }
  }

  /** Calculations the chat can run, on the active build (each one undone). */
  /**
   * What the app knows besides PoB's numbers, for the AI chat: every skill's DPS (and which one
   * the calculations use), the gear's quick wins, the guide followed and how far the player is,
   * and how their maps go. Each part is skipped when unavailable.
   */
  private async aiChatContext(): Promise<string[]> {
    const out: string[] = []
    const skills = await this.skillChoices()
    if (skills.ok && skills.value.groups.length) {
      out.push('--- Skills: DPS each would have as the main skill (PoB). The app calculates everything on the one marked "main" ---')
      for (const g of [...skills.value.groups].sort((a, b) => b.dps - a.dps)) out.push(`${g.name}: ${Math.round(g.dps)} DPS${g.main ? ' (main)' : ''}`)
    }
    const gear = await this.gearCheck()
    const wins = gear.ok ? gear.value.flatMap((g) => g.findings.filter((f) => f.level !== 'info').map((f) => `${g.slot}: ${f.message}`)) : []
    if (wins.length) out.push('--- Gear: quick wins the app found ---', ...wins.slice(0, 12))
    const guide = await this.guideComparison()
    if (guide.ok && guide.value) {
      const g = guide.value
      out.push(`--- Guide the player follows: ${g.guideName} (${[g.guideInfo.ascendancy ?? g.guideInfo.className, g.guideInfo.level ? `level ${g.guideInfo.level}` : null, g.guideInfo.mainSkill].filter(Boolean).join(', ')}) ---`)
      const far = g.slots.filter((s) => s.status !== 'match' && s.status !== 'not_in_guide').slice(0, 8)
      for (const s of far) {
        const miss = s.missing.slice(0, 3).map((m) => m.text)
        out.push(`${s.slot}: ${s.status}${s.guide ? `, guide has ${s.guide.name}` : ''}${miss.length ? `; missing ${miss.join(', ')}` : ''}`)
      }
      if (g.tree) {
        const nodes = [...g.tree.missing.keystones, ...g.tree.missing.notables].slice(0, 8).map((n) => `${n.name} (#${n.id})`)
        if (nodes.length) out.push(`Guide passives not taken yet: ${nodes.join(', ')}`)
      }
      if (g.skills) {
        const diff = g.skills.skills.filter((s) => s.status !== 'match').map((s) => `${s.skill}${s.missingSupports.length ? ` (missing ${s.missingSupports.join(', ')})` : ''}`)
        if (diff.length) out.push(`Guide gems different: ${diff.slice(0, 6).join('; ')}`)
      }
    }
    const verdicts = await this.verdicts()
    if (verdicts.length) out.push('--- What the app sees in the player\'s maps, bosses and build (last 30 days) ---', ...verdicts.slice(0, 8).map((v) => `${v.title}: ${v.detail}`))
    out.push(
      '--- App tools the player can use (point to them when useful) ---',
      'Build tab: "Calculations use: … change" picks the skill every number follows; "Your gear" ranks upgrades per slot; "Find an upgrade on trade" opens a weighted trade search (3 prefixes / 3 suffixes, base, weapon DPS); "Optimisations" lists the best passives and supports; "Passive tree" shows the tree and a respec plan; "Compare with a guide build". Dashboard: "Compare an item" (paste an item, PoB calculates it).'
    )
    return out
  }

  private buildCalc(slots: string[]): BuildCalc {
    const pob = () => this.pob!
    return {
      slots: () => slots,
      treeOptions: () => this.withPob(() => pob().treeOptions()),
      treeSwap: (add, remove) => this.withPob(() => pob().treeSwap(add, remove)),
      treePlan: async (remove, add) => {
        const r = await this.withPob(() => pob().treePlan(remove, add))
        const list = <T,>(v: T[] | Record<string, never>): T[] => (Array.isArray(v) ? v : [])
        return { removedIds: list(r.removedIds), addedIds: list(r.addedIds), lost: list(r.lost), gained: list(r.gained), before: r.before, diff: r.diff }
      },
      supportOptions: (tryIds) => this.withPob(() => pob().supportOptions(tryIds)),
      modImpact: (slot) => this.withPob(() => pob().modImpact(slot)),
      tradeWeights: (slot) => this.withPob(() => pob().tradeWeights(slot)),
      tradePreview: (slot, mods, keepLines) => this.withPob(() => pob().tradePreview(slot, mods, undefined, keepLines)),
      compareItem: (text) => this.withPob(() => pob().compareItem(text)),
      gemInfo: (name) => this.withPob(() => pob().gemInfo(name)),
      searchPassives: (query) => this.withPob(() => pob().searchPassives(query)),
      searchUniques: (query, itemType) => this.withPob(() => pob().searchUniques(query, itemType)),
      priceOf: (name) => this.priceBook.get(name)?.value ?? null
    }
  }

  private aiErrorMessage(err: unknown): string {
    const t = this.t
    if (!(err instanceof AiError)) return t('The AI did not answer: {error}', { error: err instanceof Error ? err.message : String(err) })
    switch (err.code) {
      case 'no-key':
        return t('No API key: add yours in Settings.')
      case 'bad-key':
        return t('Your API key was refused: check it in Settings.')
      case 'rate-limit':
        return t('Too many requests or no credit left on your AI account: try again later.')
      case 'unreachable':
        return this.aiProvider() === 'ollama'
          ? t('Ollama is not running on this computer: start it, then try again.')
          : t('The AI service could not be reached: check your connection.')
      case 'model':
        return t('Model not found: check its name in Settings ({error}).', { error: err.message })
      default:
        return t('The AI did not answer: {error}', { error: err.message })
    }
  }

  // ── Overlay ───────────────────────────────────────────────────────────────

  /** Show/hide hotkey of the overlay, null when turned off. */
  getOverlayHotkey(): string | null {
    const v = this.getSetting('overlayHotkey')
    if (v === null) return DEFAULT_OVERLAY_HOTKEY
    return v === '' ? null : v
  }

  setOverlayHotkey(accelerator: string | null): void {
    this.setSetting('overlayHotkey', accelerator ?? '')
    this.emitStatus()
  }

  setOverlay(change: { enabled?: boolean; visible?: boolean; locked?: boolean }): void {
    if (change.enabled !== undefined) {
      this.setSetting('overlayEnabled', change.enabled ? '1' : '0')
      // Turning it on shows it; turning it off locks it again.
      if (change.enabled) this.setSetting('overlayVisible', '1')
      else this.overlayUnlocked = false
    }
    if (change.visible !== undefined) this.setSetting('overlayVisible', change.visible ? '1' : '0')
    if (change.locked !== undefined) {
      this.overlayUnlocked = !change.locked
      // Unlocking to move it: it must be visible.
      if (!change.locked) this.setSetting('overlayVisible', '1')
    }
    this.emitStatus()
  }

  /** Where the player put the overlay (screen coordinates), null = default place. */
  getOverlayPosition(): { x: number; y: number } | null {
    try {
      const v = JSON.parse(this.getSetting('overlayPosition') ?? 'null') as { x: number; y: number } | null
      return v && Number.isFinite(v.x) && Number.isFinite(v.y) ? { x: Math.round(v.x), y: Math.round(v.y) } : null
    } catch {
      return null
    }
  }

  setOverlayPosition(pos: { x: number; y: number }): void {
    this.setSetting('overlayPosition', JSON.stringify({ x: Math.round(pos.x), y: Math.round(pos.y) }))
  }

  // ── Economy ───────────────────────────────────────────────────────────────

  /** Refresh prices from poe.ninja (only categories whose cache expired). One refresh at a time. */
  refreshPrices(): Promise<void> {
    if (!this.refreshing) {
      this.refreshing = this.doRefreshPrices().finally(() => {
        this.refreshing = null
      })
    }
    return this.refreshing
  }

  private async doRefreshPrices(): Promise<void> {
    try {
      // The league is checked again on every refresh: at league start poe.ninja lists the new
      // league, and the old prices must not stay. Unreachable: keep the one we had.
      const picked = this.getSetting('league') ?? (await this.pickLeague())
      const changed = picked !== null && picked !== this.league
      if (picked) this.league = picked
      const league = this.league ?? 'Standard'
      const book = new PriceBook()
      let failures = 0
      const jobs = [
        ...EXCHANGE_TYPES.map((t) => () => this.pricing.prices(league, t)),
        ...STASH_TYPES.map((t) => () => this.pricing.stashPrices(league, t))
      ]
      // First load: expose prices as each category arrives (≈ 1.5 s apart) instead of
      // waiting for all of them. Later refreshes swap the whole book at the end.
      const progressive = this.priceBook.size === 0 || changed
      if (progressive) this.priceBook = book
      if (changed) this.emitStatus()
      for (const job of jobs) {
        try {
          for (const p of await job()) book.add(p)
          if (progressive) this.emitStatus()
        } catch {
          failures++
        }
      }
      if (book.size > 0) this.priceBook = book
      const usage = this.pricing.usage()
      this.priceError = usage.pausedUntil
        ? `poe.ninja paused (${usage.pauseReason}) — using saved prices`
        : failures === jobs.length
          ? 'poe.ninja unreachable'
          : null
    } catch (err) {
      this.priceError = err instanceof Error ? err.message : String(err)
    }
    this.emitStatus()
  }

  searchPrices(query: string): PriceDTO[] {
    return this.priceBook.search(query)
  }

  presets(): PresetDTO[] {
    return this.economy.presets().map((p) => {
      const cost = this.economy.presetCost(p)
      return { ...p, costPerMap: cost.total, unpriced: cost.unpriced }
    })
  }

  savePreset(p: { id?: number; name: string; items: PresetItemDTO[] }): PresetDTO[] {
    if (p.id) this.economy.updatePreset(p.id, p.name, p.items)
    else {
      const created = this.economy.createPreset(p.name, p.items)
      if (this.activePresetId() === null) this.setSetting('activePresetId', String(created.id))
    }
    this.emitStatus()
    return this.presets()
  }

  deletePreset(id: number): PresetDTO[] {
    this.economy.deletePreset(id)
    if (this.activePresetId() === id) this.deleteSetting('activePresetId')
    this.emitStatus()
    return this.presets()
  }

  setActivePreset(id: number | null, autoApply: boolean): void {
    if (id === null) this.deleteSetting('activePresetId')
    else this.setSetting('activePresetId', String(id))
    this.setSetting('autoApplyPreset', autoApply ? '1' : '0')
    this.emitStatus()
  }

  runLines(runId: string): RunLinesDTO {
    const l = this.economy.runLines(runId)
    const map = (x: { id: number; label: string; quantity: number; unitValue: number | null }) => ({
      id: x.id,
      label: x.label,
      quantity: x.quantity,
      unitValue: x.unitValue
    })
    const meta = this.database.db.prepare('SELECT kind, outcome FROM runs WHERE id = ?').get(runId) as
      | { kind: 'map' | 'boss'; outcome: 'kill' | 'fail' | null }
      | undefined
    return {
      runId,
      kind: meta?.kind ?? 'map',
      outcome: meta?.outcome ?? null,
      strategyId: l.strategyId,
      investments: l.investments.map(map),
      loot: l.loot.map(map)
    }
  }

  // ── Sessions ──────────────────────────────────────────────────────────────

  startSession(s: StartSessionDTO): void {
    const target = s.targetCount && s.targetCount > 0 ? Math.floor(s.targetCount) : null
    this.sessions.start({
      mode: s.mode,
      targetCount: s.mode === 'hideout' ? null : target,
      bossName: s.mode === 'boss' ? s.bossName?.trim() || null : null,
      activity: s.mode === 'hideout' ? (s.activity ?? 'stash') : null
    })
    // Boss arenas are not "Map…" areas: track every non-safe area as an attempt.
    this.tracker.setTrackOtherAreas(s.mode === 'boss')
    const current = this.tracker.getCurrentRun()
    const session = this.sessions.active()
    if (current && session) this.sessions.attachRun(current.id, session.id, session.mode === 'boss' ? 'boss' : 'map')
    this.emitStatus()
  }

  endSession(): void {
    this.sessions.endActive()
    this.tracker.setTrackOtherAreas(false)
    this.emitStatus()
  }

  sessionHistory(): SessionSummaryDTO[] {
    return this.sessions
      .list(100)
      .map((s) => this.sessions.summary(s.id))
      .filter((s): s is SessionSummary => s !== null)
      .map(toSessionDTO)
  }

  setRunOutcome(runId: string, outcome: 'kill' | 'fail' | null): RunLinesDTO {
    this.sessions.setOutcome(runId, outcome)
    this.emitStatus()
    return this.runLines(runId)
  }

  sessionLines(sessionId: number): SessionLineDTO[] {
    return this.sessions.lines(sessionId).map((l) => ({
      id: l.id,
      direction: l.direction,
      label: l.label,
      quantity: l.quantity,
      unitValue: l.unitValue
    }))
  }

  addSessionLine(
    sessionId: number,
    line: { direction: 'spent' | 'gained'; label: string; itemId?: string; quantity: number; manualValue?: number }
  ): SessionLineDTO[] {
    this.sessions.addLine(sessionId, line)
    this.emitStatus()
    return this.sessionLines(sessionId)
  }

  removeSessionLine(sessionId: number, lineId: number): SessionLineDTO[] {
    this.sessions.removeLine(lineId)
    this.emitStatus()
    return this.sessionLines(sessionId)
  }

  private activeSessionSummary(): SessionSummaryDTO | null {
    const a = this.sessions.active()
    const sum = a ? this.sessions.summary(a.id) : null
    return sum ? toSessionDTO(sum) : null
  }

  applyPresetToRun(runId: string, presetId: number): RunLinesDTO {
    this.economy.applyPreset(runId, presetId)
    this.emitStatus()
    return this.runLines(runId)
  }

  addLoot(runId: string, item: { label: string; itemId?: string; quantity: number; manualValue?: number }): RunLinesDTO {
    this.economy.addLoot(runId, item)
    this.emitStatus()
    return this.runLines(runId)
  }

  removeLine(runId: string, kind: 'loot' | 'investment', lineId: number): RunLinesDTO {
    if (kind === 'loot') this.economy.removeLoot(lineId)
    else this.economy.removeInvestment(lineId)
    this.emitStatus()
    return this.runLines(runId)
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  private async startPob(): Promise<void> {
    if (!this.pob) return
    const pob = this.pob
    try {
      // withPob starts the engine and loads the player's build.
      await this.withPob(async () => {
        this.pobVersion = (await pob.ping()).version ?? null
      })
      this.pobError = null
    } catch (err) {
      this.pobError = err instanceof Error ? err.message : String(err)
    }
    this.emitStatus()
  }

  /**
   * Run an engine operation in the queue. Starts the engine if needed and, after a
   * (re)start, loads the player's active build first, so a crash never leaves the
   * engine on an empty build.
   */
  private withPob<T>(fn: () => Promise<T>): Promise<T> {
    const run = async () => {
      const pob = this.pob
      if (pob) {
        await pob.start()
        if (pob.startCount !== this.loadedGeneration) {
          await this.loadActiveVersion()
          this.loadedGeneration = pob.startCount
        }
      }
      return fn()
    }
    const next = this.pobQueue.then(run, run)
    this.pobQueue = next.catch(() => undefined)
    return next
  }

  /** Put the player's active build back in the engine (or an empty build). Call inside withPob. */
  private async loadActiveVersion(): Promise<void> {
    const versionId = this.activeVersionId()
    const version = versionId !== null ? this.builds.getVersion(versionId) : null
    if (version) await this.pob!.loadCode(version.pobCode)
    else await this.pob!.newBuild()
  }

  /** Current softcore challenge league from poe.ninja, or null when unreachable. */
  private async pickLeague(): Promise<string | null> {
    try {
      const leagues = await this.pricing.leagues()
      // poe.ninja lists the current challenge league first. Not Hardcore, SSF, Standard,
      // Ruthless, nor the Early Access leagues that 1.0 closes to new characters.
      const sc = leagues.find((l) => !/^(HC |Hardcore|SSF|Standard)|Ruthless|Early Access/i.test(`${l.name} ${l.id}`))
      return sc?.id ?? 'Standard'
    } catch {
      return null
    }
  }

  private activeBuild(): ActiveBuildDTO | null {
    const id = this.activeVersionId()
    const v = id !== null ? this.builds.getVersion(id) : null
    if (!v) return null
    return {
      buildId: v.buildId,
      name: v.buildName,
      versionId: v.id,
      versionLabel: v.label,
      versionCount: this.builds.versionsOf(v.buildId).length
    }
  }

  private activeVersionId(): number | null {
    const v = this.getSetting('activeBuildVersionId')
    return v ? Number(v) : null
  }

  private activePresetId(): number | null {
    const v = this.getSetting('activePresetId')
    return v ? Number(v) : null
  }

  emitStatus(): void {
    if (this.stopped) return
    this.emit('status', this.status())
  }

  private getSetting(key: string): string | null {
    const row = this.database.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
      | { value: string }
      | undefined
    return row?.value ?? null
  }

  private setSetting(key: string, value: string): void {
    this.database.db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value)
  }

  private deleteSetting(key: string): void {
    this.database.db.prepare('DELETE FROM settings WHERE key = ?').run(key)
  }
}

function toDTO(r: Run | StoredRun, endReason: string | null): RunDTO {
  return {
    id: r.id,
    areaId: r.areaId,
    areaName: r.areaName,
    areaLevel: r.areaLevel,
    startedAt: r.startedAt.toISOString(),
    endedAt: r.endedAt ? r.endedAt.toISOString() : null,
    activeMs: r.activeMs,
    deaths: r.deaths,
    reentries: r.reentries,
    endReason,
    ...('kind' in r ? { kind: r.kind, outcome: r.outcome } : {})
  }
}

interface StoredGuide {
  code: string
  name: string
  importedAt: string
  info: BuildSnapshotDTO['info']
  stats: Record<string, number>
  items: DetailedItem[]
  tree?: TreeDetail
  skills?: SkillGroup[]
}

function toSessionDTO(s: SessionSummary): SessionSummaryDTO {
  const { session, ...rest } = s
  return {
    id: session.id,
    mode: session.mode,
    targetCount: session.targetCount,
    bossName: session.bossName,
    activity: session.activity,
    startedAt: session.startedAt.toISOString(),
    endedAt: session.endedAt ? session.endedAt.toISOString() : null,
    ...rest
  }
}

function toProfitDTO(s: ProfitSummary): ProfitSummaryDTO {
  return {
    runs: s.runs,
    activeMs: s.activeMs,
    invested: s.invested,
    looted: s.looted,
    profit: s.profit,
    profitPerHour: s.profitPerHour,
    runsWithLoot: s.runsWithLoot
  }
}

function defaultBuildName(snap: BuildSnapshotDTO): string {
  const cls = snap.info.ascendancy && snap.info.ascendancy !== 'None' ? snap.info.ascendancy : snap.info.className
  return [snap.info.mainSkill, cls].filter(Boolean).join(' ') || 'My build'
}

/** Item name from copied text: the line after "Rarity: …". */
function firstItemName(itemText: string): string {
  const lines = itemText.split('\n').map((l) => l.trim())
  const i = lines.findIndex((l) => l.startsWith('Rarity:'))
  return (i >= 0 ? lines[i + 1] : undefined) || 'item'
}

async function wrap<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, value: await fn() }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
