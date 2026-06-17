import { describe, it, expect, vi, beforeEach } from 'vitest'
import { searchTools, deriveIntentFromMessages, GATEWAY_SEARCH_TOOL_NAME } from '../tool-search.js'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'

function makeClient(result: unknown): { client: Client; callTool: ReturnType<typeof vi.fn> } {
  const callTool = vi.fn(async () => result)
  const client = { callTool } as unknown as Client
  return { client, callTool }
}

describe('searchTools', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('calls the gateway search tool with the query', async () => {
    const { client, callTool } = makeClient({ structuredContent: { tools: [] } })
    await searchTools(client, 'send a payment')

    expect(callTool).toHaveBeenCalledTimes(1)
    expect(callTool.mock.calls[0]![0]).toEqual({
      name: GATEWAY_SEARCH_TOOL_NAME,
      arguments: { query: 'send a payment' },
    })
  })

  it('parses tools from structuredContent.tools', async () => {
    const { client } = makeClient({
      structuredContent: {
        tools: [
          {
            name: 'pay___sendPayment',
            description: 'Send a payment',
            inputSchema: { type: 'object', properties: { amount: { type: 'number' } } },
          },
        ],
      },
    })

    const tools = await searchTools(client, 'pay')
    expect(tools).toEqual([
      {
        name: 'pay___sendPayment',
        description: 'Send a payment',
        inputSchema: { type: 'object', properties: { amount: { type: 'number' } } },
      },
    ])
  })

  it('parses tools from content[].text JSON when structuredContent is absent', async () => {
    const { client } = makeClient({
      content: [
        { type: 'text', text: 'not json {' },
        { type: 'text', text: JSON.stringify({ tools: [{ name: 'a', description: 'A' }] }) },
      ],
    })

    const tools = await searchTools(client, 'q')
    expect(tools).toEqual([{ name: 'a', description: 'A', inputSchema: { type: 'object', properties: {} } }])
  })

  it('uses the first content block whose JSON has a tools array', async () => {
    const { client } = makeClient({
      content: [
        { type: 'text', text: JSON.stringify({ notTools: [] }) },
        { type: 'text', text: JSON.stringify({ tools: [{ name: 'first' }] }) },
        { type: 'text', text: JSON.stringify({ tools: [{ name: 'second' }] }) },
      ],
    })

    const tools = await searchTools(client, 'q')
    expect(tools.map((t) => t.name)).toEqual(['first'])
  })

  it('prefers structuredContent.tools over content blocks', async () => {
    const { client } = makeClient({
      structuredContent: { tools: [{ name: 'structured' }] },
      content: [{ type: 'text', text: JSON.stringify({ tools: [{ name: 'fromContent' }] }) }],
    })

    const tools = await searchTools(client, 'q')
    expect(tools.map((t) => t.name)).toEqual(['structured'])
  })

  it('defaults description and inputSchema when missing', async () => {
    const { client } = makeClient({ structuredContent: { tools: [{ name: 'bare' }] } })
    const tools = await searchTools(client, 'q')
    expect(tools[0]).toEqual({
      name: 'bare',
      description: '',
      inputSchema: { type: 'object', properties: {} },
    })
  })

  it('skips tool defs without a string name', async () => {
    const { client } = makeClient({
      structuredContent: {
        tools: [{ name: 'keep' }, { description: 'no name' }, { name: 123 }, 'not-an-object', null],
      },
    })
    const tools = await searchTools(client, 'q')
    expect(tools.map((t) => t.name)).toEqual(['keep'])
  })

  it('returns [] for an empty structuredContent.tools array', async () => {
    const { client } = makeClient({ structuredContent: { tools: [] } })
    expect(await searchTools(client, 'q')).toEqual([])
  })

  it('returns [] when the result is missing', async () => {
    const { client } = makeClient(undefined)
    expect(await searchTools(client, 'q')).toEqual([])
  })

  it('returns [] when the result is null', async () => {
    const { client } = makeClient(null)
    expect(await searchTools(client, 'q')).toEqual([])
  })

  it('returns [] when no content block contains a tools array', async () => {
    const { client } = makeClient({
      content: [
        { type: 'text', text: 'plain text' },
        { type: 'image', data: 'xxx' },
        { type: 'text', text: JSON.stringify({ noTools: true }) },
      ],
    })
    expect(await searchTools(client, 'q')).toEqual([])
  })

  it('forwards a timeout option to callTool', async () => {
    const { client, callTool } = makeClient({ structuredContent: { tools: [] } })
    await searchTools(client, 'q', { timeoutMs: 1234 })
    expect(callTool.mock.calls[0]![2]).toEqual({ timeout: 1234 })
  })

  it('does not pass options to callTool when no timeout is given', async () => {
    const { client, callTool } = makeClient({ structuredContent: { tools: [] } })
    await searchTools(client, 'q')
    expect(callTool.mock.calls[0]![2]).toBeUndefined()
  })
})

describe('deriveIntentFromMessages', () => {
  it('concatenates the text of the last N user messages only', () => {
    const result = deriveIntentFromMessages(
      [
        { role: 'user', content: 'first' },
        { role: 'assistant', content: 'ignored response' },
        { role: 'system', content: 'ignored system' },
        { role: 'user', content: 'second' },
        { role: 'user', content: 'third' },
      ],
      { windowSize: 2 }
    )
    expect(result).toBe('second third')
  })

  it('defaults windowSize to 5', () => {
    const messages = Array.from({ length: 8 }, (_, i) => ({ role: 'user', content: `m${i}` }))
    const result = deriveIntentFromMessages(messages)
    expect(result).toBe('m3 m4 m5 m6 m7')
  })

  it('extracts text from content blocks', () => {
    const result = deriveIntentFromMessages([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'hello' },
          { type: 'image', text: undefined },
          { type: 'text', text: 'world' },
        ],
      },
    ])
    expect(result).toBe('hello world')
  })

  it('excludes assistant messages entirely', () => {
    const result = deriveIntentFromMessages([
      { role: 'assistant', content: 'secret' },
      { role: 'user', content: 'visible' },
    ])
    expect(result).toBe('visible')
  })

  it('returns empty string for no messages', () => {
    expect(deriveIntentFromMessages([])).toBe('')
  })

  it('returns empty string when there are no user messages', () => {
    expect(deriveIntentFromMessages([{ role: 'assistant', content: 'x' }])).toBe('')
  })

  it('returns empty string when windowSize is zero', () => {
    expect(deriveIntentFromMessages([{ role: 'user', content: 'x' }], { windowSize: 0 })).toBe('')
  })

  it('ignores non-string, non-array content', () => {
    const result = deriveIntentFromMessages([
      { role: 'user', content: { unexpected: true } },
      { role: 'user', content: 'kept' },
    ])
    expect(result).toBe('kept')
  })

  it('skips user messages whose text is empty/whitespace', () => {
    const result = deriveIntentFromMessages([
      { role: 'user', content: '   ' },
      { role: 'user', content: 'real' },
    ])
    expect(result).toBe('real')
  })
})
