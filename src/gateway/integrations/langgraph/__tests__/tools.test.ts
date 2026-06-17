import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock @langchain/core/tools. `tool(func, fields)` returns an object exposing
// the func as `execute` plus the descriptive metadata, mirroring the existing
// langgraph wrapper tests' mocking.
vi.mock('@langchain/core/tools', () => ({
  tool: vi.fn((func, fields) => ({
    name: fields.name,
    description: fields.description,
    schema: fields.schema,
    execute: func,
  })),
}))

// Mock the framework-agnostic searchTools used by searchAndBindTools.
const searchToolsMock = vi.fn()
vi.mock('../../../tool-search.js', () => ({
  searchTools: (...args: unknown[]) => searchToolsMock(...args),
}))

import { tool } from '@langchain/core/tools'
import { toLangChainTools, searchAndBindTools } from '../tools.js'
import type { GatewayToolDefinition } from '../../../types.js'

/** Builds a minimal connected-client stub exposing a mockable callTool. */
function makeClient(callToolImpl?: (...args: any[]) => any) {
  const callTool = vi.fn(callToolImpl ?? (async () => ({ content: [] })))
  return { client: { callTool } as any, callTool }
}

const defA: GatewayToolDefinition = {
  name: 'pay_vendor',
  description: 'Send a payment to a vendor',
  inputSchema: {
    type: 'object',
    properties: { amount: { type: 'number' }, vendorId: { type: 'string' } },
    required: ['amount', 'vendorId'],
  },
}

const defB: GatewayToolDefinition = {
  name: 'get_balance',
  description: 'Get account balance',
  inputSchema: { type: 'object', properties: {} },
}

describe('toLangChainTools', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('builds one LangChain tool per definition', () => {
    const { client } = makeClient()
    const tools = toLangChainTools(client, [defA, defB])

    expect(tools).toHaveLength(2)
    expect(tool).toHaveBeenCalledTimes(2)
  })

  it('passes through name, description and the JSON schema verbatim', () => {
    const { client } = makeClient()
    const tools = toLangChainTools(client, [defA, defB])

    expect((tools[0] as any).name).toBe('pay_vendor')
    expect((tools[0] as any).description).toBe('Send a payment to a vendor')
    // The gateway JSON Schema is passed DIRECTLY as `schema` (no zod conversion).
    expect((tools[0] as any).schema).toBe(defA.inputSchema)

    expect((tools[1] as any).name).toBe('get_balance')
    expect((tools[1] as any).description).toBe('Get account balance')
    expect((tools[1] as any).schema).toBe(defB.inputSchema)
  })

  it('returns an empty array for an empty definition list', () => {
    const { client } = makeClient()
    const tools = toLangChainTools(client, [])
    expect(tools).toEqual([])
    expect(tool).not.toHaveBeenCalled()
  })

  it('invokes client.callTool with { name, arguments } and returns joined text content', async () => {
    const { client, callTool } = makeClient(async () => ({
      content: [
        { type: 'text', text: 'line one' },
        { type: 'text', text: 'line two' },
      ],
    }))
    const tools = toLangChainTools(client, [defA])

    const args = { amount: 100, vendorId: 'v-1' }
    const result = await (tools[0] as any).execute(args)

    expect(callTool).toHaveBeenCalledWith({ name: 'pay_vendor', arguments: args })
    expect(result).toBe('line one\nline two')
  })

  it('skips non-text content blocks when joining text', async () => {
    const { client } = makeClient(async () => ({
      content: [
        { type: 'image', data: 'abc', mimeType: 'image/png' },
        { type: 'text', text: 'only text' },
        { text: 42 },
      ],
    }))
    const tools = toLangChainTools(client, [defA])

    const result = await (tools[0] as any).execute({ amount: 1, vendorId: 'v' })
    expect(result).toBe('only text')
  })

  it('falls back to JSON-serialized structuredContent when there is no text content', async () => {
    const structured = { ok: true, items: [1, 2, 3] }
    const { client } = makeClient(async () => ({ content: [], structuredContent: structured }))
    const tools = toLangChainTools(client, [defA])

    const result = await (tools[0] as any).execute({ amount: 1, vendorId: 'v' })
    expect(result).toBe(JSON.stringify(structured))
  })

  it('prefers text content over structuredContent', async () => {
    const { client } = makeClient(async () => ({
      content: [{ type: 'text', text: 'hello' }],
      structuredContent: { ignored: true },
    }))
    const tools = toLangChainTools(client, [defA])

    const result = await (tools[0] as any).execute({ amount: 1, vendorId: 'v' })
    expect(result).toBe('hello')
  })

  it('returns empty string for a missing/empty result', async () => {
    const { client } = makeClient(async () => undefined)
    const tools = toLangChainTools(client, [defA])

    const result = await (tools[0] as any).execute({})
    expect(result).toBe('')
  })

  it('returns empty string when content is present but has no text blocks and no structuredContent', async () => {
    const { client } = makeClient(async () => ({ content: [{ type: 'image', data: 'x', mimeType: 'image/png' }] }))
    const tools = toLangChainTools(client, [defA])

    const result = await (tools[0] as any).execute({})
    expect(result).toBe('')
  })

  it('coerces non-record arguments to an empty object', async () => {
    const { client, callTool } = makeClient(async () => ({ content: [{ type: 'text', text: 'k' }] }))
    const tools = toLangChainTools(client, [defB])

    await (tools[0] as any).execute(undefined)
    expect(callTool).toHaveBeenCalledWith({ name: 'get_balance', arguments: {} })

    await (tools[0] as any).execute('not-an-object')
    expect(callTool).toHaveBeenLastCalledWith({ name: 'get_balance', arguments: {} })
  })

  it('propagates errors thrown by client.callTool', async () => {
    const { client } = makeClient(async () => {
      throw new Error('gateway unavailable')
    })
    const tools = toLangChainTools(client, [defA])

    await expect((tools[0] as any).execute({ amount: 1, vendorId: 'v' })).rejects.toThrow('gateway unavailable')
  })
})

