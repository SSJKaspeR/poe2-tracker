import { useEffect, useMemo, useState } from 'react'
import type { GearCheckDTO, ItemSheetDTO, RuneAdviceDTO, UpgradePriorityDTO } from '@shared/ipc'
import type { Translator } from '@shared/i18n'
import { Button, Card } from './Card'
import { useMoney, useT, useTracker } from '../store'
import { DamageStrip } from './BuildSkill'

const RARITY_COLOR: Record<string, string> = {
  UNIQUE: 'text-orange-300',
  RARE: 'text-yellow-200',
  MAGIC: 'text-sky-300',
  NORMAL: 'text-stone-200'
}

interface Slot {
  slot: string
  name: string
  rarity: string
}

/** Short gain label: "+16% EHP · +12% DPS" (the bigger first). */
function gainChips(t: Translator, p: UpgradePriorityDTO): string[] {
  const out: { v: number; label: string }[] = []
  if (Math.round(p.dps) > 0) out.push({ v: p.dps, label: t('+{n}% DPS', { n: Math.round(p.dps) }) })
  if (Math.round(p.ehp) > 0) out.push({ v: p.ehp, label: t('+{n}% EHP', { n: Math.round(p.ehp) }) })
  return out.sort((a, b) => b.v - a.v).map((x) => x.label)
}

/**
 * All the gear advice in one place: a tile per slot (upgrade rank and gain, quick wins, empty
 * sockets), and the details of the chosen slot only — quick wins, what a good rare would bring,
 * runes, and what each line of the item is worth.
 */
