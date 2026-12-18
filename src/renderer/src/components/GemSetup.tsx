import { useState } from 'react'
import type { OptimisationsDTO } from '@shared/ipc'
import type { KeyChange } from '@shared/statChanges'
import { ChangeBars } from './ChangeBars'
import { useMoney, useT } from '../store'

type Supports = NonNullable<OptimisationsDTO['supports']>

/** DPS change in % from the key changes (0 when none). */
function dpsPct(changes: KeyChange[]): number {
  const c = changes.find((x) => x.key === 'CombinedDPS')
  return c && c.before !== 0 ? (c.delta / Math.abs(c.before)) * 100 : 0
}

const pctText = (n: number) => `${n > 0 ? '+' : ''}${n.toFixed(Math.abs(n) < 10 ? 1 : 0)}%`

type Focus = { kind: 'current'; name: string } | { kind: 'swap'; add: string } | { kind: 'candidate'; id: string } | null

/**
 * The main skill's link as gems: what each support brings now, the swaps and additions PoB
 * found, each with a DPS bar; click one to see the link after the change and every key number
 * before → after.
 */
export function GemSetup({ supports }: { supports: Supports }) {
  const t = useT()
  const money = useMoney()
  const [focus, setFocus] = useState<Focus>(() =>
    supports.swaps[0] ? { kind: 'swap', add: supports.swaps[0].add } : supports.candidates[0] ? { kind: 'candidate', id: supports.candidates[0].id } : null
  )

  if (supports.error) {
    return (
      <section aria-label={t('Support gems')}>
        <h4 className="mb-1 font-medium text-stone-200">{t('Supports of your main skill')}</h4>
        <p className="text-stone-500">{supports.error}</p>
      </section>
    )
  }

  const ideas = [
    ...supports.swaps.map((s) => ({ key: `swap-${s.add}`, focus: { kind: 'swap', add: s.add } as Focus, label: `${s.remove} → ${s.add}`, pct: dpsPct(s.changes), score: s.score, costs: s.costs, price: null as number | null, lineage: false })),
    ...supports.candidates.map((c) => ({
      key: `cand-${c.id}`,
      focus: { kind: 'candidate', id: c.id } as Focus,
      label: c.replaces ? `${c.replaces} → ${c.name}` : `+ ${c.name}`,
      pct: dpsPct(c.changes),
      score: c.score,
      costs: c.costs,
      price: c.price,
      lineage: c.lineage
    }))
  ]
  const bestIdea = Math.max(1, ...ideas.map((i) => Math.abs(i.score)))
  const same = (a: Focus, b: Focus) => JSON.stringify(a) === JSON.stringify(b)

  // The link after the focused change: which gem leaves, which one comes.
  let leaving: string | null = null
  let coming: string | null = null
  let changes: KeyChange[] = []
  let title = ''
  let note: string | null = null
  if (focus?.kind === 'current') {
    const c = supports.current.find((x) => x.name === focus.name)
    changes = c?.changes ?? []
    title = t('What {gem} brings now', { gem: focus.name })
    note = c?.note ?? null
  } else if (focus?.kind === 'swap') {
    const s = supports.swaps.find((x) => x.add === focus.add)
    if (s) {
      leaving = s.remove
      coming = s.add
      changes = s.changes
      title = t('Replace {old} with {gem}', { old: s.remove, gem: s.add })
    }
  } else if (focus?.kind === 'candidate') {
    const c = supports.candidates.find((x) => x.id === focus.id)
    if (c) {
      leaving = c.replaces
      coming = c.name
      changes = c.changes
      title = c.replaces ? t('Replace {old} with {gem}', { old: c.replaces, gem: c.name }) : t('Add {gem}', { gem: c.name })
    }
  }

  const chip = (name: string, opts: { main?: boolean; leaving?: boolean; coming?: boolean; onClick?: () => void; pct?: number }) => (
    <button
      key={name + (opts.coming ? '-new' : '')}
      type="button"
      onClick={opts.onClick}
      disabled={!opts.onClick}
      className={`flex flex-col items-center rounded-md border px-2 py-1 text-xs ${
        opts.main
          ? 'border-ember-500 bg-ember-500/15 text-ember-400'
          : opts.leaving
            ? 'border-red-800 bg-red-950/50 text-red-300 line-through'
            : opts.coming
              ? 'border-emerald-700 bg-emerald-950/60 text-emerald-300'
              : 'border-stone-700 bg-stone-900 text-stone-200 hover:border-stone-500'
      }`}
    >
      <span className="max-w-[9rem] truncate">{name}</span>
      {opts.pct !== undefined && (
        <span className={`tabular-nums ${opts.pct > 0 ? 'text-emerald-400' : opts.pct < 0 ? 'text-red-400' : 'text-stone-500'}`}>{pctText(opts.pct)}</span>
      )}
    </button>
  )

  return (
    <section aria-label={t('Support gems')} data-testid="gem-setup">
      <h4 className="mb-2 font-medium text-stone-200">
        {supports.skill ? t('Supports of {skill}', { skill: supports.skill }) : t('Supports of your main skill')}
      </h4>

      {/* The link now: each support with what it brings to DPS (click for every number). */}
      <div className="flex flex-wrap items-center gap-1.5" role="list" aria-label={t('Current link')}>
        {supports.skill && chip(supports.skill, { main: true })}
        {supports.current.map((c) =>
          chip(c.name, { pct: dpsPct(c.changes), onClick: () => setFocus({ kind: 'current', name: c.name }) })
        )}
      </div>

      {ideas.length > 0 && (
        <>
          <p className="mt-3 text-xs uppercase tracking-wide text-stone-500">{t('Better supports (PoB)')}</p>
          <ul className="mt-1 space-y-1" aria-label={t('Support ideas')}>
            {ideas.map((i) => (
              <li key={i.key}>
                <button
                  type="button"
                  onClick={() => setFocus(i.focus)}
                  className={`grid w-full grid-cols-[1fr_8rem_4.5rem] items-center gap-2 rounded px-2 py-1 text-left text-xs ${
                    same(focus, i.focus) ? 'bg-stone-800' : 'hover:bg-stone-800/60'
                  }`}
                >
                  <span className="truncate text-stone-200">
                    {i.label}
                    {i.lineage && <span className="ml-1 rounded bg-violet-900/60 px-1 text-[0.625rem] text-violet-300">{t('Lineage')}</span>}
                    {i.costs.length > 0 && <span className="ml-1 text-amber-300" title={i.costs.map((c) => c.text).join(' · ')}>⚠</span>}
                    {i.price !== null && <span className="ml-1 text-stone-500">≈ {money(i.price)}</span>}
                  </span>
                  <span className="h-1.5 rounded bg-stone-800">
                    <span className="block h-1.5 rounded bg-emerald-500" style={{ width: `${Math.max(3, (Math.abs(i.score) / bestIdea) * 100)}%` }} />
                  </span>
                  <span className={`text-right tabular-nums ${i.pct > 0 ? 'text-emerald-400' : 'text-stone-400'}`}>{i.pct ? `${pctText(i.pct)} DPS` : ''}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      {focus && title && (
        <div className="mt-3 rounded-md border border-stone-800 bg-stone-950/60 p-3" data-testid="gem-detail">
          <div className="mb-2 text-xs font-medium text-stone-300">{title}</div>
          {(leaving || coming) && (
            <div className="mb-3 flex flex-wrap items-center gap-1.5" aria-label={t('Link after the change')}>
              {supports.skill && chip(supports.skill, { main: true })}
              {supports.current.map((c) => chip(c.name, { leaving: c.name === leaving }))}
              {coming && chip(coming, { coming: true })}
            </div>
          )}
          <ChangeBars changes={changes} />
          {note && <p className="mt-2 text-xs text-amber-300">{note}</p>}
          {focus.kind !== 'current' &&
            (() => {
              const costs =
                focus.kind === 'swap'
                  ? (supports.swaps.find((x) => x.add === focus.add)?.costs ?? [])
                  : (supports.candidates.find((x) => x.id === focus.id)?.costs ?? [])
              return costs.length > 0 ? <p className="mt-2 text-xs text-amber-300">⚠ {costs.map((c) => c.text).join(' · ')}</p> : null
            })()}
        </div>
      )}

      <p className="mt-2 text-xs text-stone-600">
        {t('PoB measures single-target damage and effective HP. A support gem can only be used once in PoE 2: those of your other skills are left out.')}
      </p>
    </section>
  )
}
