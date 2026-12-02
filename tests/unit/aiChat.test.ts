import { describe, expect, it } from 'vitest'
import { MAX_TOOL_ROUNDS, ToolChat, type ChatTool } from '../../src/core/ai/chat'
import type { Http } from '../../src/core/ai/providers'

/** Fake AI: answers scripted responses in order, records the requests. */
function script(responses: unknown[]): { http: Http; bodies: Record<string, unknown>[] } {
  const bodies: Record<string, unknown>[] = []
  let i = 0
  const http: Http = async (_url, init) => {
    bodies.push(JSON.parse(init.body!))
    const r = responses[Math.min(i++, responses.length - 1)]
    return { status: 200, text: async () => JSON.stringify(r) }
  }
  return { http, bodies }
}

const ran: Record<string, unknown>[] = []
const tools: ChatTool[] = [
  {
    name: 'passive_options',
    description: 'tree',
    parameters: { type: 'object', properties: {} },
    run: async (args) => {
      ran.push(args)
      return 'Best: Heavy Buffer (+5% effective HP)'
    }
  }
]

describe('chat with calculations', () => {
  it('Claude: tool_use → tool_result → answer; the conversation continues', async () => {
    const { http, bodies } = script([
      { content: [{ type: 'text', text: 'Let me check.' }, { type: 'tool_use', id: 'tu1', name: 'passive_options', input: {} }], stop_reason: 'tool_use' },
      { content: [{ type: 'text', text: 'Take Heavy Buffer: +5% effective HP.' }] },
      { content: [{ type: 'text', text: 'Yes.' }] }
    ])
    const chat = new ToolChat({ provider: 'anthropic', model: '', apiKey: 'k' }, 'SYSTEM', tools, http)
    const calls: string[] = []
    const reply = await chat.send('tankier?', (c) => calls.push(c.name))
    expect(reply).toEqual({ text: 'Take Heavy Buffer: +5% effective HP.', calls: [{ name: 'passive_options', args: {}, ok: true }] })
    expect(calls).toEqual(['passive_options'])
    expect(bodies[0]).toMatchObject({ system: 'SYSTEM', tools: [{ name: 'passive_options', input_schema: { type: 'object' } }] })
    expect(bodies[1]!.messages).toEqual([
      { role: 'user', content: 'tankier?' },
      { role: 'assistant', content: [{ type: 'text', text: 'Let me check.' }, { type: 'tool_use', id: 'tu1', name: 'passive_options', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'Best: Heavy Buffer (+5% effective HP)' }] }
    ])
    await chat.send('sure?')
    expect((bodies[2]!.messages as unknown[]).length).toBe(5)
  })

  it('OpenAI: function_call → function_call_output', async () => {
    const { http, bodies } = script([
      { output: [{ type: 'function_call', call_id: 'c1', name: 'passive_options', arguments: '{}' }] },
      { output: [{ type: 'message', content: [{ type: 'output_text', text: 'Done.' }] }] }
    ])
    const chat = new ToolChat({ provider: 'openai', model: 'm', apiKey: 'k' }, 'SYS', tools, http)
    expect((await chat.send('q')).text).toBe('Done.')
    expect(bodies[0]).toMatchObject({ instructions: 'SYS', tools: [{ type: 'function', name: 'passive_options' }] })
    expect(bodies[1]!.input).toEqual([
      { role: 'user', content: 'q' },
      { type: 'function_call', call_id: 'c1', name: 'passive_options', arguments: '{}' },
      { type: 'function_call_output', call_id: 'c1', output: 'Best: Heavy Buffer (+5% effective HP)' }
    ])
  })

  it('Ollama: tool_calls → role tool; reasoning removed', async () => {
    const { http, bodies } = script([
      { message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'passive_options', arguments: {} } }] } },
      { message: { role: 'assistant', content: '<think>x</think>Take it.' } }
    ])
    const chat = new ToolChat({ provider: 'ollama', model: 'qwen3:4b', apiKey: null }, 'SYS', tools, http)
    expect((await chat.send('q')).text).toBe('Take it.')
    expect(bodies[0]!.messages).toEqual([
      { role: 'system', content: 'SYS' },
      { role: 'user', content: 'q' }
    ])
    expect((bodies[1]!.messages as unknown[]).slice(-1)).toEqual([{ role: 'tool', tool_name: 'passive_options', content: 'Best: Heavy Buffer (+5% effective HP)' }])
  })

  it('unknown tool and tool errors go back to the AI; rounds are capped', async () => {
    const failing: ChatTool[] = [
      {
        name: 'boom',
        description: '',
        parameters: { type: 'object' },
        run: async () => {
          throw new Error('engine crashed')
        }
      }
    ]
    const loop = { content: [{ type: 'tool_use', id: 't', name: 'boom', input: {} }] }
    const { http, bodies } = script([...Array(MAX_TOOL_ROUNDS).fill(loop), { content: [{ type: 'text', text: 'I could not calculate it.' }] }])
    const chat = new ToolChat({ provider: 'anthropic', model: 'm', apiKey: 'k' }, 'S', failing, http)
    const reply = await chat.send('q')
    expect(reply.text).toBe('I could not calculate it.')
    expect(reply.calls).toHaveLength(MAX_TOOL_ROUNDS)
    expect(reply.calls[0]).toMatchObject({ name: 'boom', ok: false })
    expect(JSON.stringify(bodies[1])).toContain('Error: engine crashed')
    expect(bodies[MAX_TOOL_ROUNDS]).toMatchObject({ tool_choice: { type: 'none' } })
    expect(bodies[0]).not.toHaveProperty('tool_choice')
  })

  it('a failed question leaves the conversation as before', async () => {
    let n = 0
    const http: Http = async () => {
      n++
      if (n === 2) return { status: 429, text: async () => '{"error":{"message":"slow down"}}' }
      return { status: 200, text: async () => JSON.stringify({ content: [{ type: 'text', text: 'ok' }] }) }
    }
    const chat = new ToolChat({ provider: 'anthropic', model: 'm', apiKey: 'k' }, 'S', tools, http)
    await chat.send('one')
    expect(chat.length).toBe(2)
    await expect(chat.send('two')).rejects.toMatchObject({ code: 'rate-limit' })
    expect(chat.length).toBe(2)
    await expect(new ToolChat({ provider: 'openai', model: 'm', apiKey: null }, 'S', tools, http).send('x')).rejects.toMatchObject({ code: 'no-key' })
  })
})