export function GearOverview({ items, gear, onTrade }: { items: Slot[]; gear: GearCheckDTO[] | null; onTrade: (slot: string) => void }) {
  const versionId = useTracker((s) => s.status?.build?.versionId ?? null)
  const language = useTracker((s) => s.status?.language)
  const priceCount = useTracker((s) => s.status?.prices.count ?? 0)
  const t = useT()
  const [prio, setPrio] = useState<UpgradePriorityDTO[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [runes, setRunes] = useState<RuneAdviceDTO[]>([])
  const [sheets, setSheets] = useState<ItemSheetDTO[]>([])
  const [selected, setSelected] = useState<string | null>(null)

  useEffect(() => window.tracker.onUpgradeProgress(setProgress), [])
  useEffect(() => {
    setPrio(null)
    setError(null)
    setSelected(null)
    if (versionId === null) return
    void window.tracker.getItemSheets().then((r) => setSheets(r.ok ? r.value : []))
  }, [versionId, language])
  useEffect(() => {
    if (versionId === null) return
    void window.tracker.getRuneAdvice().then((r) => setRunes(r.ok ? r.value : []))
  }, [versionId, priceCount > 0, language])

  async function analyse() {
    setBusy(true)
    setError(null)
    const r = await window.tracker.getUpgradePriorities()
    setBusy(false)
    setProgress(null)
    if (r.ok) {
      setPrio(r.value)
      if (r.value[0]) setSelected(r.value[0].slot)
    } else setError(r.error)
  }

  const rank = useMemo(() => new Map((prio ?? []).map((p, i) => [p.slot, i + 1])), [prio])
  const findingsOf = (slot: string) => (gear?.find((g) => g.slot === slot)?.findings ?? []).filter((f) => f.level !== 'info')
  const runesOf = (slot: string) => runes.find((r) => r.slot === slot)
  // Slots in order of what to do first: ranked upgrades, then quick wins, then the rest.
  const ordered = useMemo(() => {
    const weight = (s: Slot) => rank.get(s.slot) ?? 100 + (findingsOf(s.slot).length ? 0 : 50)
    return [...items].sort((a, b) => weight(a) - weight(b))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, rank, gear])

  const quick = items.reduce((n, s) => n + findingsOf(s.slot).filter((f) => f.level === 'easy').length, 0)
  const empty = runes.reduce((n, r) => n + r.empty, 0)
  const current = selected ?? ordered.find((s) => findingsOf(s.slot).length || runesOf(s.slot))?.slot ?? ordered[0]?.slot ?? null

  return (
    <Card
      title={t('Your gear')}
      actions={
        <div className="flex items-center gap-2">
          {busy && progress && (
            <span className="text-xs text-stone-500">{t('{done} / {total} slots', { done: progress.done, total: progress.total })}</span>
          )}
          <Button variant={prio ? 'ghost' : 'primary'} onClick={() => void analyse()} disabled={busy || items.length === 0}>
            {busy ? t('Analysing…') : prio ? t('Rank again') : t('Rank my upgrades')}
          </Button>
        </div>
      }
    >
      {items.length === 0 ? (
        <p className="text-sm text-stone-500">{t('No item in the imported build.')}</p>
      ) : (
        <>
          <DamageStrip />
          <div className="mb-3 flex flex-wrap gap-2 text-xs" data-testid="gear-summary">
            {quick > 0 ? (
              <span className="rounded-full bg-amber-950/60 px-2 py-0.5 text-amber-300">
                ▲ {quick > 1 ? t('{n} quick wins', { n: quick }) : t('{n} quick win', { n: quick })}
              </span>
            ) : (
              <span className="rounded-full bg-emerald-950/60 px-2 py-0.5 text-emerald-300">✓ {t('No quick win left')}</span>
            )}
            {empty > 0 && (
              <span className="rounded-full bg-sky-950/60 px-2 py-0.5 text-sky-300">
                ◇ {empty > 1 ? t('{n} empty sockets', { n: empty }) : t('{n} empty socket', { n: empty })}
              </span>
            )}
            {!prio && !busy && <span className="text-stone-500">{t('“Rank my upgrades”: PoB tells you which slot deserves your currency first.')}</span>}
            {error && <span className="text-red-400">{error}</span>}
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4" role="list" aria-label={t('Gear slots')}>
            {ordered.map((s) => {
              const r = rank.get(s.slot)
              const p = prio?.find((x) => x.slot === s.slot)
              const f = findingsOf(s.slot)
              const sockets = runesOf(s.slot)?.empty ?? 0
              const isSel = s.slot === current
              const top = r !== undefined && r <= 3 && p && p.score > 0
              return (
                <button
                  key={s.slot}
                  type="button"
                  role="listitem"
                  aria-label={s.slot}
                  aria-pressed={isSel}
                  onClick={() => setSelected(s.slot)}
                  className={`flex min-h-[5.5rem] flex-col rounded-md border p-2 text-left transition ${
                    isSel ? 'border-ember-500 bg-stone-800/70' : top ? 'border-ember-500/40 bg-stone-900 hover:border-ember-500/80' : 'border-stone-800 bg-stone-900 hover:border-stone-600'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1 text-xs">
                    <span className="truncate text-stone-500">{s.slot}</span>
                    {r !== undefined && p && p.score > 0 && (
                      <span className={`shrink-0 rounded px-1 tabular-nums ${top ? 'bg-ember-500 text-stone-950' : 'bg-stone-800 text-stone-400'}`}>#{r}</span>
                    )}
                  </div>
                  <div className={`mt-0.5 line-clamp-2 text-sm leading-tight ${RARITY_COLOR[s.rarity] ?? 'text-stone-200'}`} title={s.name}>
                    {s.name}
                  </div>
                  <div className="mt-auto flex flex-wrap gap-1 pt-1 text-[0.6875rem]">
                    {p && gainChips(t, p).slice(0, 1).map((g) => (
                      <span key={g} className="rounded bg-emerald-950/70 px-1 text-emerald-300">
                        {g}
                      </span>
                    ))}
                    {f.length > 0 && <span className="rounded bg-amber-950/70 px-1 text-amber-300">▲ {f.length}</span>}
                    {sockets > 0 && <span className="rounded bg-sky-950/70 px-1 text-sky-300">◇ {sockets}</span>}
                    {p && p.score <= 0 && f.length === 0 && sockets === 0 && <span className="text-emerald-400">✓ {t('good')}</span>}
                  </div>
                </button>
              )
            })}
          </div>

          {current && (
            <SlotDetail
              key={current}
              slot={items.find((s) => s.slot === current)!}
              rank={rank.get(current)}
              prio={prio?.find((x) => x.slot === current) ?? null}
              findings={findingsOf(current)}
              runes={runesOf(current) ?? null}
              sheet={sheets.find((x) => x.slot === current) ?? null}
              onTrade={onTrade}
            />
          )}
        </>
      )}
    </Card>
  )
}

function SlotDetail({
  slot,
  rank,
  prio,
  findings,
  runes,
  sheet,
  onTrade
}: {
  slot: Slot
  rank: number | undefined
  prio: UpgradePriorityDTO | null
  findings: GearCheckDTO['findings']
  runes: RuneAdviceDTO | null
  sheet: ItemSheetDTO | null
  onTrade: (slot: string) => void
}) {
  const t = useT()
  const money = useMoney()
  const [showLines, setShowLines] = useState(false)
  const maxScore = Math.max(1e-9, ...(sheet?.lines ?? []).map((l) => Math.abs(l.score)))
  return (
    <div className="mt-3 rounded-md border border-stone-800 bg-stone-950/60 p-3 text-sm" data-testid="gear-detail" aria-label={t('{slot} details', { slot: slot.slot })}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs text-stone-500">
            {slot.slot}
            {rank !== undefined && prio && prio.score > 0 && ` · ${t('upgrade #{n}', { n: rank })}`}
          </div>
          <div className={`truncate font-medium ${RARITY_COLOR[slot.rarity] ?? 'text-stone-200'}`}>{slot.name}</div>
        </div>
        <Button variant="ghost" onClick={() => onTrade(slot.slot)}>
          {t('Find on trade →')}
        </Button>
      </div>

      <div className="mt-3 grid gap-3 md:grid-cols-2">
        {findings.length > 0 && (
          <Section title={t('Quick wins')} tone="text-amber-300">
            <ul className="space-y-0.5">
              {findings.map((f) => (
                <li key={f.kind} className={f.level === 'easy' ? 'text-amber-300' : 'text-sky-300'}>
                  {f.level === 'easy' ? '▲' : '◆'} {f.message}
                </li>
              ))}
            </ul>
          </Section>
        )}

        {prio && (
          <Section title={t('A good rare here')} tone="text-emerald-300">
            {prio.score > 0 ? (
              <>
                <div className="flex flex-wrap gap-1">
                  {gainChips(t, prio).map((g) => (
                    <span key={g} className="rounded bg-emerald-950/70 px-1.5 text-emerald-300">
                      {g}
                    </span>
                  ))}
                </div>
                {prio.lookFor.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1" aria-label={t('Stats to look for')}>
                    {prio.lookFor.slice(0, 5).map((s) => (
                      <span key={s} className="rounded border border-stone-700 px-1.5 text-stone-300">
                        {s}
                      </span>
                    ))}
                  </div>
                )}
                {prio.freeAffixes > 0 && (
                  <p className="mt-1.5 text-amber-300">
                    {prio.freeAffixes > 1
                      ? t('{n} free affixes: Exalted Orb', { n: prio.freeAffixes })
                      : t('{n} free affix: Exalted Orb', { n: prio.freeAffixes })}
                  </p>
                )}
              </>
            ) : (
              <p className="text-stone-500">{t('little: this slot is already good')}</p>
            )}
          </Section>
        )}

        {runes && runes.options.length > 0 && (
          <Section
            title={runes.empty > 1 ? t('{n} empty sockets', { n: runes.empty }) : t('{n} empty socket', { n: runes.empty })}
            tone="text-sky-300"
          >
            <ul className="space-y-0.5" aria-label={t('Rune advice')}>
              {runes.options.slice(0, 2).map((o, i) => (
                <li key={o.name} className="flex justify-between gap-2" title={o.impact.map((l) => l.text).join(', ')}>
                  <span className="truncate text-stone-200">
                    {o.count > 1 ? `${o.count} × ` : ''}
                    {o.name}
                    {i === 0 && <span className="ml-1 text-emerald-400">★</span>}
                    {o.name === runes.bestValue && <span className="ml-1 text-amber-300">{t('value')}</span>}
                  </span>
                  <span className="shrink-0 tabular-nums text-stone-500">{o.price !== null ? `≈ ${money(o.price)}` : '—'}</span>
                </li>
              ))}
            </ul>
          </Section>
        )}

        {sheet && sheet.lines.length > 0 && (
          <Section title={t('What each line is worth')} tone="text-stone-300">
            <ul className="space-y-1" aria-label={t('Item lines')}>
              {(showLines ? sheet.lines : sheet.lines.slice(0, 4)).map((l, i) => {
                const pct = Math.round((Math.abs(l.score) / maxScore) * 100)
                const weakest = i === sheet.weakest
                return (
                  <li key={`${l.kind}-${i}`} title={l.effects.length ? l.effects.join(', ') : t('Does nothing for your build')}>
                    <div className="flex justify-between gap-2">
                      <span className={`truncate ${l.kind === 'implicit' ? 'text-sky-300' : l.fractured ? 'text-amber-200' : 'text-stone-200'}`}>{l.text}</span>
                      {weakest && <span className="shrink-0 text-amber-300">{t('replace first')}</span>}
                      {l.fractured && (
                        <span className="shrink-0 text-stone-500" title={t('Fractured: locked on the item, it cannot be changed.')}>
                          {t('fractured')}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 h-1 rounded bg-stone-800">
                      <div className={`h-1 rounded ${weakest ? 'bg-amber-500' : 'bg-emerald-600'}`} style={{ width: `${Math.max(pct, l.effects.length ? 4 : 0)}%` }} />
                    </div>
                  </li>
                )
              })}
            </ul>
            {sheet.lines.length > 4 && (
              <button type="button" className="mt-1 text-stone-500 hover:text-stone-300" onClick={() => setShowLines(!showLines)}>
                {showLines ? t('Show less') : t('Show all {n} lines', { n: sheet.lines.length })}
              </button>
            )}
          </Section>
        )}
      </div>
    </div>
  )
}

function Section({ title, tone, children }: { title: string; tone: string; children: React.ReactNode }) {
  return (
    <div className="text-xs">
      <div className={`mb-1 font-medium uppercase tracking-wide ${tone}`}>{title}</div>
      {children}
    </div>
  )
}
