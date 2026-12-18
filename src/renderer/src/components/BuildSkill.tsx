import { useEffect, useState } from 'react'
import type { DamageProfileDTO, SkillChoicesDTO } from '@shared/ipc'
import { damageTypeName, explainDamage } from '@shared/damageExplain'
import { useT, useTracker } from '../store'

const TYPE_COLOR: Record<string, string> = {
  Physical: 'bg-stone-300',
  Fire: 'bg-orange-500',
  Cold: 'bg-sky-400',
  Lightning: 'bg-yellow-300',
  Chaos: 'bg-fuchsia-500'
}

const fmtDps = (n: number) => (n >= 10_000 ? `${(n / 1000).toFixed(0)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : n.toFixed(0))

/**
 * The skill every calculation uses (PoB's main skill), and a way to pick another one: imports
 * often make a buff or a movement skill the main one. A change is saved as a new build version.
 */
export function MainSkillPicker({ current }: { current: string | null | undefined }) {
  const t = useT()
  const versionId = useTracker((s) => s.status?.build?.versionId ?? null)
  const [open, setOpen] = useState(false)
  const [choices, setChoices] = useState<SkillChoicesDTO | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setOpen(false)
    setChoices(null)
    setError(null)
  }, [versionId])

  async function toggle() {
    if (open) return setOpen(false)
    setOpen(true)
    if (choices) return
    setBusy(true)
    const r = await window.tracker.getSkillChoices()
    setBusy(false)
    if (r.ok) setChoices(r.value)
    else setError(r.error)
  }

  async function pick(group: number) {
    setBusy(true)
    const r = await window.tracker.setMainSkill(group)
    setBusy(false)
    if (!r.ok) setError(r.error)
  }

  const best = choices ? Math.max(...choices.groups.map((g) => g.dps), 0) : 0
  return (
    <div className="mt-2 text-sm" data-testid="main-skill">
      <span className="text-stone-500">{t('Calculations use:')} </span>
      <span className="font-medium text-stone-100">{current ?? t('no skill')}</span>{' '}
      <button type="button" className="text-xs text-ember-400 hover:underline" onClick={() => void toggle()}>
        {open ? t('close') : t('change')}
      </button>
      {open && (
        <div className="mt-2 rounded-md border border-stone-800 bg-stone-950/60 p-2">
          <p className="mb-1.5 text-xs text-stone-500">
            {t('Pick the skill you actually kill with: every number and every piece of advice follows it. Buffs and movement skills deal little or no damage.')}
          </p>
          {busy && !choices && <p className="text-xs text-stone-400">{t('PoB is calculating each skill…')}</p>}
          {error && <p className="text-xs text-red-400">{error}</p>}
          {choices && (
            <ul className="space-y-0.5" aria-label={t('Skills')}>
              {[...choices.groups]
                .sort((a, b) => b.dps - a.dps)
                .map((g) => (
                  <li key={g.group}>
                    <button
                      type="button"
                      disabled={busy || g.main}
                      onClick={() => void pick(g.group)}
                      className={`flex w-full items-center gap-2 rounded px-1.5 py-0.5 text-left text-xs ${g.main ? 'bg-stone-800 text-stone-100' : 'text-stone-300 hover:bg-stone-800'}`}
                    >
                      <span className="w-40 truncate">{g.name}</span>
                      <span className="h-1.5 flex-1 rounded bg-stone-800">
                        <span className="block h-1.5 rounded bg-ember-500" style={{ width: `${best > 0 ? Math.max(2, (g.dps / best) * 100) : 0}%` }} />
                      </span>
                      <span className="w-14 text-right tabular-nums text-stone-400">{fmtDps(g.dps)}</span>
                      <span className="w-16 text-right text-stone-500">{g.main ? t('in use') : ''}</span>
                    </button>
                  </li>
                ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}

/** Damage types of the main skill as one bar, and why the advised stats follow from them. */
export function DamageStrip() {
  const t = useT()
  const versionId = useTracker((s) => s.status?.build?.versionId ?? null)
  const language = useTracker((s) => s.status?.language)
  const [p, setP] = useState<DamageProfileDTO | null>(null)

  useEffect(() => {
    setP(null)
    if (versionId === null) return
    void window.tracker.getDamageProfile().then((r) => r.ok && setP(r.value))
  }, [versionId, language])

  if (!p || p.types.length === 0) return null
  const lines = explainDamage(p, t)
  const types = [...p.types].sort((a, b) => b.share - a.share)
  return (
    <div className="mb-3 text-xs" data-testid="damage-strip">
      <div className="mb-1 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <span className="text-stone-500">{p.skill ? t('Damage of {skill}:', { skill: p.skill }) : t('Your damage:')}</span>
        {types.map((d) => (
          <span key={d.type} className="flex items-center gap-1 text-stone-300">
            <span className={`inline-block h-2 w-2 rounded-sm ${TYPE_COLOR[d.type] ?? 'bg-stone-500'}`} />
            {damageTypeName(d.type, t)} {Math.round(d.share * 100)}%
          </span>
        ))}
      </div>
      <div className="flex h-2 overflow-hidden rounded">
        {types.map((d) => (
          <span key={d.type} className={TYPE_COLOR[d.type] ?? 'bg-stone-500'} style={{ width: `${d.share * 100}%` }} />
        ))}
      </div>
      {lines.map((l) => (
        <p key={l} className="mt-1 text-stone-400">
          {l}
        </p>
      ))}
    </div>
  )
}
