import { describe, it, expect } from 'vitest'
import { MessageRoleSchema, InputMessageSchema, RetrievalConfigSchema } from '../types.js'
import { DEFAULT_RETRIEVAL_TOP_K, DEFAULT_RELEVANCE_SCORE } from '../constants.js'

describe('MessageRoleSchema', () => {
  it('accepts every supported role', () => {
    for (const role of ['USER', 'ASSISTANT', 'TOOL', 'OTHER']) {
      expect(MessageRoleSchema.parse(role)).toBe(role)
    }
  })

  it('rejects an unknown role', () => {
    expect(MessageRoleSchema.safeParse('SYSTEM').success).toBe(false)
  })
})

describe('InputMessageSchema', () => {
  it('validates a conversational message', () => {
    const parsed = InputMessageSchema.parse({ type: 'conversational', text: 'hi', role: 'USER' })
    expect(parsed).toEqual({ type: 'conversational', text: 'hi', role: 'USER' })
  })

  it('validates a blob message with arbitrary data', () => {
    const parsed = InputMessageSchema.parse({ type: 'blob', data: { any: 'thing' } })
    expect(parsed).toEqual({ type: 'blob', data: { any: 'thing' } })
  })

  it('rejects a conversational message with an invalid role', () => {
    expect(InputMessageSchema.safeParse({ type: 'conversational', text: 'hi', role: 'NOPE' }).success).toBe(false)
  })

  it('rejects an unknown discriminant', () => {
    expect(InputMessageSchema.safeParse({ type: 'image', data: {} }).success).toBe(false)
  })
})

describe('RetrievalConfigSchema', () => {
  it('defaults topK and relevanceScore to the Python-aligned defaults', () => {
    const parsed = RetrievalConfigSchema.parse({})
    expect(parsed.topK).toBe(DEFAULT_RETRIEVAL_TOP_K)
    expect(parsed.topK).toBe(10)
    expect(parsed.relevanceScore).toBe(DEFAULT_RELEVANCE_SCORE)
    expect(parsed.relevanceScore).toBe(0.0)
  })

  it('accepts explicit values', () => {
    const parsed = RetrievalConfigSchema.parse({
      topK: 10,
      relevanceScore: 0.5,
      strategyId: 'strat-1',
      retrievalQuery: 'find it',
    })
    expect(parsed).toEqual({
      topK: 10,
      relevanceScore: 0.5,
      strategyId: 'strat-1',
      retrievalQuery: 'find it',
    })
  })

  it('rejects an out-of-range relevanceScore', () => {
    expect(RetrievalConfigSchema.safeParse({ relevanceScore: 2 }).success).toBe(false)
  })

  it('rejects a non-positive topK', () => {
    expect(RetrievalConfigSchema.safeParse({ topK: 0 }).success).toBe(false)
  })
})
