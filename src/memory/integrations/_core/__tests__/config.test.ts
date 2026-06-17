import { describe, it, expect } from 'vitest'
import {
  DEFAULT_RELEVANCE_SCORE,
  DEFAULT_RETRIEVAL_TOP_K,
  MAX_METADATA_KEYS,
  filterByRelevance,
  normalizeMetadata,
  resolveRetrievalConfig,
} from '../config.js'

describe('resolveRetrievalConfig', () => {
  it('applies defaults when no config is provided', () => {
    expect(resolveRetrievalConfig()).toEqual({
      topK: DEFAULT_RETRIEVAL_TOP_K,
      relevanceScore: DEFAULT_RELEVANCE_SCORE,
    })
  })

  it('preserves provided values and omits strategyId when absent', () => {
    const resolved = resolveRetrievalConfig({ topK: 5, relevanceScore: 0.5 })
    expect(resolved).toEqual({ topK: 5, relevanceScore: 0.5 })
    expect('strategyId' in resolved).toBe(false)
  })

  it('includes strategyId only when explicitly set', () => {
    expect(resolveRetrievalConfig({ strategyId: 'strat-1' })).toEqual({
      topK: DEFAULT_RETRIEVAL_TOP_K,
      relevanceScore: DEFAULT_RELEVANCE_SCORE,
      strategyId: 'strat-1',
    })
  })
})

describe('filterByRelevance', () => {
  const records = [{ score: 0.9 }, { score: 0.1 }, { score: undefined }, {}]

  it('drops records below the threshold (missing score treated as 0)', () => {
    expect(filterByRelevance(records, 0.2)).toEqual([{ score: 0.9 }])
  })

  it('keeps every record when threshold is 0', () => {
    expect(filterByRelevance(records, 0)).toBe(records)
  })

  it('keeps records at exactly the threshold', () => {
    expect(filterByRelevance([{ score: 0.2 }], 0.2)).toEqual([{ score: 0.2 }])
  })
})

describe('normalizeMetadata', () => {
  it('wraps bare strings as stringValue and leaves structured values untouched', () => {
    expect(
      normalizeMetadata({
        location: 'NYC',
        priority: { numberValue: 3 },
        tags: { stringListValue: ['a', 'b'] },
      })
    ).toEqual({
      location: { stringValue: 'NYC' },
      priority: { numberValue: 3 },
      tags: { stringListValue: ['a', 'b'] },
    })
  })

  it('throws when exceeding MAX_METADATA_KEYS', () => {
    const raw: Record<string, string> = {}
    for (let i = 0; i <= MAX_METADATA_KEYS; i += 1) {
      raw[`k${i}`] = 'v'
    }
    expect(() => normalizeMetadata(raw)).toThrow(/exceeding the maximum/)
  })
})
