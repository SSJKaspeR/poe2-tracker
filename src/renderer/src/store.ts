import { create } from 'zustand'
import type { AppStatus, PresetDTO, RunDTO } from '@shared/ipc'

/** Nodes to show on the passive tree (asked by the AI chat or a suggestion). */
export interface TreeFocus {
  /** Node ids, and node names when the AI used a name (resolved on the tree). */
  ids: number[]
  names: string[]
  source: 'ai' | 'suggestion'
  /** Changes on every request, so the same nodes can be shown again. */
  nonce: number
}

/** A respec to show in the tree's planner (e.g. from a "respec idea"). */
export interface TreePlanRequest {
  remove: number[]
  add: number[]
  nonce: number
}

interface TrackerStore {
  treeFocus: TreeFocus | null
  showOnTree: (f: Omit<TreeFocus, 'nonce'>) => void
  treePlanRequest: TreePlanRequest | null
  planOnTree: (p: { remove: number[]; add: number[] }) => void
  status: AppStatus | null
  runs: RunDTO[]
  presets: PresetDTO[]
  refresh: () => Promise<void>
  setStatus: (s: AppStatus) => void
  setPresets: (p: PresetDTO[]) => void
}

export const useTracker = create<TrackerStore>((set) => ({
  treePlanRequest: null,
  planOnTree: (p) => {
    set({ treePlanRequest: { ...p, nonce: Date.now() + Math.random() } })
    document.getElementById('passive-tree')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  },
  treeFocus: null,
  showOnTree: (f) => {
    set({ treeFocus: { ...f, nonce: Date.now() + Math.random() } })
    document.getElementById('passive-tree')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  },
  status: null,
  runs: [],
  presets: [],
  refresh: async () => {
    const [status, runs, presets] = await Promise.all([
      window.tracker.getStatus(),
      window.tracker.getRecentRuns(30),
      window.tracker.getPresets()
    ])
    set({ status, runs, presets })
  },
  setStatus: (status) => {
    set({ status })
    void window.tracker.getRecentRuns(30).then((runs) => set({ runs }))
  },
  setPresets: (presets) => set({ presets })
}))

/** Run the economy panel works on: the current run, or the last completed one. */
export function useFocusRun(): { run: RunDTO | null; isCurrent: boolean } {
  const status = useTracker((s) => s.status)
  const runs = useTracker((s) => s.runs)
  if (status?.currentRun) return { run: status.currentRun, isCurrent: true }
  return { run: runs.find((r) => r.endedAt) ?? null, isCurrent: false }
}

export function useMoney(): (divine: number, opts?: { sign?: boolean }) => string {
  const rate = useTracker((s) => s.status?.prices.exaltedPerDivine ?? null)
  return (divine, opts) => formatCurrencyImpl(divine, rate, opts)
}

import { formatCurrency as formatCurrencyImpl } from './format'

import { translator, type Translator } from '@shared/i18n'

/** Translator for the interface language (English until the status arrives). */
export function useT(): Translator {
  const lang = useTracker((s) => s.status?.language ?? 'en')
  return translator(lang)
}
