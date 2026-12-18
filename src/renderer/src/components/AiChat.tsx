import { useEffect, useRef, useState } from 'react'
import type { AiChatMessageDTO, AiToolCallDTO } from '@shared/ipc'
import type { Translator } from '@shared/i18n'
import { nodesInAnswer } from '@shared/treeFocus'
import { ChatVisuals } from './ChatVisuals'
import { useT, useTracker } from '../store'
import { Button, Card } from './Card'

const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : [])

/** What a calculation asked by the AI was, in words. */
export function callLabel(t: Translator, c: AiToolCallDTO): string {
  const a = c.args
  switch (c.name) {
    case 'passive_options':
      return t('Looked at the passive tree')
    case 'test_passive_change':
      return t('Tested passives: {change}', { change: [...list(a.add).map((x) => `+${x}`), ...list(a.remove).map((x) => `−${x}`)].join(', ') })
    case 'support_options':
      return t('Looked at the support gems')
    case 'test_support_swap':
      return t('Tested support: {remove} → {add}', { remove: String(a.remove ?? ''), add: String(a.add ?? '') })
    case 'item_lines':
      return t('Read your item: {slot}', { slot: String(a.slot ?? '') })
    case 'slot_stat_options':
      return t('Looked at the stats for {slot}', { slot: String(a.slot ?? '') })
    case 'test_item_stats':
      return t('Tested an item for {slot}', { slot: String(a.slot ?? '') })
    case 'compare_item':
      return t('Compared the pasted item')
    case 'gem_info':
      return t('Looked up the gem: {name}', { name: String(a.name ?? '') })
    case 'search_passives':
      return t('Searched the passive tree: {query}', { query: String(a.query ?? '') })
    case 'search_uniques':
      return t('Searched the uniques: {query}', { query: String(a.query ?? '') })
    case 'test_unique':
      return t('Tested the unique: {name}', { name: String(a.name ?? '') })
    default:
      return c.name
  }
}

