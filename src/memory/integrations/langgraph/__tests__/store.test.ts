import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { Item, SearchItem } from '@langchain/langgraph-checkpoint'
import { AgentCoreMemoryStore, LG_KEY_METADATA_KEY } from '../store.js'
import type { MemorySessionManager } from '../../../client.js'
import type { MemoryRecord, MemoryRecordSummary } from '../../../types.js'

type ManagerMock = {
  getMemoryRecord: ReturnType<typeof vi.fn>
  searchLongTermMemories: ReturnType<typeof vi.fn>
  listLongTermMemoryRecords: ReturnType<typeof vi.fn>
  createMemoryRecords: ReturnType<typeof vi.fn>
  deleteMemoryRecord: ReturnType<typeof vi.fn>
}

function makeManager(): ManagerMock {
  return {
    getMemoryRecord: vi.fn(),
    searchLongTermMemories: vi.fn(),
    listLongTermMemoryRecords: vi.fn(),
    createMemoryRecords: vi.fn(),
    deleteMemoryRecord: vi.fn(),
  }
}

function makeStore(manager: ManagerMock, config?: Partial<{ actorId: string; strategyId: string }>) {
  return new AgentCoreMemoryStore({
    manager: manager as unknown as MemorySessionManager,
    ...config,
  })
}

let manager: ManagerMock

beforeEach(() => {
  manager = makeManager()
})

describe('AgentCoreMemoryStore.put', () => {
  it('issues createMemoryRecords with serialized value, lgKey metadata, and joined namespace', async () => {
    manager.createMemoryRecords.mockResolvedValue({ successfulRecords: [], failedRecords: [] })
    const store = makeStore(manager)

    await store.put(['users', 'u1'], 'profile', { name: 'Ada', age: 36 })

    expect(manager.createMemoryRecords).toHaveBeenCalledTimes(1)
    const [records] = manager.createMemoryRecords.mock.calls[0]!
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      namespaces: ['users/u1'],
      content: { text: JSON.stringify({ name: 'Ada', age: 36 }) },
      metadata: { [LG_KEY_METADATA_KEY]: { stringValue: 'profile' } },
    })
    expect(records[0].memoryStrategyId).toBeUndefined()
  })

  it('includes strategyId and actorId metadata when configured', async () => {
    manager.createMemoryRecords.mockResolvedValue({ successfulRecords: [], failedRecords: [] })
    const store = makeStore(manager, { strategyId: 'strat-1', actorId: 'actor-9' })

    await store.put(['ns'], 'k', { a: 1 })

    const [records] = manager.createMemoryRecords.mock.calls[0]!
    expect(records[0].memoryStrategyId).toBe('strat-1')
    expect(records[0].metadata).toMatchObject({
      [LG_KEY_METADATA_KEY]: { stringValue: 'k' },
      actorId: { stringValue: 'actor-9' },
    })
  })
})

describe('AgentCoreMemoryStore.get', () => {
  it('returns a mapped item, parsing JSON content and using memoryRecordId as key', async () => {
    const createdAt = new Date('2026-01-01T00:00:00Z')
    const record: MemoryRecord = {
      memoryRecordId: 'rec-1',
      content: { text: JSON.stringify({ hello: 'world' }) },
      memoryStrategyId: undefined,
      namespaces: ['users/u1'],
      createdAt,
    }
    manager.getMemoryRecord.mockResolvedValue(record)
    const store = makeStore(manager)

    const item = await store.get(['ignored'], 'rec-1')

    expect(manager.getMemoryRecord).toHaveBeenCalledWith('rec-1')
    expect(item).toEqual({
      value: { hello: 'world' },
      key: 'rec-1',
      namespace: ['users', 'u1'],
      createdAt,
      updatedAt: createdAt,
    })
  })

  it('returns null when the record is not found (ResourceNotFoundException)', async () => {
    const err = Object.assign(new Error('missing'), { name: 'ResourceNotFoundException' })
    manager.getMemoryRecord.mockRejectedValue(err)
    const store = makeStore(manager)

    expect(await store.get(['ns'], 'missing')).toBeNull()
  })

  it('rethrows non-not-found errors', async () => {
    manager.getMemoryRecord.mockRejectedValue(new Error('boom'))
    const store = makeStore(manager)

    await expect(store.get(['ns'], 'k')).rejects.toThrow('boom')
  })

  it('surfaces non-JSON content under a text field', async () => {
    manager.getMemoryRecord.mockResolvedValue({
      memoryRecordId: 'rec-2',
      content: { text: 'plain text' },
      namespaces: ['ns'],
      createdAt: new Date(0),
    } as MemoryRecord)
    const store = makeStore(manager)

    const item = await store.get(['ns'], 'rec-2')
    expect(item?.value).toEqual({ text: 'plain text' })
  })
})

describe('AgentCoreMemoryStore.delete', () => {
  it('deletes by memoryRecordId', async () => {
    manager.deleteMemoryRecord.mockResolvedValue(undefined)
    const store = makeStore(manager)

    await store.delete(['ns'], 'rec-9')
    expect(manager.deleteMemoryRecord).toHaveBeenCalledWith('rec-9')
  })
})