describe('searchAndBindTools', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('chains searchTools -> toLangChainTools and returns bound tools', async () => {
    searchToolsMock.mockResolvedValue([defA, defB])
    const { client } = makeClient()

    const tools = await searchAndBindTools(client, 'pay a vendor')

    expect(searchToolsMock).toHaveBeenCalledWith(client, 'pay a vendor', undefined)
    expect(tools).toHaveLength(2)
    expect((tools[0] as any).name).toBe('pay_vendor')
    expect((tools[1] as any).name).toBe('get_balance')
  })

  it('forwards search options to searchTools', async () => {
    searchToolsMock.mockResolvedValue([])
    const { client } = makeClient()

    await searchAndBindTools(client, 'q', { timeoutMs: 1234 })

    expect(searchToolsMock).toHaveBeenCalledWith(client, 'q', { timeoutMs: 1234 })
  })

  it('returns an empty array when the search yields no tools', async () => {
    searchToolsMock.mockResolvedValue([])
    const { client } = makeClient()

    const tools = await searchAndBindTools(client, 'nothing matches')
    expect(tools).toEqual([])
  })

  it('binds tools whose execute reaches the same client.callTool', async () => {
    searchToolsMock.mockResolvedValue([defA])
    const { client, callTool } = makeClient(async () => ({ content: [{ type: 'text', text: 'done' }] }))

    const tools = await searchAndBindTools(client, 'pay a vendor')
    const result = await (tools[0] as any).execute({ amount: 5, vendorId: 'v-9' })

    expect(callTool).toHaveBeenCalledWith({ name: 'pay_vendor', arguments: { amount: 5, vendorId: 'v-9' } })
    expect(result).toBe('done')
  })
})