/** Chat about the build: the AI asks Path of Building to calculate, then answers. */
export function AiChat() {
  const t = useT()
  const ai = useTracker((s) => s.status?.ai)
  const versionId = useTracker((s) => s.status?.build?.versionId ?? null)
  const language = useTracker((s) => s.status?.language)
  const [messages, setMessages] = useState<AiChatMessageDTO[]>([])
  const [pending, setPending] = useState<string | null>(null)
  const [progress, setProgress] = useState<AiToolCallDTO[]>([])
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const end = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void window.tracker.aiChat().then((c) => setMessages(c.messages))
    setError(null)
  }, [versionId, language, ai?.provider, ai?.model])

  useEffect(() => window.tracker.onAiProgress((call) => setProgress((p) => [...p, call])), [])
  useEffect(() => {
    // Braces matter: scrollIntoView returns a promise in recent Chromium, not a cleanup function.
    void end.current?.scrollIntoView({ block: 'nearest' })
  }, [messages, progress, pending])

  if (!ai?.provider) {
    return (
      <Card title={t('Ask about your build')}>
        <p className="text-sm text-stone-500">
          {t('Turn on AI explanations in Settings to chat about your build: the AI tests your questions with Path of Building before answering.')}
        </p>
      </Card>
    )
  }

  const send = async (text: string) => {
    const q = text.trim()
    if (!q || pending) return
    setPending(q)
    setProgress([])
    setError(null)
    setDraft('')
    const res = await window.tracker.aiChatSend(q)
    setPending(null)
    if (res.ok) setMessages(res.value.messages)
    else {
      setError(res.error)
      setDraft(q)
    }
  }

  const suggestions = [
    t('How can I be tankier without losing much damage?'),
    t('Should I change a support gem?'),
    t('Which passive points should I take next?'),
    t('What should I look for on my boots?')
  ]

  return (
    <Card
      title={t('Ask about your build')}
      actions={
        messages.length > 0 && !pending ? (
          <button
            type="button"
            className="text-xs text-stone-500 hover:text-stone-300"
            onClick={() => void window.tracker.aiChatReset().then((c) => setMessages(c.messages))}
          >
            {t('New conversation')}
          </button>
        ) : undefined
      }
    >
      <div className="space-y-3" data-testid="ai-chat">
        {messages.length === 0 && !pending && (
          <div className="space-y-2">
            <p className="text-sm text-stone-400">
              {t('Ask anything about your build. The AI tests changes with Path of Building and answers with the real numbers.')}
            </p>
            <div className="flex flex-wrap gap-2">
              {suggestions.map((s) => (
                <button
                  key={s}
                  type="button"
                  className="rounded-full border border-stone-700 px-3 py-1 text-xs text-stone-300 hover:border-ember-400 hover:text-stone-100"
                  onClick={() => void send(s)}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((m, i) => (
          <Message key={i} m={m} t={t} />
        ))}
        {pending && (
          <>
            <Message m={{ role: 'user', text: pending }} t={t} />
            <div className="text-xs text-stone-500" role="status">
              {progress.length
                ? t('Calculating: {step}…', { step: callLabel(t, progress[progress.length - 1]!) })
                : t('The AI is thinking…')}
              {progress.length > 1 && ` (${progress.length})`}
            </div>
          </>
        )}
        {error && <p className="text-sm text-red-400">{error}</p>}
        <div ref={end} />

        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            void send(draft)
          }}
        >
          <textarea
            aria-label={t('Your question')}
            rows={2}
            className="min-w-0 flex-1 resize-none rounded-md border border-stone-700 bg-stone-950 px-3 py-2 text-sm"
            placeholder={t('Your question (you can paste an item copied in game)')}
            value={draft}
            disabled={Boolean(pending)}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void send(draft)
              }
            }}
          />
          <Button disabled={Boolean(pending) || !draft.trim()} onClick={() => void send(draft)}>
            {t('Send')}
          </Button>
        </form>
        <p className="text-xs text-stone-500">
          {t('Tests are calculations only: nothing changes on your build. Each question costs a few AI requests. The AI can be wrong.')}
        </p>
      </div>
    </Card>
  )
}

function Message({ m, t }: { m: AiChatMessageDTO; t: Translator }) {
  const [open, setOpen] = useState(false)
  if (m.role === 'user') {
    return (
      <div className="ml-10 whitespace-pre-wrap rounded-md bg-stone-800/70 px-3 py-2 text-sm text-stone-100" data-role="user">
        {m.text}
      </div>
    )
  }
  const calls = m.calls ?? []
  const nodes = nodesInAnswer(m.text, calls)
  const hasNodes = nodes.ids.length + nodes.names.length > 0
  return (
    <div className="mr-6 space-y-1" data-role="assistant">
      {calls.length > 0 && (
        <button type="button" className="text-xs text-stone-500 hover:text-stone-300" onClick={() => setOpen(!open)}>
          {calls.length === 1 ? t('{n} calculation by Path of Building', { n: 1 }) : t('{n} calculations by Path of Building', { n: calls.length })}{' '}
          {open ? '▴' : '▾'}
        </button>
      )}
      {open && (
        <ul className="space-y-0.5 text-xs text-stone-500">
          {calls.map((c, i) => (
            <li key={i} className={c.ok ? '' : 'text-amber-500'}>
              • {callLabel(t, c)}
            </li>
          ))}
        </ul>
      )}
      <div className="whitespace-pre-wrap rounded-md border border-sky-900/60 bg-sky-950/20 px-3 py-2 text-sm leading-relaxed text-stone-200">
        {m.text}
      </div>
      <ChatVisuals calls={calls} mentioned={nodes.ids} />
      {hasNodes && (
        <button
          type="button"
          className="text-xs text-sky-400 hover:text-sky-300"
          onClick={() => useTracker.getState().showOnTree({ ...nodes, source: 'ai' })}
        >
          {t('Show on the passive tree')} →
        </button>
      )}
    </div>
  )
}
