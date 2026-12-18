import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ImpactLine, NodeImpactDTO, OptimisationsDTO, TreeLayoutDTO, TreeNodeDTO, TreePlanDTO } from '@shared/ipc'
import { ChangeBars } from './ChangeBars'
import type { Translator } from '@shared/i18n'
import { Button, Card } from './Card'
import { useT, useTracker } from '../store'

/** World radius of each kind of node (PoB tree units). */
const RADIUS: Record<TreeNodeDTO['kind'], number> = { small: 22, notable: 38, keystone: 54, jewel: 34, mastery: 26, start: 60 }

const C = {
  link: '#3b3632',
  linkAlloc: '#d97706',
  node: '#57534e',
  nodeFill: '#1c1917',
  alloc: '#f59e0b',
  suggest: '#34d399',
  remove: '#f87171',
  ai: '#38bdf8',
  path: '#fde68a',
  search: '#e879f9',
  plan: '#22c55e',
  selected: '#ffffff'
}

interface View {
  /** World point at the centre of the canvas. */
  cx: number
  cy: number
  /** Pixels per world unit. */
  scale: number
}

function kindLabel(t: Translator, kind: string): string {
  return (
    ({ keystone: t('Keystone'), notable: t('Notable'), jewel: t('Jewel socket'), small: t('Small passive'), mastery: t('Mastery'), start: t('Class start') } as Record<string, string>)[kind] ?? kind
  )
}

function Effects({ lines }: { lines: ImpactLine[] }) {
  if (lines.length === 0) return null
  return (
    <span>
      {lines.slice(0, 4).map((l, i) => (
        <span key={l.text} className={l.good ? 'text-emerald-400' : 'text-red-400'}>
          {i > 0 ? ', ' : ''}
          {l.text}
        </span>
      ))}
    </span>
  )
}

/** Box around some nodes (with a margin), to fit the view on them. */
function fit(nodes: TreeNodeDTO[], w: number, h: number): View {
  if (nodes.length === 0) return { cx: 0, cy: 0, scale: 0.05 }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const n of nodes) {
    minX = Math.min(minX, n.x)
    minY = Math.min(minY, n.y)
    maxX = Math.max(maxX, n.x)
    maxY = Math.max(maxY, n.y)
  }
  const pad = 900
  const scale = Math.min(w / (maxX - minX + pad * 2), h / (maxY - minY + pad * 2))
  return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, scale: Math.min(0.6, Math.max(0.02, scale)) }
}

/**
 * The passive tree of the build, drawn from Path of Building's data. Click a node: PoB calculates
 * what taking it (with the shortest path) or removing it (with what hangs on it) would change.
 * PoB's best next points, the least useful points and the nodes the AI talks about are highlighted.
 */
