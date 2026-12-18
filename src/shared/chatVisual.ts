import type { KeyChange } from './statChanges'

/**
 * A picture the app draws under an AI answer from a calculation the AI asked for: a respec on
 * the tree, a support swap as a gem link, an item tested in a slot. Real PoB numbers only.
 */
export type ChatVisual =
  | {
      kind: 'respec'
      removedIds: number[]
      addedIds: number[]
      lost: string[]
      gained: string[]
      changes: KeyChange[]
    }
  | { kind: 'support'; skill: string | null; link: string[]; remove: string; add: string; changes: KeyChange[] }
  | { kind: 'item'; title: string; changes: KeyChange[] }
