import type { ChatVisual } from '../../shared/chatVisual'
import { AiError, DEFAULT_AI_MODELS, DEFAULT_OLLAMA_URL, type AiConfig, type Http, type HttpResponse } from './providers'

/**
 * A conversation with tools: the AI asks the app to run calculations (Path of Building), gets the
 * results, and answers from them. Works with Claude (Messages API), OpenAI (Responses API) and
 * Ollama (/api/chat). The transcript is kept in the provider's own format.
 */

export interface ChatTool {
  name: string
  description: string
  /** JSON schema of the arguments (an object). */
  parameters: Record<string, unknown>
  /**
   * Runs the calculation; returns text for the AI, and optionally a picture for the player.
   * Errors are returned to the AI as text.
   */
  run(args: Record<string, unknown>): Promise<string | { text: string; visual?: ChatVisual }>
}

export interface ToolCallLog {
  name: string
  args: Record<string, unknown>
  ok: boolean
  visual?: ChatVisual
}

export interface ChatReply {
  text: string
  calls: ToolCallLog[]
}

const TIMEOUT_MS = 120_000
/** Calculations per question at most (each one is a request to the AI). */
export const MAX_TOOL_ROUNDS = 8

export class ToolChat {
  /** Provider-format messages (Claude, Ollama) or input items (OpenAI). */
  private transcript: unknown[] = []

  constructor(
    private readonly cfg: AiConfig,
    private readonly system: string,
    private readonly tools: ChatTool[],
    private readonly http: Http,
    private readonly maxTokens = 900
  ) {}

  /** Number of messages so far (to cap long conversations). */
  get length(): number {
    return this.transcript.length
  }

  async send(userText: string, onCall?: (call: ToolCallLog) => void): Promise<ChatReply> {
    if (this.cfg.provider !== 'ollama' && !this.cfg.apiKey) throw new AiError('no-key', 'No API key')
    const start = this.transcript.length
    this.transcript.push(this.userMessage(userText))
    const calls: ToolCallLog[] = []
    try {
      for (let round = 0; ; round++) {
        const json = await this.request(round >= MAX_TOOL_ROUNDS)
        const step = this.read(json)
        this.transcript.push(...step.keep)
        if (!step.toolCalls.length || round >= MAX_TOOL_ROUNDS) {
          const text = stripThinking(step.text).trim()
          if (!text) throw new AiError('other', 'Empty answer')
          return { text, calls }
        }
        const results: { id: string; name: string; output: string }[] = []
        for (const c of step.toolCalls) {
          const tool = this.tools.find((t) => t.name === c.name)
          let output: string
          let visual: ChatVisual | undefined
          let ok = true
          try {
            const r = tool ? await tool.run(c.args) : `Unknown tool ${c.name}`
            if (typeof r === 'string') output = r
            else {
              output = r.text
              visual = r.visual
            }
            if (!tool) ok = false
          } catch (err) {
            ok = false
            output = `Error: ${err instanceof Error ? err.message : String(err)}`
          }
          const log: ToolCallLog = { name: c.name, args: c.args, ok, ...(visual ? { visual } : {}) }
          calls.push(log)
          onCall?.(log)
          results.push({ id: c.id, name: c.name, output })
        }
        this.transcript.push(...this.toolResults(results))
      }
    } catch (err) {
      // A failed question leaves the conversation as it was before it.
      this.transcript.length = start
      throw err
    }
  }

  // ── Provider formats ──────────────────────────────────────────────────────

  private userMessage(text: string): unknown {
    return { role: 'user', content: text }
  }