describe('AgentCoreMemoryStore.search', () => {
  const summary = (overrides: Partial<MemoryRecordSummary>): MemoryRecordSummary => ({
    memoryRecordId: 'rec',
    content: { text: JSON.stringify({ k: 'v' }) },
    memoryStrategyId: undefined,
    namespaces: ['users/u1'],
    createdAt: new Date('2026-02-02T00:00:00Z'),
    ...overrides,
  })

  it('routes to searchLongTermMemories when a query is present and maps to SearchItem', async () => {
    manager.searchLongTermMemories.mockResolvedValue([summary({ memoryRecordId: 'rec-1', score: 0.9 })])
    const store = makeStore(manager, { strategyId: 'strat-1' })

    const items = await store.search(['users', 'u1'], { query: 'who?', limit: 7 })

    expect(manager.listLongTermMemoryRecords).not.toHaveBeenCalled()
    expect(manager.searchLongTermMemories).toHaveBeenCalledWith('who?', {
      namespacePath: 'users/u1',
      topK: 7,
      maxResults: 7,
      strategyId: 'strat-1',
    })
    expect(items).toEqual([
      {
        value: { k: 'v' },
        key: 'rec-1',
        namespace: ['users', 'u1'],
        createdAt: new Date('2026-02-02T00:00:00Z'),
        updatedAt: new Date('2026-02-02T00:00:00Z'),
        score: 0.9,
      },
    ])
  })

  it('routes to listLongTermMemoryRecords when no query is present', async () => {
    manager.listLongTermMemoryRecords.mockResolvedValue([summary({ memoryRecordId: 'rec-2' })])
    const store = makeStore(manager)

    const items = await store.search(['users', 'u1'])

    expect(manager.searchLongTermMemories).not.toHaveBeenCalled()
    expect(manager.listLongTermMemoryRecords).toHaveBeenCalledWith({
      namespacePath: 'users/u1',
      maxResults: 10,
    })
    expect(items[0]!.key).toBe('rec-2')
    expect(items[0]!.score).toBeUndefined()
  })

  it('applies the client-side relevance threshold (default 0.2)', async () => {
    manager.searchLongTermMemories.mockResolvedValue([
      summary({ memoryRecordId: 'high', score: 0.5 }),
      summary({ memoryRecordId: 'low', score: 0.1 }),
    ])
    const store = makeStore(manager)

    const items = await store.search(['ns'], { query: 'q' })
    expect(items.map((i) => i.key)).toEqual(['high'])
  })

  it('forwards string filters as EQUALS_TO metadata filters', async () => {
    manager.searchLongTermMemories.mockResolvedValue([])
    const store = makeStore(manager)

    await store.search(['ns'], { query: 'q', filter: { topic: 'billing', ignoredNum: 5 } })

    const [, options] = manager.searchLongTermMemories.mock.calls[0]!
    expect(options.metadataFilters).toEqual([
      { left: { metadataKey: 'topic' }, operator: 'EQUALS_TO', right: { metadataValue: { stringValue: 'billing' } } },
    ])
  })
})

describe('AgentCoreMemoryStore.listNamespaces', () => {
  it('derives distinct namespaces and applies prefix/suffix/maxDepth client-side', async () => {
    manager.listLongTermMemoryRecords.mockResolvedValue([
      { memoryRecordId: 'a', content: { text: '{}' }, namespaces: ['users/u1/profile'], createdAt: new Date(0) },
      { memoryRecordId: 'b', content: { text: '{}' }, namespaces: ['users/u1/profile'], createdAt: new Date(0) },
      { memoryRecordId: 'c', content: { text: '{}' }, namespaces: ['users/u2/notes'], createdAt: new Date(0) },
      { memoryRecordId: 'd', content: { text: '{}' }, namespaces: ['other/x'], createdAt: new Date(0) },
    ] as MemoryRecordSummary[])
    const store = makeStore(manager)

    const result = await store.listNamespaces({ prefix: ['users'], maxDepth: 2 })

    expect(result).toEqual([
      ['users', 'u1'],
      ['users', 'u2'],
    ])
  })
})

describe('AgentCoreMemoryStore.batch', () => {
  it('fans out positionally over put/get/search/delete/listNamespaces', async () => {
    manager.createMemoryRecords.mockResolvedValue({ successfulRecords: [], failedRecords: [] })
    manager.getMemoryRecord.mockResolvedValue({
      memoryRecordId: 'g1',
      content: { text: JSON.stringify({ got: true }) },
      namespaces: ['ns'],
      createdAt: new Date(0),
    } as MemoryRecord)
    manager.searchLongTermMemories.mockResolvedValue([
      {
        memoryRecordId: 's1',
        content: { text: '{}' },
        namespaces: ['ns'],
        createdAt: new Date(0),
        score: 0.8,
      } as MemoryRecordSummary,
    ])
    manager.deleteMemoryRecord.mockResolvedValue(undefined)
    manager.listLongTermMemoryRecords.mockResolvedValue([
      {
        memoryRecordId: 'n1',
        content: { text: '{}' },
        namespaces: ['ns/a'],
        createdAt: new Date(0),
      } as MemoryRecordSummary,
    ])
    const store = makeStore(manager)

    const results = await store.batch([
      { namespace: ['ns'], key: 'k', value: { put: true } },
      { namespace: ['ns'], key: 'g1' },
      { namespacePrefix: ['ns'], query: 'q', limit: 3 },
      { namespace: ['ns'], key: 'del', value: null },
      { matchConditions: [{ matchType: 'prefix', path: ['ns'] }], limit: 10, offset: 0 },
    ])

    expect(results[0]).toBeUndefined() // put returns void
    expect((results[1] as unknown as Item | null)?.key).toBe('g1') // get returns Item | null
    expect((results[2] as unknown as SearchItem[])[0]!.key).toBe('s1') // search returns SearchItem[]
    expect(results[3]).toBeUndefined() // delete (put with null value) returns void
    expect(results[4]).toEqual([['ns', 'a']]) // listNamespaces returns string[][]

    expect(manager.createMemoryRecords).toHaveBeenCalledTimes(1)
    expect(manager.deleteMemoryRecord).toHaveBeenCalledWith('del')
  })
})
