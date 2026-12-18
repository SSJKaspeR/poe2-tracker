import type { DamageProfileDTO } from './ipc'
import { en, type Translator } from './i18n'

/** Damage type name in the interface language. */
export function damageTypeName(type: string, t: Translator = en): string {
  return (
    ({
      Physical: t('Physical'),
      Fire: t('Fire'),
      Cold: t('Cold'),
      Lightning: t('Lightning'),
      Chaos: t('Chaos'),
      Elemental: t('Elemental'),
      NonChaos: t('non-chaos')
    } as Record<string, string>)[type] ?? type
  )
}

const pct = (n: number) => `${Math.round(n)}%`

/**
 * Why the stats advised for this build are what they are, in one or two short sentences:
 * damage gained as extra or converted makes base damage of other types worth more than the
 * type the player sees on screen ("my build is chaos, why fire damage?").
 */
export function explainDamage(p: DamageProfileDTO, t: Translator = en): string[] {
  const out: string[] = []
  const top = [...p.types].sort((a, b) => b.share - a.share)[0]
  const gains = p.gains.filter((g) => g.pct >= 10).sort((a, b) => b.pct - a.pct)
  const from = (g: DamageProfileDTO['gains'][number]) =>
    g.from === 'All' ? t('all your damage') : t('your {type} damage', { type: damageTypeName(g.from, t) })
  const by = (g: DamageProfileDTO['gains'][number]) => (g.sources.length ? ` (${g.sources.slice(0, 2).join(', ')})` : '')

  const gain = gains.find((g) => g.kind === 'gain' && top && g.to === top.type)
  if (gain && top) {
    out.push(
      t('{share} of your hits are {type}, gained as extra from {from}{by}: base damage of any type raises it, so the biggest flat damage (often elemental) is worth the most.', {
        share: pct(top.share * 100),
        type: damageTypeName(top.type, t),
        from: from(gain),
        by: by(gain)
      })
    )
  }
  for (const g of gains) {
    if (g === gain) continue
    if (out.length >= 2) break
    out.push(
      g.kind === 'gain'
        ? t('{pct} of {from} is gained again as extra {to}{by}.', { pct: pct(g.pct), from: from(g), to: damageTypeName(g.to, t), by: by(g) })
        : t('{pct} of {from} is converted to {to}{by}: those stats still count, then get your {to} bonuses.', {
            pct: pct(g.pct),
            from: from(g),
            to: damageTypeName(g.to, t),
            by: by(g)
          })
    )
  }
  return out
}
