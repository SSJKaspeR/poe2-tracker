/**
 * Passive nodes an AI chat answer is about: the nodes it tested (test_passive_change) and the
 * "(#12345)" ids it wrote, so the app can show them on the passive tree.
 */
export interface AnswerNodes {
  ids: number[]
  /** Nodes the AI named without an id (resolved on the tree when the name is unique). */
  names: string[]
}

interface CallLike {
  name: string
  args: Record<string, unknown>
  ok?: boolean
}

export function nodesInAnswer(text: string, calls: CallLike[] = []): AnswerNodes {
  const ids = new Set<number>()
  const names = new Set<string>()
  const add = (v: string) => {
    const m = /^\s*#?(\d{2,6})\s*$/.exec(v)
    if (m) ids.add(Number(m[1]))
    else if (v.trim()) names.add(v.trim())
  }
  for (const c of calls) {
    if (c.name !== 'test_passive_change' || c.ok === false) continue
    for (const key of ['add', 'remove']) {
      const v = c.args[key]
      if (Array.isArray(v)) for (const x of v) if (typeof x === 'string' || typeof x === 'number') add(String(x))
    }
  }
  for (const m of text.matchAll(/#(\d{2,6})\b/g)) ids.add(Number(m[1]))
  return { ids: [...ids], names: [...names] }
}