  private async request(lastRound: boolean): Promise<unknown> {
    const { provider } = this.cfg
    const model = this.cfg.model.trim() || DEFAULT_AI_MODELS[provider]
    // Last round: the AI must answer with what it has (tools stay declared: the transcript uses them).
    const tools = this.tools
    let url: string
    let headers: Record<string, string> = { 'content-type': 'application/json' }
    let body: unknown
    if (provider === 'anthropic') {
      url = 'https://api.anthropic.com/v1/messages'
      headers = { ...headers, 'x-api-key': this.cfg.apiKey!, 'anthropic-version': '2023-06-01' }
      body = {
        model,
        max_tokens: this.maxTokens,
        system: this.system,
        messages: this.transcript,
        ...(tools.length
          ? {
              tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })),
              ...(lastRound ? { tool_choice: { type: 'none' } } : {})
            }
          : {})
      }
    } else if (provider === 'openai') {
      url = 'https://api.openai.com/v1/responses'
      headers = { ...headers, authorization: `Bearer ${this.cfg.apiKey!}` }
      body = {
        model,
        instructions: this.system,
        input: this.transcript,
        max_output_tokens: this.maxTokens * 2,
        ...(tools.length
          ? {
              tools: tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters })),
              ...(lastRound ? { tool_choice: 'none' } : {})
            }
          : {})
      }
    } else {
      url = `${(this.cfg.ollamaUrl ?? DEFAULT_OLLAMA_URL).replace(/\/+$/, '')}/api/chat`
      body = {
        model,
        stream: false,
        messages: [{ role: 'system', content: this.system }, ...this.transcript],
        ...(tools.length && !lastRound
          ? { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) }
          : {})
      }
    }
    let res: HttpResponse
    try {
      res = await this.http(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) })
    } catch (err) {
      throw new AiError('unreachable', err instanceof Error ? err.message : String(err))
    }
    const raw = await res.text()
    let json: unknown = null
    try {
      json = JSON.parse(raw)
    } catch {
      // handled below
    }
    if (res.status < 200 || res.status >= 300) {
      const e = json as { error?: string | { message?: string } } | null
      const msg = (typeof e?.error === 'string' ? e.error : e?.error?.message) ?? raw.slice(0, 200)
      if (res.status === 401 || res.status === 403) throw new AiError('bad-key', msg)
      if (res.status === 429 || res.status === 529) throw new AiError('rate-limit', msg)
      if (res.status === 404 || /model/i.test(msg)) throw new AiError('model', msg)
      throw new AiError('other', `HTTP ${res.status}: ${msg}`)
    }
    return json
  }

  /** The answer: text, tool calls, and what to keep in the transcript. */
  private read(json: unknown): { text: string; toolCalls: { id: string; name: string; args: Record<string, unknown> }[]; keep: unknown[] } {
    const { provider } = this.cfg
    if (provider === 'anthropic') {
      const content = ((json as { content?: unknown[] })?.content ?? []) as { type: string; text?: string; id?: string; name?: string; input?: unknown }[]
      return {
        text: content.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n'),
        toolCalls: content.filter((c) => c.type === 'tool_use').map((c) => ({ id: c.id!, name: c.name!, args: asObject(c.input) })),
        keep: [{ role: 'assistant', content }]
      }
    }
    if (provider === 'openai') {
      const output = ((json as { output?: unknown[] })?.output ?? []) as {
        type: string
        call_id?: string
        name?: string
        arguments?: string
        content?: { type: string; text?: string }[]
      }[]
      return {
        text: output
          .filter((o) => o.type === 'message')
          .flatMap((o) => o.content ?? [])
          .filter((c) => c.type === 'output_text')
          .map((c) => c.text ?? '')
          .join('\n'),
        toolCalls: output.filter((o) => o.type === 'function_call').map((o) => ({ id: o.call_id!, name: o.name!, args: parseArgs(o.arguments) })),
        keep: output
      }
    }
    const message = ((json as { message?: unknown })?.message ?? {}) as {
      content?: string
      tool_calls?: { function?: { name?: string; arguments?: unknown } }[]
    }
    return {
      text: message.content ?? '',
      toolCalls: (message.tool_calls ?? []).map((c, i) => ({
        id: String(i),
        name: c.function?.name ?? '',
        args: typeof c.function?.arguments === 'string' ? parseArgs(c.function.arguments) : asObject(c.function?.arguments)
      })),
      keep: [{ role: 'assistant', content: message.content ?? '', ...(message.tool_calls ? { tool_calls: message.tool_calls } : {}) }]
    }
  }

  private toolResults(results: { id: string; name: string; output: string }[]): unknown[] {
    if (this.cfg.provider === 'anthropic') {
      return [{ role: 'user', content: results.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.output })) }]
    }
    if (this.cfg.provider === 'openai') return results.map((r) => ({ type: 'function_call_output', call_id: r.id, output: r.output }))
    return results.map((r) => ({ role: 'tool', tool_name: r.name, content: r.output }))
  }
}

function asObject(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

function parseArgs(s: string | undefined): Record<string, unknown> {
  try {
    return asObject(JSON.parse(s ?? '{}'))
  } catch {
    return {}
  }
}

function stripThinking(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/g, '')
}
