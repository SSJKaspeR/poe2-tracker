import { useEffect, useRef, useState } from 'react'
import type { AiToolCallDTO, TreeLayoutDTO, TreeNodeDTO } from '@shared/ipc'
import type { ChatVisual } from '@shared/chatVisual'
import { ChangeBars } from './ChangeBars'
import { useT, useTracker } from '../store'

// One layout request per build version, shared by every mini tree of the chat.
let layoutCache: { versionId: number; promise: Promise<TreeLayoutDTO | null> } | null = null
function treeLayout(versionId: number): Promise<TreeLayoutDTO | null> {
  if (layoutCache?.versionId !== versionId) {
    layoutCache = { versionId, promise: window.tracker.getTreeLayout().then((r) => (r.ok ? r.value : null)) }
  }
  return layoutCache.promise
}

const COLOR = { link: '#3b3632', alloc: '#f59e0b', remove: '#ef4444', add: '#22c55e', mention: '#38bdf8', node: '#44403c' }

/**
 * A small, still picture of the passive tree around the nodes an answer is about: the path to
 * take in green, what to remove in red, nodes only mentioned in blue. Click it to open the
 * respec plan (or the node) on the big tree.
 */
export function MiniTree({ removed, added, mentioned, onOpen }: { removed: number[]; added: number[]; mentioned: number[]; onOpen: () => void }) {
  const t = useT()
  const versionId = useTracker((s) => s.status?.build?.versionId ?? null)
  const [layout, setLayout] = useState<TreeLayoutDTO | null>(null)
  const canvas = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    if (versionId === null) return
    let cancelled = false
    void treeLayout(versionId).then((l) => !cancelled && setLayout(l))
    return () => {
      cancelled = true
    }
  }, [versionId])

  useEffect(() => {
    const c = canvas.current
    if (!c || !layout) return
    const byId = new Map(layout.nodes.map((n) => [n.id, n]))
    const rem = new Set(removed)
    const add = new Set(added)
    const men = new Set(mentioned)
    const focus = [...rem, ...add, ...men].map((id) => byId.get(id)).filter((n): n is TreeNodeDTO => !!n)
    if (focus.length === 0) return
    const dpr = window.devicePixelRatio || 1
    const w = c.clientWidth
    const h = c.clientHeight
    c.width = Math.round(w * dpr)
    c.height = Math.round(h * dpr)
    const ctx = c.getContext('2d')
    if (!ctx) return
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const n of focus) {
      minX = Math.min(minX, n.x)
      minY = Math.min(minY, n.y)
      maxX = Math.max(maxX, n.x)
      maxY = Math.max(maxY, n.y)
    }
    const pad = 700
    const scale = Math.min(0.25, w / (maxX - minX + pad * 2), h / (maxY - minY + pad * 2))
    const cx = (minX + maxX) / 2
    const cy = (minY + maxY) / 2
    const sx = (x: number) => (x - cx) * scale + w / 2
    const sy = (y: number) => (y - cy) * scale + h / 2
    const visible = (n: TreeNodeDTO) => Math.abs(sx(n.x) - w / 2) < w / 2 + 30 && Math.abs(sy(n.y) - h / 2) < h / 2 + 30
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    const tone = (n: TreeNodeDTO) => (rem.has(n.id) ? COLOR.remove : add.has(n.id) ? COLOR.add : n.alloc ? COLOR.alloc : null)
    for (const a of layout.nodes) {
      if (!visible(a)) continue
      for (const id of a.links) {
        const b = byId.get(id)
        if (!b) continue
        const ta = tone(a)
        const tb = tone(b)
        const strong = ta && tb ? (ta === COLOR.alloc ? tb : ta) : null
        ctx.strokeStyle = strong ?? COLOR.link
        ctx.lineWidth = strong ? 2.5 : 1
        ctx.beginPath()
        ctx.moveTo(sx(a.x), sy(a.y))
        ctx.lineTo(sx(b.x), sy(b.y))
        ctx.stroke()
      }
    }
    for (const n of layout.nodes) {
      if (!visible(n) || n.kind === 'mastery') continue
      const r = n.kind === 'keystone' ? 6 : n.kind === 'notable' ? 4.5 : 2.5
      const color = tone(n)
      ctx.beginPath()
      ctx.arc(sx(n.x), sy(n.y), r, 0, Math.PI * 2)
      ctx.fillStyle = color ?? '#1c1917'
      ctx.fill()
      ctx.strokeStyle = color ?? COLOR.node
      ctx.lineWidth = 1
      ctx.stroke()
      if (men.has(n.id)) {
        ctx.beginPath()
        ctx.arc(sx(n.x), sy(n.y), r + 4, 0, Math.PI * 2)
        ctx.strokeStyle = COLOR.mention
        ctx.lineWidth = 2
        ctx.stroke()
      }
      if ((rem.has(n.id) || add.has(n.id) || men.has(n.id)) && n.kind !== 'small') {
        ctx.font = '10px ui-sans-serif, system-ui, sans-serif'
        ctx.fillStyle = '#e7e5e4'
        ctx.textAlign = 'center'
        ctx.fillText(n.name, sx(n.x), sy(n.y) + r + 12)
      }
    }
  }, [layout, removed, added, mentioned])

  if (!layout) return null
  return (
    <button type="button" onClick={onOpen} className="block w-full" title={t('Open on the passive tree')}>
      <canvas ref={canvas} data-testid="chat-mini-tree" className="h-48 w-full rounded-md border border-stone-800 bg-stone-950" />
    </button>
  )
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-md border border-stone-800 bg-stone-950/60 p-2" data-testid="chat-visual">
      <div className="mb-1.5 text-xs font-medium text-stone-300">{title}</div>
      {children}
    </div>
  )
}

