/** Text size of the interface, in percent of the normal size. */
export const FONT_SCALES = [90, 100, 115, 130, 150] as const
export type FontScale = (typeof FONT_SCALES)[number]
export const DEFAULT_FONT_SCALE: FontScale = 100

/** A stored or received value → one of the sizes offered (normal when unknown). */
export function normalizeFontScale(v: unknown): FontScale {
  const n = typeof v === 'string' ? Number(v) : v
  return (FONT_SCALES as readonly unknown[]).includes(n) ? (n as FontScale) : DEFAULT_FONT_SCALE
}
