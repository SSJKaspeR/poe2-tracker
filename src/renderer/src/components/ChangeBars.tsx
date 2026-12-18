import type { KeyChange } from '@shared/statChanges'
import { formatStat, isImprovement, statLabel } from '../format'
import { useT } from '../store'

const RES_CAP = 75

/** Change in % for the bar: resistances in points (they are already %), the rest relative. */
function pctOf(c: KeyChange): number {
  if (c.key.endsWith('Resist')) return c.delta
  if (c.key === 'EffectiveMovementSpeedMod') return c.delta * 100
  return c.before !== 0 ? (c.delta / Math.abs(c.before)) * 100 : c.delta > 0 ? 100 : -100
}

/**
 * Key numbers of a change, before → after, each with a bar going right (up) or left (down)
 * from the middle, green when better. A resistance falling under the cap is flagged.
 */
export function ChangeBars({ changes, empty }: { changes: KeyChange[]; empty?: string }) {
  const t = useT()
  if (changes.length === 0) return <p className="text-xs text-stone-500">{empty ?? t('No change to your key numbers.')}</p>
  const scale = Math.max(10, ...changes.map((c) => Math.abs(pctOf(c))))
  return (
    <div className="space-y-1 text-xs" role="list" aria-label={t('What changes')}>
      {changes.map((c) => {
        const pct = pctOf(c)
        const good = isImprovement(c.key, c.delta)
        const width = Math.min(50, (Math.abs(pct) / scale) * 50)
        const uncapped = c.key.endsWith('Resist') && c.key !== 'ChaosResist' && c.after < RES_CAP && c.before >= RES_CAP
        const label = c.key.endsWith('Resist') ? `${c.delta > 0 ? '+' : ''}${Math.round(c.delta)}` : `${pct > 0 ? '+' : ''}${pct.toFixed(Math.abs(pct) < 10 ? 1 : 0)}%`
        return (
          <div key={c.key} role="listitem" className="grid grid-cols-[8.5rem_1fr_7.5rem] items-center gap-2">
            <span className="truncate text-stone-400">{statLabel(c.key, t)}</span>
            <span className="relative h-2 rounded bg-stone-800">
              <span className="absolute left-1/2 top-0 h-2 w-px bg-stone-600" />
              <span
                className={`absolute top-0 h-2 rounded ${good ? 'bg-emerald-500' : 'bg-red-500'}`}
                style={pct >= 0 ? { left: '50%', width: `${width}%` } : { right: '50%', width: `${width}%` }}
              />
            </span>
            <span className={`text-right tabular-nums ${good ? 'text-emerald-400' : 'text-red-400'}`}>
              {formatStat(c.key, c.before)} → {formatStat(c.key, c.after)} <span className="text-stone-500">({label})</span>
              {uncapped && <span className="ml-1 text-amber-300">⚠</span>}
            </span>
          </div>
        )
      })}
    </div>
  )
}