function Visual({ v }: { v: ChatVisual }) {
  const t = useT()
  if (v.kind === 'respec') {
    const title =
      v.removedIds.length && v.addedIds.length
        ? t('Respec tested: −{out} / +{in} points', { out: v.removedIds.length, in: v.addedIds.length })
        : v.addedIds.length
          ? t('Passives tested: +{in} points', { in: v.addedIds.length })
          : t('Passives tested: −{out} points', { out: v.removedIds.length })
    return (
      <Card title={title}>
        <MiniTree
          removed={v.removedIds}
          added={v.addedIds}
          mentioned={[]}
          onOpen={() => useTracker.getState().planOnTree({ remove: v.removedIds, add: v.addedIds })}
        />
        <div className="mt-2">
          <ChangeBars changes={v.changes} />
        </div>
      </Card>
    )
  }
  if (v.kind === 'support') {
    return (
      <Card title={t('Support tested: {old} → {gem}', { old: v.remove, gem: v.add })}>
        <div className="mb-2 flex flex-wrap gap-1 text-xs">
          {v.skill && <span className="rounded border border-ember-500 bg-ember-500/15 px-1.5 py-0.5 text-ember-400">{v.skill}</span>}
          {v.link.map((g) => (
            <span
              key={g}
              className={`rounded border px-1.5 py-0.5 ${g === v.remove ? 'border-red-800 bg-red-950/50 text-red-300 line-through' : 'border-stone-700 text-stone-300'}`}
            >
              {g}
            </span>
          ))}
          <span className="rounded border border-emerald-700 bg-emerald-950/60 px-1.5 py-0.5 text-emerald-300">{v.add}</span>
        </div>
        <ChangeBars changes={v.changes} />
      </Card>
    )
  }
  return (
    <Card title={v.title}>
      <ChangeBars changes={v.changes} />
    </Card>
  )
}

/**
 * Pictures under an AI answer: the last calculations it made (a respec on a mini tree, a
 * support swap as a gem link, an item with its numbers), or a mini tree of the nodes it names.
 */
export function ChatVisuals({ calls, mentioned }: { calls: AiToolCallDTO[]; mentioned: number[] }) {
  const visuals = calls.filter((c) => c.ok && c.visual).map((c) => c.visual!)
  // The last few, the latest of each kind first: the answer usually concludes on them.
  const shown: ChatVisual[] = []
  for (const v of [...visuals].reverse()) {
    if (shown.length >= 3) break
    if (v.kind === 'respec' && shown.some((s) => s.kind === 'respec')) continue
    shown.push(v)
  }
  const hasTree = shown.some((v) => v.kind === 'respec')
  if (shown.length === 0 && mentioned.length === 0) return null
  return (
    <div className="space-y-2" data-testid="chat-visuals">
      {shown.map((v, i) => (
        <Visual key={i} v={v} />
      ))}
      {!hasTree && mentioned.length > 0 && (
        <MiniTree
          removed={[]}
          added={[]}
          mentioned={mentioned}
          onOpen={() => useTracker.getState().showOnTree({ ids: mentioned, names: [], source: 'ai' })}
        />
      )}
    </div>
  )
}
