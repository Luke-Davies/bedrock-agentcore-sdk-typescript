import { describe, it, expect } from 'vitest'
import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages'
import {
  CONVERSATIONAL_MAX_SIZE,
  DefaultMemoryConverter,
  exceedsConversationalLimit,
  normalizeRole,
} from '../converter.js'
import type { MemoryMessage } from '../converter.js'
import { fromLangChainMessage, langChainMessageRole } from '../converter.langchain.js'
import type { Event } from '../../../types.js'

describe('normalizeRole', () => {
  it('maps synonyms and casing to the AgentCore roles', () => {
    expect(normalizeRole('user')).toBe('USER')
    expect(normalizeRole('Human')).toBe('USER')
    expect(normalizeRole('assistant')).toBe('ASSISTANT')
    expect(normalizeRole('ai')).toBe('ASSISTANT')
    expect(normalizeRole('tool')).toBe('TOOL')
    expect(normalizeRole('function')).toBe('TOOL')
    expect(normalizeRole('system')).toBe('OTHER')
    expect(normalizeRole('  USER ')).toBe('USER')
  })
})

describe('exceedsConversationalLimit', () => {
  it('returns false below the limit and true at/over it', () => {
    expect(exceedsConversationalLimit({ role: 'USER', text: 'hi' })).toBe(false)
    expect(exceedsConversationalLimit({ role: 'USER', text: 'x'.repeat(CONVERSATIONAL_MAX_SIZE) })).toBe(true)
  })
})

describe('DefaultMemoryConverter.messageToPayload', () => {
  const converter = new DefaultMemoryConverter()

  it('produces a conversational payload for small messages', () => {
    expect(converter.messageToPayload({ role: 'ASSISTANT', text: 'hello' })).toEqual([
      { type: 'conversational', text: 'hello', role: 'ASSISTANT' },
    ])
  })

  it('falls back to a tagged JSON blob when the text exceeds the limit', () => {
    const big = 'x'.repeat(CONVERSATIONAL_MAX_SIZE)
    const payload = converter.messageToPayload({ role: 'USER', text: big })
    expect(payload).toHaveLength(1)
    expect(payload[0]!.type).toBe('blob')
    const blob = JSON.parse((payload[0] as { data: string }).data)
    expect(blob).toMatchObject({ __agentCoreMessage: true, role: 'USER', text: big })
  })
})

describe('DefaultMemoryConverter.eventsToMessages', () => {
  const converter = new DefaultMemoryConverter()

  it('reads conversational payloads', () => {
    const events: Event[] = [
      {
        payload: [
          { conversational: { content: { text: 'q' }, role: 'USER' } },
          { conversational: { content: { text: 'a' }, role: 'ASSISTANT' } },
        ],
      } as Event,
    ]
    expect(converter.eventsToMessages(events)).toEqual([
      { role: 'USER', text: 'q' },
      { role: 'ASSISTANT', text: 'a' },
    ])
  })

  it('round-trips a blob-fallback message', () => {
    const big = 'y'.repeat(CONVERSATIONAL_MAX_SIZE)
    const original: MemoryMessage = { role: 'TOOL', text: big }
    const payload = converter.messageToPayload(original)
    const events: Event[] = [{ payload: [{ blob: (payload[0] as { data: string }).data }] } as Event]
    expect(converter.eventsToMessages(events)).toEqual([original])
  })

  it('ignores non-message blobs and unparseable blobs', () => {
    const events: Event[] = [
      {
        payload: [
          { blob: JSON.stringify({ unrelated: true }) },
          { blob: 'not json{' },
          { conversational: { content: { text: 'kept' }, role: 'USER' } },
        ],
      } as Event,
    ]
    expect(converter.eventsToMessages(events)).toEqual([{ role: 'USER', text: 'kept' }])
  })

  it('skips conversational entries missing role or text', () => {
    const events: Event[] = [
      {
        payload: [
          { conversational: { content: { text: 'no role' }, role: undefined } },
          { conversational: { content: undefined, role: 'USER' } },
        ],
      } as Event,
    ]
    expect(converter.eventsToMessages(events)).toEqual([])
  })
})

describe('LangChain message mapping', () => {
  it('maps message classes to AgentCore roles', () => {
    expect(langChainMessageRole(new HumanMessage('h'))).toBe('USER')
    expect(langChainMessageRole(new AIMessage('a'))).toBe('ASSISTANT')
    expect(langChainMessageRole(new ToolMessage({ content: 't', tool_call_id: 'c1' }))).toBe('TOOL')
    expect(langChainMessageRole(new SystemMessage('s'))).toBe('OTHER')
  })

  it('converts a BaseMessage into a MemoryMessage using .text', () => {
    expect(fromLangChainMessage(new HumanMessage('hello'))).toEqual({ role: 'USER', text: 'hello' })
  })
})
