import { describe, it, expect } from 'vitest'
import { resolveNamespaceTemplate } from '../namespace.js'

describe('resolveNamespaceTemplate', () => {
  it('substitutes actorId, sessionId, and memoryStrategyId', () => {
    expect(
      resolveNamespaceTemplate('support/{actorId}/{sessionId}/{memoryStrategyId}', {
        actorId: 'user-1',
        sessionId: 'sess-9',
        memoryStrategyId: 'strat-3',
      })
    ).toBe('support/user-1/sess-9/strat-3')
  })

  it('substitutes the same placeholder multiple times', () => {
    expect(resolveNamespaceTemplate('{actorId}/x/{actorId}', { actorId: 'a' })).toBe('a/x/a')
  })

  it('defaults omitted values to the empty string (mirrors strategyId || "")', () => {
    expect(resolveNamespaceTemplate('ns/{actorId}/{memoryStrategyId}', { actorId: 'a' })).toBe('ns/a/')
  })

  it('leaves a template with no placeholders unchanged', () => {
    expect(resolveNamespaceTemplate('flat/namespace', {})).toBe('flat/namespace')
  })

  it('leaves unknown placeholders untouched', () => {
    expect(resolveNamespaceTemplate('ns/{unknown}/{actorId}', { actorId: 'a' })).toBe('ns/{unknown}/a')
  })
})