export function PassiveTree() {
  const t = useT()
  const versionId = useTracker((s) => s.status?.build?.versionId ?? null)
  const language = useTracker((s) => s.status?.language)
  const focus = useTracker((s) => s.treeFocus)
  const fontScale = useTracker((s) => s.status?.fontScale ?? 100)
  const [layout, setLayout] = useState<TreeLayoutDTO | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [suggest, setSuggest] = useState<OptimisationsDTO['tree'] | null>(null)
  const [suggestBusy, setSuggestBusy] = useState(false)
  const [selected, setSelected] = useState<number | null>(null)
  const [impact, setImpact] = useState<NodeImpactDTO | null>(null)
  const [impactBusy, setImpactBusy] = useState(false)
  const [hover, setHover] = useState<{ node: TreeNodeDTO; x: number; y: number } | null>(null)
  const [query, setQuery] = useState('')
  // Respec plan: allocated nodes to remove, nodes to take; PoB calculates them together.
  const [plan, setPlan] = useState<{ remove: number[]; add: number[] }>({ remove: [], add: [] })
  const [planResult, setPlanResult] = useState<TreePlanDTO | null>(null)
  const [planBusy, setPlanBusy] = useState(false)
  const planRequest = useTracker((s) => s.treePlanRequest)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const view = useRef<View>({ cx: 0, cy: 0, scale: 0.05 })
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const frame = useRef(0)

  useEffect(() => {
    setLayout(null)
    setSuggest(null)
    setSelected(null)
    setImpact(null)
    setError(null)
    setPlan({ remove: [], add: [] })
    setPlanResult(null)
    if (versionId === null) return
    let cancelled = false
    setLoading(true)
    void window.tracker.getTreeLayout().then((r) => {
      if (cancelled) return
      setLoading(false)
      if (r.ok) setLayout(r.value)
      else setError(r.error)
    })
    return () => {
      cancelled = true
    }
  }, [versionId, language])

  const byId = useMemo(() => new Map((layout?.nodes ?? []).map((n) => [n.id, n])), [layout])

  // Nodes the AI (or a suggestion) points at: ids, or names when the name is unique on the tree.
  const focusIds = useMemo(() => {
    const out = new Set<number>()
    if (!focus || !layout) return out
    for (const id of focus.ids) if (byId.has(id)) out.add(id)
    for (const name of focus.names) {
      const matches = layout.nodes.filter((n) => n.name.toLowerCase() === name.toLowerCase())
      if (matches.length === 1) out.add(matches[0]!.id)
    }
    return out
  }, [focus, layout, byId])

  const searchIds = useMemo(() => {
    const q = query.trim().toLowerCase()
    const out = new Set<number>()
    if (q.length < 3 || !layout) return out
    for (const n of layout.nodes) {
      if (n.kind === 'mastery') continue
      if (n.name.toLowerCase().includes(q) || n.stats.some((s) => s.toLowerCase().includes(q))) out.add(n.id)
    }
    return out
  }, [query, layout])

  const suggestion = useMemo(() => {
    const target = new Set<number>()
    const path = new Set<number>()
    const remove = new Set<number>()
    for (const a of suggest?.adds ?? []) {
      target.add(a.id)
      for (const id of a.pathIds ?? []) path.add(id)
    }
    for (const r of suggest?.removes ?? []) for (const id of r.ids ?? [r.id]) remove.add(id)
    return { target, path, remove }
  }, [suggest])

  const selectedPath = useMemo(() => new Set(impact?.pathIds ?? []), [impact])

  // A plan sent from elsewhere (respec ideas).
  useEffect(() => {
    if (planRequest) setPlan({ remove: planRequest.remove, add: planRequest.add })
  }, [planRequest?.nonce])

  // Recalculate the plan when it changes (debounced: several clicks in a row).
  useEffect(() => {
    if (plan.remove.length + plan.add.length === 0) {
      setPlanResult(null)
      return
    }
    let cancelled = false
    setPlanBusy(true)
    const timer = setTimeout(() => {
      void window.tracker.getTreePlan(plan.remove, plan.add).then((r) => {
        if (cancelled) return
        setPlanBusy(false)
        setPlanResult(r.ok ? r.value : null)
      })
    }, 250)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [plan])

  const planRemoved = useMemo(() => new Set(planResult?.removedIds ?? plan.remove), [planResult, plan])
  const planAdded = useMemo(() => new Set(planResult?.addedIds ?? plan.add), [planResult, plan])

  function togglePlan(id: number, kind: 'remove' | 'add') {
    setPlan((p) => {
      const list = p[kind]
      return { ...p, [kind]: list.includes(id) ? list.filter((x) => x !== id) : [...list, id] }
    })
  }

  const draw = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas || !layout) return
    const dpr = window.devicePixelRatio || 1
    const w = canvas.clientWidth
    const h = canvas.clientHeight
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
    }
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const { cx, cy, scale } = view.current
    const sx = (x: number) => (x - cx) * scale + w / 2
    const sy = (y: number) => (y - cy) * scale + h / 2
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    const removing = impact?.allocated ?? false
    // Node names follow the text size setting.
    const rootPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16

    // Links first, highlighted ones on top.
    const linkTone = (a: TreeNodeDTO, b: TreeNodeDTO): string | null => {
      const inSel = (id: number) => selectedPath.has(id) || id === selected
      if (impact && inSel(a.id) && inSel(b.id)) return removing ? C.remove : C.path
      const gone = (n: TreeNodeDTO) => planRemoved.has(n.id)
      const comes = (n: TreeNodeDTO) => planAdded.has(n.id)
      if ((gone(a) && (b.alloc || gone(b))) || (gone(b) && (a.alloc || gone(a)))) return C.remove
      if ((comes(a) && (b.alloc || comes(b))) || (comes(b) && (a.alloc || comes(a)))) return C.plan
      if (a.alloc && b.alloc) return C.linkAlloc
      if ((suggestion.path.has(a.id) || a.alloc) && (suggestion.path.has(b.id) || b.alloc) && (suggestion.path.has(a.id) || suggestion.path.has(b.id)))
        return C.suggest
      return null
    }
    ctx.lineWidth = Math.max(1, 6 * scale)
    ctx.strokeStyle = C.link
    ctx.beginPath()
    const strong: [TreeNodeDTO, TreeNodeDTO, string][] = []
    for (const a of layout.nodes) {
      for (const id of a.links) {
        const b = byId.get(id)
        if (!b) continue
        const tone = linkTone(a, b)
        if (tone) strong.push([a, b, tone])
        else {
          ctx.moveTo(sx(a.x), sy(a.y))
          ctx.lineTo(sx(b.x), sy(b.y))
        }
      }
    }
    ctx.stroke()
    ctx.lineWidth = Math.max(2, 12 * scale)
    for (const [a, b, tone] of strong) {
      ctx.strokeStyle = tone
      ctx.beginPath()
      ctx.moveTo(sx(a.x), sy(a.y))
      ctx.lineTo(sx(b.x), sy(b.y))
      ctx.stroke()
    }

    // Nodes.
    for (const n of layout.nodes) {
      const x = sx(n.x)
      const y = sy(n.y)
      if (x < -40 || y < -40 || x > w + 40 || y > h + 40) continue
      const r = Math.max(n.kind === 'small' ? 1.5 : 2.5, RADIUS[n.kind] * scale)
      ctx.beginPath()
      if (n.kind === 'jewel') {
        ctx.moveTo(x, y - r)
        ctx.lineTo(x + r, y)
        ctx.lineTo(x, y + r)
        ctx.lineTo(x - r, y)
        ctx.closePath()
      } else ctx.arc(x, y, r, 0, Math.PI * 2)
      const planned = planRemoved.has(n.id) ? 'remove' : planAdded.has(n.id) ? 'add' : null
      ctx.fillStyle = planned === 'remove' ? '#7f1d1d' : planned === 'add' ? C.plan : n.alloc ? C.alloc : n.kind === 'mastery' ? '#292524' : C.nodeFill
      ctx.fill()
      ctx.lineWidth = Math.max(1, r * 0.25)
      ctx.strokeStyle = planned === 'remove' ? C.remove : planned === 'add' ? C.plan : n.alloc ? C.alloc : C.node
      ctx.stroke()

      const rings: string[] = []
      if (n.id === selected) rings.push(C.selected)
      else if (selectedPath.has(n.id)) rings.push(removing ? C.remove : C.path)
      if (focusIds.has(n.id)) rings.push(C.ai)
      if (suggestion.target.has(n.id)) rings.push(C.suggest)
      else if (suggestion.remove.has(n.id)) rings.push(C.remove)
      if (searchIds.has(n.id)) rings.push(C.search)
      rings.forEach((color, i) => {
        ctx.beginPath()
        ctx.arc(x, y, r + 3 + i * 3.5, 0, Math.PI * 2)
        ctx.lineWidth = 2
        ctx.strokeStyle = color
        ctx.stroke()
      })

      // Names of the big nodes once zoomed in enough.
      if ((n.kind === 'keystone' && scale > 0.08) || (n.kind === 'notable' && scale > 0.22)) {
        ctx.font = `${Math.round(11 * rootPx / 16)}px ui-sans-serif, system-ui, sans-serif`
        ctx.fillStyle = n.alloc ? '#fde68a' : '#a8a29e'
        ctx.textAlign = 'center'
        ctx.fillText(n.name, x, y + r + 13 * (rootPx / 16))
      }
    }
  }, [layout, byId, selected, selectedPath, impact, focusIds, suggestion, searchIds, fontScale, planRemoved, planAdded])

  const redraw = useCallback(() => {
    cancelAnimationFrame(frame.current)
    frame.current = requestAnimationFrame(draw)
  }, [draw])

  useEffect(() => {
    redraw()
  }, [redraw])

  // First view: the allocated part of the tree.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!layout || !canvas) return
    const alloc = layout.nodes.filter((n) => n.alloc && !n.asc)
    view.current = fit(alloc.length > 1 ? alloc : layout.nodes, canvas.clientWidth, canvas.clientHeight)
    redraw()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout])

  useEffect(() => {
    const onResize = () => redraw()
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [redraw])

  // Show what the AI talked about: centre on those nodes.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!focus || !layout || !canvas || focusIds.size === 0) return
    const nodes = [...focusIds].map((id) => byId.get(id)!).concat(layout.nodes.filter((n) => n.alloc && !n.asc))
    view.current = fit(nodes, canvas.clientWidth, canvas.clientHeight)
    if (focusIds.size === 1) void select([...focusIds][0]!)
    redraw()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.nonce, layout])

  async function select(id: number | null) {
    setSelected(id)
    setImpact(null)
    if (id === null) return
    const node = byId.get(id)
    if (!node || node.kind === 'mastery' || node.kind === 'start') return
    setImpactBusy(true)
    const r = await window.tracker.getNodeImpact(id)
    setImpactBusy(false)
    if (r.ok) setImpact(r.value)
  }

  async function showSuggestions() {
    if (suggest) {
      setSuggest(null)
      return
    }
    setSuggestBusy(true)
    const r = await window.tracker.getOptimisations()
    setSuggestBusy(false)
    if (r.ok) setSuggest(r.value.tree)
    else setError(r.error)
  }

  function nodeAt(px: number, py: number): TreeNodeDTO | null {
    const canvas = canvasRef.current
    if (!canvas || !layout) return null
    const { cx, cy, scale } = view.current
    const wx = (px - canvas.clientWidth / 2) / scale + cx
    const wy = (py - canvas.clientHeight / 2) / scale + cy
    let best: TreeNodeDTO | null = null
    let bestD = Infinity
    for (const n of layout.nodes) {
      const d = Math.hypot(n.x - wx, n.y - wy)
      const reach = Math.max(RADIUS[n.kind], 8 / scale)
      if (d < reach && d < bestD) {
        best = n
        bestD = d
      }
    }
    return best
  }

  function zoomBy(factor: number, px?: number, py?: number) {
    const canvas = canvasRef.current
    if (!canvas) return
    const v = view.current
    const x = px ?? canvas.clientWidth / 2
    const y = py ?? canvas.clientHeight / 2
    const wx = (x - canvas.clientWidth / 2) / v.scale + v.cx
    const wy = (y - canvas.clientHeight / 2) / v.scale + v.cy
    const scale = Math.min(1.5, Math.max(0.015, v.scale * factor))
    view.current = { scale, cx: wx - (x - canvas.clientWidth / 2) / scale, cy: wy - (y - canvas.clientHeight / 2) / scale }
    redraw()
  }

  // Wheel zoom needs a non-passive listener so the page does not scroll.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const rect = canvas.getBoundingClientRect()
      zoomBy(e.deltaY < 0 ? 1.2 : 1 / 1.2, e.clientX - rect.left, e.clientY - rect.top)
    }
    canvas.addEventListener('wheel', onWheel, { passive: false })
    return () => canvas.removeEventListener('wheel', onWheel)
  })

  const selNode = selected !== null ? byId.get(selected) : undefined
  const alloc = layout ? layout.nodes.filter((n) => n.alloc && n.kind !== 'start' && !n.asc).length : 0

  return (
    <div id="passive-tree">
      <Card
        title={t('Passive tree')}
        actions={
          layout && (
            <div className="flex items-center gap-2">
              <input
                aria-label={t('Search the tree')}
                placeholder={t('Search (e.g. Life, Crit)…')}
                className="w-44 rounded-md border border-stone-800 bg-stone-950 px-2 py-1 text-xs outline-none focus:border-ember-500"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <Button variant="ghost" onClick={() => void showSuggestions()} disabled={suggestBusy}>
                {suggestBusy ? t('Calculating…') : suggest ? t('Hide PoB suggestions') : t('Show PoB suggestions')}
              </Button>
            </div>
          )
        }
      >
        {versionId === null && <p className="text-sm text-stone-500">{t('Import your build to see its passive tree.')}</p>}
        {loading && <p className="text-sm text-stone-400">{t('Loading the passive tree…')}</p>}
        {error && <p className="text-sm text-red-400">{error}</p>}
        {layout && (
          <>
            <div ref={wrapRef} className="relative">
              <canvas
                ref={canvasRef}
                data-testid="passive-tree-canvas"
                className="h-[520px] w-full cursor-grab rounded-md border border-stone-800 bg-stone-950 active:cursor-grabbing"
                onMouseDown={(e) => {
                  drag.current = { x: e.clientX, y: e.clientY, moved: false }
                }}
                onMouseMove={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect()
                  const d = drag.current
                  if (d) {
                    const dx = e.clientX - d.x
                    const dy = e.clientY - d.y
                    if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true
                    if (d.moved) {
                      view.current = { ...view.current, cx: view.current.cx - dx / view.current.scale, cy: view.current.cy - dy / view.current.scale }
                      d.x = e.clientX
                      d.y = e.clientY
                      setHover(null)
                      redraw()
                      return
                    }
                  }
                  const n = nodeAt(e.clientX - rect.left, e.clientY - rect.top)
                  setHover(n && n.kind !== 'mastery' ? { node: n, x: e.clientX - rect.left, y: e.clientY - rect.top } : null)
                }}
                onMouseUp={(e) => {
                  const d = drag.current
                  drag.current = null
                  if (d?.moved) return
                  const rect = e.currentTarget.getBoundingClientRect()
                  const n = nodeAt(e.clientX - rect.left, e.clientY - rect.top)
                  void select(n && n.kind !== 'mastery' ? n.id : null)
                }}
                onMouseLeave={() => {
                  drag.current = null
                  setHover(null)
                }}
              />
              {hover && (
                <div
                  className="pointer-events-none absolute z-10 max-w-xs rounded-md border border-stone-700 bg-stone-900/95 px-2 py-1 text-xs shadow-lg"
                  style={{ left: Math.min(hover.x + 14, (canvasRef.current?.clientWidth ?? 600) - 260), top: hover.y + 14 }}
                >
                  <div className="font-medium text-stone-100">{hover.node.name}</div>
                  <div className="text-stone-500">{kindLabel(t, hover.node.kind)}</div>
                  {hover.node.stats.slice(0, 4).map((s) => (
                    <div key={s} className="text-sky-200">
                      {s}
                    </div>
                  ))}
                </div>
              )}
              <div className="absolute right-2 top-2 flex flex-col gap-1">
                <button type="button" aria-label={t('Zoom in')} className="h-7 w-7 rounded bg-stone-800 text-stone-200 hover:bg-stone-700" onClick={() => zoomBy(1.4)}>
                  +
                </button>
                <button type="button" aria-label={t('Zoom out')} className="h-7 w-7 rounded bg-stone-800 text-stone-200 hover:bg-stone-700" onClick={() => zoomBy(1 / 1.4)}>
                  −
                </button>
                <button
                  type="button"
                  aria-label={t('Back to my tree')}
                  title={t('Back to my tree')}
                  className="h-7 w-7 rounded bg-stone-800 text-xs text-stone-200 hover:bg-stone-700"
                  onClick={() => {
                    const c = canvasRef.current
                    if (!c) return
                    const a = layout.nodes.filter((n) => n.alloc && !n.asc)
                    view.current = fit(a.length > 1 ? a : layout.nodes, c.clientWidth, c.clientHeight)
                    redraw()
                  }}
                >
                  ⌂
                </button>
              </div>
            </div>

            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-stone-500">
              <span>{t('{n} points allocated', { n: alloc })}</span>
              <Legend color={C.alloc} label={t('allocated')} />
              {suggest && <Legend color={C.suggest} label={t('best next points (PoB)')} />}
              {suggest && <Legend color={C.remove} label={t('points that bring the least')} />}
              {focusIds.size > 0 && <Legend color={C.ai} label={focus?.source === 'ai' ? t('mentioned by the AI') : t('shown from a suggestion')} />}
              {searchIds.size > 0 && <Legend color={C.search} label={t('{n} found', { n: searchIds.size })} />}
              <span>{t('Click a node: PoB calculates taking it (shortest path) or removing it.')}</span>
            </div>

            {plan.remove.length + plan.add.length > 0 && (
              <RespecPlan
                t={t}
                plan={plan}
                result={planResult}
                busy={planBusy}
                byId={byId}
                onDrop={togglePlan}
                onClear={() => setPlan({ remove: [], add: [] })}
              />
            )}

            <div className="mt-3 min-h-[4.5rem] rounded-md border border-stone-800 bg-stone-950/60 p-3 text-sm" data-testid="node-impact" aria-live="polite">
              {!selNode && <p className="text-stone-500">{t('No node selected.')}</p>}
              {selNode && (
                <>
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-medium text-stone-100">{selNode.name}</span>
                    <span className="text-xs text-stone-500">
                      {kindLabel(t, selNode.kind)} · #{selNode.id}
                    </span>
                  </div>
                  {selNode.stats.length > 0 && <div className="mt-1 text-xs text-sky-200">{selNode.stats.join(' · ')}</div>}
                  {impactBusy && <p className="mt-2 text-stone-400">{t('PoB is calculating…')}</p>}
                  {impact && impact.id === selNode.id && <ImpactText t={t} impact={impact} byId={byId} />}
                  {selNode.kind !== 'mastery' && selNode.kind !== 'start' && !selNode.asc && (
                    <button
                      type="button"
                      className="mt-2 rounded border border-stone-700 px-2 py-0.5 text-xs text-stone-300 hover:bg-stone-800"
                      onClick={() => togglePlan(selNode.id, selNode.alloc ? 'remove' : 'add')}
                    >
                      {(selNode.alloc ? plan.remove : plan.add).includes(selNode.id)
                        ? t('Take it out of the respec plan')
                        : selNode.alloc
                          ? t('Respec plan: remove it')
                          : t('Respec plan: take it')}
                    </button>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </Card>
    </div>
  )
}

function Legend({ color, label }: { color: string; label: string }) {
  return (
    <span className="flex items-center gap-1">
      <span className="inline-block h-2.5 w-2.5 rounded-full border-2" style={{ borderColor: color }} />
      {label}
    </span>
  )
}

function ImpactText({ t, impact, byId }: { t: Translator; impact: NodeImpactDTO; byId: Map<number, TreeNodeDTO> }) {
  if (impact.error === 'unreachable') return <p className="mt-2 text-stone-400">{t('Not reachable from your tree.')}</p>
  if (impact.error) return null
  const via = impact.pathIds
    .filter((id) => id !== impact.id)
    .map((id) => byId.get(id))
    .filter((n): n is TreeNodeDTO => !!n && n.kind !== 'small')
    .map((n) => n.name)
  const n = Math.abs(impact.cost)
  return (
    <div className="mt-2 space-y-1">
      <div className="text-stone-300">
        {impact.allocated
          ? n > 1
            ? t('Removing it frees {n} points (the nodes that hang on it go too).', { n })
            : t('Removing it frees {n} point.', { n })
          : n > 1
            ? t('Taking it costs {n} points (shortest path from your tree).', { n })
            : t('Taking it costs {n} point.', { n })}
        {via.length > 0 && <span className="text-stone-500"> {t('Via {nodes}.', { nodes: [...new Set(via)].join(', ') })}</span>}
      </div>
      <div>
        {impact.impact.length > 0 ? (
          <>
            <span className="text-stone-500">{t('PoB:')} </span>
            <Effects lines={impact.impact} />
          </>
        ) : (
          <span className="text-stone-500">{t('No change to your key numbers.')}</span>
        )}
      </div>
    </div>
  )
}

/** The respec plan: points out and in, every line lost and gained, and the key numbers before → after. */
function RespecPlan({
  t,
  plan,
  result,
  busy,
  byId,
  onDrop,
  onClear
}: {
  t: Translator
  plan: { remove: number[]; add: number[] }
  result: TreePlanDTO | null
  busy: boolean
  byId: Map<number, TreeNodeDTO>
  onDrop: (id: number, kind: 'remove' | 'add') => void
  onClear: () => void
}) {
  const out = result?.removedIds.length ?? 0
  const inn = result?.addedIds.length ?? 0
  const chip = (id: number, kind: 'remove' | 'add') => {
    const n = byId.get(id)
    return (
      <button
        key={`${kind}-${id}`}
        type="button"
        title={t('Take it out of the respec plan')}
        onClick={() => onDrop(id, kind)}
        className={`rounded px-1.5 py-0.5 ${kind === 'remove' ? 'bg-red-950/70 text-red-300' : 'bg-emerald-950/70 text-emerald-300'}`}
      >
        {n?.name ?? `#${id}`} ×
      </button>
    )
  }
  return (
    <div className="mt-3 rounded-md border border-stone-700 bg-stone-950/60 p-3 text-sm" data-testid="respec-plan">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-medium text-stone-100">{t('Respec plan')}</div>
        <div className="flex items-center gap-3 text-xs">
          {result && (
            <span className="tabular-nums">
              <span className="text-red-300">−{out}</span> / <span className="text-emerald-300">+{inn}</span> {t('points')} ·{' '}
              <span className={inn - out > 0 ? 'text-amber-300' : 'text-stone-400'}>
                {inn - out > 0 ? t('needs {n} more points', { n: inn - out }) : inn - out < 0 ? t('{n} points left', { n: out - inn }) : t('same points')}
              </span>
            </span>
          )}
          <button type="button" className="text-stone-500 hover:text-stone-300" onClick={onClear}>
            {t('Clear')}
          </button>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-1 text-xs">
        {plan.remove.map((id) => chip(id, 'remove'))}
        {plan.add.map((id) => chip(id, 'add'))}
      </div>
      {busy && !result && <p className="mt-2 text-xs text-stone-400">{t('PoB is calculating…')}</p>}
      {result && (
        <>
          <div className="mt-3">
            <ChangeBars changes={result.changes} />
          </div>
          <div className="mt-3 grid gap-3 text-xs md:grid-cols-2">
            <div>
              <div className="mb-1 font-medium uppercase tracking-wide text-red-300">{t('You lose')}</div>
              {result.lost.length === 0 ? (
                <p className="text-stone-500">—</p>
              ) : (
                <ul className="space-y-0.5">
                  {result.lost.map((l) => (
                    <li key={l.text} className="text-red-200/90">
                      − {l.text}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <div className="mb-1 font-medium uppercase tracking-wide text-emerald-300">{t('You gain')}</div>
              {result.gained.length === 0 ? (
                <p className="text-stone-500">—</p>
              ) : (
                <ul className="space-y-0.5">
                  {result.gained.map((l) => (
                    <li key={l.text} className="text-emerald-200/90">
                      + {l.text}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  )
}
