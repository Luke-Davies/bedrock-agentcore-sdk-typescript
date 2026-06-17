import { describe, it, expect, beforeEach, vi } from 'vitest'
import { MemorySessionManager, MemorySession, Actor } from '../client.js'

// ============================================================================
// AWS SDK mock
//
// Each command constructor stamps a `_commandName` + `input` (mirroring the
// code-interpreter test). `mockSend` is a per-test reset vi.fn whose default
// implementation returns empty objects; individual tests override it with
// `mockSend.mockImplementation(...)` to script paginated / shaped responses.
// ============================================================================

const mockSend = vi.fn()

vi.mock('@aws-sdk/client-bedrock-agentcore', () => {
  const makeCommand = (name: string) =>
    vi.fn(function (this: Record<string, unknown>, input: unknown) {
      this._commandName = name
      this.input = input
      return this
    })

  return {
    BedrockAgentCoreClient: vi.fn(function (this: Record<string, unknown>, config: unknown) {
      this.config = config
      this.send = mockSend
      return this
    }),
    CreateEventCommand: makeCommand('CreateEventCommand'),
    GetEventCommand: makeCommand('GetEventCommand'),
    DeleteEventCommand: makeCommand('DeleteEventCommand'),
    ListEventsCommand: makeCommand('ListEventsCommand'),
    RetrieveMemoryRecordsCommand: makeCommand('RetrieveMemoryRecordsCommand'),
    ListMemoryRecordsCommand: makeCommand('ListMemoryRecordsCommand'),
    GetMemoryRecordCommand: makeCommand('GetMemoryRecordCommand'),
    DeleteMemoryRecordCommand: makeCommand('DeleteMemoryRecordCommand'),
    BatchCreateMemoryRecordsCommand: makeCommand('BatchCreateMemoryRecordsCommand'),
    BatchDeleteMemoryRecordsCommand: makeCommand('BatchDeleteMemoryRecordsCommand'),
    ListActorsCommand: makeCommand('ListActorsCommand'),
    ListSessionsCommand: makeCommand('ListSessionsCommand'),
  }
})

type Command = { _commandName: string; input: any }

const MEMORY_ID = 'mem-123'

function makeManager(): MemorySessionManager {
  return new MemorySessionManager({ memoryId: MEMORY_ID, region: 'us-east-1' })
}

beforeEach(() => {
  mockSend.mockReset()
  mockSend.mockResolvedValue({})
})

describe('MemorySessionManager', () => {
  describe('constructor', () => {
    it('exposes the memoryId and resolved region', () => {
      const manager = new MemorySessionManager({ memoryId: MEMORY_ID, region: 'eu-west-1' })
      expect(manager.memoryId).toBe(MEMORY_ID)
      expect(manager.region).toBe('eu-west-1')
    })

    it('falls back to AWS_REGION when region omitted', () => {
      const prev = process.env.AWS_REGION
      process.env.AWS_REGION = 'ap-south-1'
      try {
        const manager = new MemorySessionManager({ memoryId: MEMORY_ID })
        expect(manager.region).toBe('ap-south-1')
      } finally {
        if (prev === undefined) {
          delete process.env.AWS_REGION
        } else {
          process.env.AWS_REGION = prev
        }
      }
    })
  })

  describe('addTurns', () => {
    let manager: MemorySessionManager

    beforeEach(() => {
      manager = makeManager()
      mockSend.mockResolvedValue({ event: { eventId: 'ev-1', memoryId: MEMORY_ID } })
    })

    it('builds a conversational + blob payload and returns the created event', async () => {
      const event = await manager.addTurns('actor-1', 'session-1', [
        { type: 'conversational', text: 'Hello', role: 'USER' },
        { type: 'blob', data: { fileData: 'base64' } },
        { type: 'conversational', text: 'Hi there', role: 'ASSISTANT' },
      ])

      expect(event.eventId).toBe('ev-1')

      const command = mockSend.mock.calls[0]![0] as Command
      expect(command._commandName).toBe('CreateEventCommand')
      expect(command.input.memoryId).toBe(MEMORY_ID)
      expect(command.input.actorId).toBe('actor-1')
      expect(command.input.sessionId).toBe('session-1')
      expect(command.input.payload).toEqual([
        { conversational: { content: { text: 'Hello' }, role: 'USER' } },
        { blob: { fileData: 'base64' } },
        { conversational: { content: { text: 'Hi there' }, role: 'ASSISTANT' } },
      ])
    })

    it('defaults eventTimestamp to a Date instance', async () => {
      await manager.addTurns('actor-1', 'session-1', [{ type: 'conversational', text: 'Hi', role: 'USER' }])

      const command = mockSend.mock.calls[0]![0] as Command
      expect(command.input.eventTimestamp).toBeInstanceOf(Date)
    })

    it('passes a provided eventTimestamp Date through unchanged', async () => {
      const ts = new Date('2024-01-02T03:04:05.678Z')
      await manager.addTurns('actor-1', 'session-1', [{ type: 'conversational', text: 'Hi', role: 'USER' }], {
        eventTimestamp: ts,
      })

      const command = mockSend.mock.calls[0]![0] as Command
      expect(command.input.eventTimestamp).toBe(ts)
      expect(command.input.eventTimestamp).toBeInstanceOf(Date)
    })

    it('attaches branch and metadata when provided', async () => {
      await manager.addTurns('actor-1', 'session-1', [{ type: 'conversational', text: 'Hi', role: 'USER' }], {
        branch: { name: 'feature', rootEventId: 'root-1' },
        metadata: { location: { stringValue: 'NYC' } },
      })

      const command = mockSend.mock.calls[0]![0] as Command
      expect(command.input.branch).toEqual({ name: 'feature', rootEventId: 'root-1' })
      expect(command.input.metadata).toEqual({ location: { stringValue: 'NYC' } })
    })

    it('omits rootEventId from the branch when not supplied', async () => {
      await manager.addTurns('actor-1', 'session-1', [{ type: 'conversational', text: 'Hi', role: 'USER' }], {
        branch: { name: 'feature' },
      })

      const command = mockSend.mock.calls[0]![0] as Command
      expect(command.input.branch).toEqual({ name: 'feature' })
    })

    it('throws when no messages are supplied', async () => {
      await expect(manager.addTurns('actor-1', 'session-1', [])).rejects.toThrow('At least one message is required')
    })

    it('throws when the response has no event', async () => {
      mockSend.mockResolvedValue({})
      await expect(
        manager.addTurns('actor-1', 'session-1', [{ type: 'conversational', text: 'Hi', role: 'USER' }])
      ).rejects.toThrow(/did not include an event/)
    })
  })

  describe('forkConversation', () => {
    it('creates an event on a branch rooted at the given event', async () => {
      const manager = makeManager()
      mockSend.mockResolvedValue({ event: { eventId: 'ev-fork' } })

      const event = await manager.forkConversation('actor-1', 'session-1', {
        rootEventId: 'root-99',
        branchName: 'alt',
        messages: [{ type: 'conversational', text: 'branched', role: 'USER' }],
        metadata: { tag: { stringValue: 'x' } },
      })

      expect(event.eventId).toBe('ev-fork')
      const command = mockSend.mock.calls[0]![0] as Command
      expect(command._commandName).toBe('CreateEventCommand')
      expect(command.input.branch).toEqual({ name: 'alt', rootEventId: 'root-99' })
      expect(command.input.metadata).toEqual({ tag: { stringValue: 'x' } })
    })
  })

  describe('listEvents', () => {
    let manager: MemorySessionManager

    beforeEach(() => {
      manager = makeManager()
    })

    it('auto-paginates across nextToken pages', async () => {
      mockSend
        .mockResolvedValueOnce({ events: [{ eventId: 'a' }, { eventId: 'b' }], nextToken: 'page2' })
        .mockResolvedValueOnce({ events: [{ eventId: 'c' }], nextToken: undefined })

      const events = await manager.listEvents('actor-1', 'session-1')

      expect(events.map((e) => e.eventId)).toEqual(['a', 'b', 'c'])
      expect(mockSend).toHaveBeenCalledTimes(2)
      const secondCall = mockSend.mock.calls[1]![0] as Command
      expect(secondCall.input.nextToken).toBe('page2')
    })

    it('caps the results at maxResults', async () => {
      mockSend.mockResolvedValueOnce({
        events: [{ eventId: 'a' }, { eventId: 'b' }, { eventId: 'c' }],
        nextToken: 'more',
      })

      const events = await manager.listEvents('actor-1', 'session-1', { maxResults: 2 })

      expect(events).toHaveLength(2)
      const command = mockSend.mock.calls[0]![0] as Command
      expect(command.input.maxResults).toBe(2)
      expect(command.input.includePayloads).toBe(true)
    })

    it('applies a branch filter for non-main branches', async () => {
      mockSend.mockResolvedValueOnce({ events: [{ eventId: 'a' }], nextToken: undefined })

      await manager.listEvents('actor-1', 'session-1', {
        branchName: 'feature',
        includeParentBranches: true,
      })

      const command = mockSend.mock.calls[0]![0] as Command
      expect(command.input.filter).toEqual({
        branch: { name: 'feature', includeParentBranches: true },
      })
    })

    it('does not apply a branch filter for the main branch', async () => {
      mockSend.mockResolvedValueOnce({ events: [{ eventId: 'a' }], nextToken: undefined })

      await manager.listEvents('actor-1', 'session-1', { branchName: 'main' })

      const command = mockSend.mock.calls[0]![0] as Command
      expect(command.input.filter).toBeUndefined()
    })

    it('applies an event metadata filter', async () => {
      mockSend.mockResolvedValueOnce({ events: [{ eventId: 'a' }], nextToken: undefined })

      const filter = {
        left: { metadataKey: 'location' },
        operator: 'EQUALS_TO',
        right: { metadataValue: { stringValue: 'NYC' } },
      } as any

      await manager.listEvents('actor-1', 'session-1', { eventMetadata: [filter] })

      const command = mockSend.mock.calls[0]![0] as Command
      expect(command.input.filter).toEqual({ eventMetadata: [filter] })
    })

    it('respects includePayload=false', async () => {
      mockSend.mockResolvedValueOnce({ events: [{ eventId: 'a' }], nextToken: undefined })

      await manager.listEvents('actor-1', 'session-1', { includePayload: false })

      const command = mockSend.mock.calls[0]![0] as Command
      expect(command.input.includePayloads).toBe(false)
    })

    it('stops cleanly when a page returns no events', async () => {
      mockSend.mockResolvedValueOnce({ events: [], nextToken: 'ignored' })

      const events = await manager.listEvents('actor-1', 'session-1')

      expect(events).toEqual([])
      expect(mockSend).toHaveBeenCalledTimes(1)
    })
  })

  describe('listBranches', () => {
    it('groups events by branch and synthesizes a main branch', async () => {
      const manager = makeManager()
      const t0 = new Date('2024-01-01T00:00:00Z')
      const t1 = new Date('2024-01-01T01:00:00Z')
      const t2 = new Date('2024-01-01T02:00:00Z')

      mockSend.mockResolvedValueOnce({
        events: [
          { eventId: 'm1', eventTimestamp: t0 },
          { eventId: 'm2', eventTimestamp: t1 },
          { eventId: 'b1', eventTimestamp: t2, branch: { name: 'feature', rootEventId: 'm1' } },
          { eventId: 'b2', eventTimestamp: t2, branch: { name: 'feature', rootEventId: 'm1' } },
        ],
        nextToken: undefined,
      })

      const branches = await manager.listBranches('actor-1', 'session-1')

      expect(branches[0]).toEqual({
        name: 'main',
        rootEventId: undefined,
        firstEventId: 'm1',
        eventCount: 2,
        created: t0,
      })
      expect(branches[1]).toEqual({
        name: 'feature',
        rootEventId: 'm1',
        firstEventId: 'b1',
        eventCount: 2,
        created: t2,
      })
    })

    it('omits the main branch when every event is branched', async () => {
      const manager = makeManager()
      mockSend.mockResolvedValueOnce({
        events: [{ eventId: 'b1', eventTimestamp: new Date(), branch: { name: 'x' } }],
        nextToken: undefined,
      })

      const branches = await manager.listBranches('actor-1', 'session-1')

      expect(branches).toHaveLength(1)
      expect(branches[0]!.name).toBe('x')
    })

    it('paginates all events before grouping', async () => {
      const manager = makeManager()
      mockSend
        .mockResolvedValueOnce({ events: [{ eventId: 'm1', eventTimestamp: new Date() }], nextToken: 'p2' })
        .mockResolvedValueOnce({ events: [{ eventId: 'm2', eventTimestamp: new Date() }], nextToken: undefined })

      const branches = await manager.listBranches('actor-1', 'session-1')

      expect(mockSend).toHaveBeenCalledTimes(2)
      expect(branches[0]!.eventCount).toBe(2)
    })
  })

  describe('getLastKTurns', () => {
    let manager: MemorySessionManager

    beforeEach(() => {
      manager = makeManager()
    })

    const conv = (text: string, role: string) => ({
      conversational: { content: { text }, role },
    })

    it('groups conversational payloads into USER-delimited turns', async () => {
      mockSend.mockResolvedValueOnce({
        events: [
          { payload: [conv('q1', 'USER'), conv('a1', 'ASSISTANT')] },
          { payload: [conv('q2', 'USER'), conv('a2', 'ASSISTANT')] },
        ],
        nextToken: undefined,
      })

      const turns = await manager.getLastKTurns('actor-1', 'session-1')

      expect(turns).toHaveLength(2)
      expect(turns[0]).toEqual([
        { role: 'USER', content: { text: 'q1' } },
        { role: 'ASSISTANT', content: { text: 'a1' } },
      ])
      expect(turns[1]![0]!.content).toEqual({ text: 'q2' })
    })

    it('caps the number of turns at k', async () => {
      mockSend.mockResolvedValueOnce({
        events: [
          { payload: [conv('q1', 'USER')] },
          { payload: [conv('q2', 'USER')] },
          { payload: [conv('q3', 'USER')] },
        ],
        nextToken: undefined,
      })

      const turns = await manager.getLastKTurns('actor-1', 'session-1', { k: 2 })

      expect(turns).toHaveLength(2)
    })

    it('accumulates turns across multiple pages until k is reached', async () => {
      mockSend
        .mockResolvedValueOnce({
          events: [{ payload: [conv('q1', 'USER'), conv('a1', 'ASSISTANT')] }],
          nextToken: 'p2',
        })
        .mockResolvedValueOnce({
          events: [{ payload: [conv('q2', 'USER'), conv('a2', 'ASSISTANT')] }],
          nextToken: 'p3',
        })
        .mockResolvedValueOnce({ events: [{ payload: [conv('q3', 'USER')] }], nextToken: undefined })

      const turns = await manager.getLastKTurns('actor-1', 'session-1', { k: 3 })

      expect(turns).toHaveLength(3)
      expect(mockSend).toHaveBeenCalledTimes(3)
    })

    it('honours maxResults by limiting the number of events fetched', async () => {
      mockSend.mockResolvedValue({ events: [{ payload: [conv('q', 'USER')] }], nextToken: 'always-more' })

      const turns = await manager.getLastKTurns('actor-1', 'session-1', { k: 10, maxResults: 2 })

      // Each page returns 1 event; maxResults=2 allows at most 2 pages.
      expect(mockSend).toHaveBeenCalledTimes(2)
      expect(turns.length).toBeLessThanOrEqual(2)
      const firstCall = mockSend.mock.calls[0]![0] as Command
      expect(firstCall.input.maxResults).toBe(2)
    })

    it('applies a branch filter for non-main branches', async () => {
      mockSend.mockResolvedValueOnce({ events: [{ payload: [conv('q', 'USER')] }], nextToken: undefined })

      await manager.getLastKTurns('actor-1', 'session-1', { branchName: 'feature', includeParentBranches: true })

      const command = mockSend.mock.calls[0]![0] as Command
      expect(command.input.filter).toEqual({
        branch: { name: 'feature', includeParentBranches: true },
      })
    })

    it('returns an empty list when there are no events', async () => {
      mockSend.mockResolvedValueOnce({ events: [], nextToken: undefined })

      const turns = await manager.getLastKTurns('actor-1', 'session-1')

      expect(turns).toEqual([])
    })
  })

  describe('getEvent / deleteEvent', () => {
    it('retrieves an event by id', async () => {
      const manager = makeManager()
      mockSend.mockResolvedValueOnce({ event: { eventId: 'ev-1' } })

      const event = await manager.getEvent('actor-1', 'session-1', 'ev-1')

      expect(event.eventId).toBe('ev-1')
      const command = mockSend.mock.calls[0]![0] as Command
      expect(command._commandName).toBe('GetEventCommand')
      expect(command.input.eventId).toBe('ev-1')
    })

    it('throws when getEvent returns no event', async () => {
      const manager = makeManager()
      mockSend.mockResolvedValueOnce({})
      await expect(manager.getEvent('a', 's', 'ev-1')).rejects.toThrow(/did not include an event/)
    })

    it('deletes an event by id', async () => {
      const manager = makeManager()
      mockSend.mockResolvedValueOnce({})

      await manager.deleteEvent('actor-1', 'session-1', 'ev-1')

      const command = mockSend.mock.calls[0]![0] as Command
      expect(command._commandName).toBe('DeleteEventCommand')
      expect(command.input.eventId).toBe('ev-1')
    })
  })

  describe('searchLongTermMemories', () => {
    let manager: MemorySessionManager

    beforeEach(() => {
      manager = makeManager()
    })

    it('builds searchCriteria with defaults and the namespace param', async () => {
      mockSend.mockResolvedValueOnce({ memoryRecordSummaries: [{ memoryRecordId: 'r1' }] })

      const records = await manager.searchLongTermMemories('what did we discuss?', {
        namespace: 'support/facts/session-1/',
      })

      expect(records.map((r) => r.memoryRecordId)).toEqual(['r1'])
      const command = mockSend.mock.calls[0]![0] as Command
      expect(command._commandName).toBe('RetrieveMemoryRecordsCommand')
      expect(command.input.searchCriteria).toEqual({ searchQuery: 'what did we discuss?', topK: 3 })
      expect(command.input.maxResults).toBe(20)
      expect(command.input.namespace).toBe('support/facts/session-1/')
      expect(command.input.namespacePath).toBeUndefined()
    })

    it('includes strategyId and metadataFilters when supplied', async () => {
      mockSend.mockResolvedValueOnce({ memoryRecordSummaries: [] })
      const filter = {
        left: { metadataKey: 'priority' },
        operator: 'GREATER_THAN',
        right: { metadataValue: { numberValue: 3 } },
      }

      await manager.searchLongTermMemories('q', {
        namespacePath: 'team/notes/',
        topK: 7,
        strategyId: 'strat-1',
        maxResults: 50,
        metadataFilters: [filter as any],
      })

      const command = mockSend.mock.calls[0]![0] as Command
      expect(command.input.searchCriteria.topK).toBe(7)
      expect(command.input.searchCriteria.memoryStrategyId).toBe('strat-1')
      expect(command.input.searchCriteria.metadataFilters).toEqual([filter])
      expect(command.input.namespacePath).toBe('team/notes/')
      expect(command.input.namespace).toBeUndefined()
    })

    it('throws when more than 5 metadata filters are supplied', async () => {
      const filters = Array.from({ length: 6 }, () => ({}) as any)
      await expect(manager.searchLongTermMemories('q', { namespace: 'ns/', metadataFilters: filters })).rejects.toThrow(
        /maximum of 5/
      )
    })

    it('enforces the namespace XOR (rejects both namespace and namespacePath)', async () => {
      await expect(manager.searchLongTermMemories('q', { namespace: 'a/', namespacePath: 'b/' })).rejects.toThrow(
        /mutually exclusive/
      )
    })

    it('enforces the namespace XOR (rejects neither)', async () => {
      await expect(manager.searchLongTermMemories('q')).rejects.toThrow(/At least one of/)
    })
  })

  describe('listLongTermMemoryRecords', () => {
    let manager: MemorySessionManager

    beforeEach(() => {
      manager = makeManager()
    })

    it('paginates and reads the memoryRecordSummaries key', async () => {
      mockSend
        .mockResolvedValueOnce({ memoryRecordSummaries: [{ memoryRecordId: 'r1' }], nextToken: 'p2' })
        .mockResolvedValueOnce({ memoryRecordSummaries: [{ memoryRecordId: 'r2' }], nextToken: undefined })

      const records = await manager.listLongTermMemoryRecords({ namespace: 'ns/', maxResults: 10 })

      expect(records.map((r) => r.memoryRecordId)).toEqual(['r1', 'r2'])
      expect(mockSend).toHaveBeenCalledTimes(2)
    })

    it('tolerates the memoryRecords response key', async () => {
      mockSend.mockResolvedValueOnce({
        memoryRecords: [{ memoryRecordId: 'r1' }],
        nextToken: undefined,
      })

      const records = await manager.listLongTermMemoryRecords({ namespace: 'ns/' })

      expect(records.map((r) => r.memoryRecordId)).toEqual(['r1'])
    })

    it('passes strategyId through as the memoryStrategyId input', async () => {
      mockSend.mockResolvedValueOnce({ memoryRecordSummaries: [], nextToken: undefined })

      await manager.listLongTermMemoryRecords({ namespace: 'ns/', strategyId: 'strat-9' })

      const command = mockSend.mock.calls[0]![0] as Command
      expect(command.input.memoryStrategyId).toBe('strat-9')
      expect(command.input.namespace).toBe('ns/')
    })

    it('caps the records at maxResults', async () => {
      mockSend.mockResolvedValueOnce({
        memoryRecordSummaries: [{ memoryRecordId: 'r1' }, { memoryRecordId: 'r2' }, { memoryRecordId: 'r3' }],
        nextToken: 'more',
      })

      const records = await manager.listLongTermMemoryRecords({ namespace: 'ns/', maxResults: 2 })

      expect(records).toHaveLength(2)
    })
  })

  describe('getMemoryRecord / deleteMemoryRecord', () => {
    it('retrieves a record by id', async () => {
      const manager = makeManager()
      mockSend.mockResolvedValueOnce({ memoryRecord: { memoryRecordId: 'r1' } })

      const record = await manager.getMemoryRecord('r1')

      expect(record.memoryRecordId).toBe('r1')
      const command = mockSend.mock.calls[0]![0] as Command
      expect(command._commandName).toBe('GetMemoryRecordCommand')
      expect(command.input.memoryRecordId).toBe('r1')
    })

    it('throws when getMemoryRecord returns nothing', async () => {
      const manager = makeManager()
      mockSend.mockResolvedValueOnce({})
      await expect(manager.getMemoryRecord('r1')).rejects.toThrow(/did not include a memory record/)
    })

    it('deletes a record by id', async () => {
      const manager = makeManager()
      mockSend.mockResolvedValueOnce({})

      await manager.deleteMemoryRecord('r1')

      const command = mockSend.mock.calls[0]![0] as Command
      expect(command._commandName).toBe('DeleteMemoryRecordCommand')
      expect(command.input.memoryRecordId).toBe('r1')
    })
  })

  describe('createMemoryRecords', () => {
    it('maps inputs to MemoryRecordCreateInput and returns successful/failed records', async () => {
      const manager = makeManager()
      mockSend.mockResolvedValueOnce({
        successfulRecords: [{ memoryRecordId: 'r1', status: 'SUCCEEDED', requestIdentifier: 'req-1' }],
        failedRecords: [],
      })

      const ts = new Date('2026-03-03T00:00:00Z')
      const result = await manager.createMemoryRecords([
        {
          requestIdentifier: 'req-1',
          namespaces: ['support/u1'],
          content: { text: 'remembered fact' },
          timestamp: ts,
          memoryStrategyId: 'strat-1',
          metadata: { topic: { stringValue: 'billing' } },
        },
      ])

      expect(result.successfulRecords).toHaveLength(1)
      expect(result.failedRecords).toHaveLength(0)

      const command = mockSend.mock.calls[0]![0] as Command
      expect(command._commandName).toBe('BatchCreateMemoryRecordsCommand')
      expect(command.input.memoryId).toBe(MEMORY_ID)
      expect(command.input.records).toEqual([
        {
          requestIdentifier: 'req-1',
          namespaces: ['support/u1'],
          content: { text: 'remembered fact' },
          timestamp: ts,
          memoryStrategyId: 'strat-1',
          metadata: { topic: { stringValue: 'billing' } },
        },
      ])
    })

    it('generates a requestIdentifier and timestamp when omitted', async () => {
      const manager = makeManager()
      mockSend.mockResolvedValueOnce({ successfulRecords: [], failedRecords: [] })

      await manager.createMemoryRecords([{ namespaces: ['ns'], content: { text: 't' } }])

      const command = mockSend.mock.calls[0]![0] as Command
      const record = command.input.records[0]
      expect(typeof record.requestIdentifier).toBe('string')
      expect(record.requestIdentifier.length).toBeGreaterThan(0)
      expect(record.timestamp).toBeInstanceOf(Date)
      expect(record.memoryStrategyId).toBeUndefined()
      expect(record.metadata).toBeUndefined()
    })

    it('forwards a clientToken when provided', async () => {
      const manager = makeManager()
      mockSend.mockResolvedValueOnce({ successfulRecords: [], failedRecords: [] })

      await manager.createMemoryRecords([{ namespaces: ['ns'], content: { text: 't' } }], {
        clientToken: 'tok-1',
      })

      const command = mockSend.mock.calls[0]![0] as Command
      expect(command.input.clientToken).toBe('tok-1')
    })

    it('throws when records is empty', async () => {
      const manager = makeManager()
      await expect(manager.createMemoryRecords([])).rejects.toThrow(/At least one record/)
      expect(mockSend).not.toHaveBeenCalled()
    })

    it('tolerates a response missing successful/failed arrays', async () => {
      const manager = makeManager()
      mockSend.mockResolvedValueOnce({})

      const result = await manager.createMemoryRecords([{ namespaces: ['ns'], content: { text: 't' } }])
      expect(result).toEqual({ successfulRecords: [], failedRecords: [] })
    })
  })

  describe('deleteAllLongTermMemoriesInNamespace', () => {
    it('chunks deletions into batches of 100', async () => {
      const manager = makeManager()
      const records = Array.from({ length: 250 }, (_, i) => ({ memoryRecordId: `r${i}` }))

      // First call: listLongTermMemoryRecords returns all 250 in one page.
      // Subsequent calls: batch deletions.
      mockSend.mockImplementation((command: Command) => {
        if (command._commandName === 'ListMemoryRecordsCommand') {
          return Promise.resolve({ memoryRecordSummaries: records, nextToken: undefined })
        }
        if (command._commandName === 'BatchDeleteMemoryRecordsCommand') {
          return Promise.resolve({
            successfulRecords: command.input.records.map((r: { memoryRecordId: string }) => r),
            failedRecords: [],
          })
        }
        return Promise.resolve({})
      })

      const result = await manager.deleteAllLongTermMemoriesInNamespace('ns/')

      const batchCalls = mockSend.mock.calls
        .map((c) => c[0] as Command)
        .filter((c) => c._commandName === 'BatchDeleteMemoryRecordsCommand')

      expect(batchCalls).toHaveLength(3)
      expect(batchCalls[0]!.input.records).toHaveLength(100)
      expect(batchCalls[1]!.input.records).toHaveLength(100)
      expect(batchCalls[2]!.input.records).toHaveLength(50)
      expect(result.successfulRecords).toHaveLength(250)
      expect(result.failedRecords).toHaveLength(0)
    })

    it('returns empty results without deleting when there are no records', async () => {
      const manager = makeManager()
      mockSend.mockImplementation((command: Command) => {
        if (command._commandName === 'ListMemoryRecordsCommand') {
          return Promise.resolve({ memoryRecordSummaries: [], nextToken: undefined })
        }
        return Promise.resolve({})
      })

      const result = await manager.deleteAllLongTermMemoriesInNamespace('ns/')

      expect(result).toEqual({ successfulRecords: [], failedRecords: [] })
      const batchCalls = mockSend.mock.calls
        .map((c) => c[0] as Command)
        .filter((c) => c._commandName === 'BatchDeleteMemoryRecordsCommand')
      expect(batchCalls).toHaveLength(0)
    })
  })

  describe('processTurnWithLlm', () => {
    let manager: MemorySessionManager

    beforeEach(() => {
      manager = makeManager()
    })

    // Scripts mockSend so RetrieveMemoryRecords returns `records` and
    // CreateEvent returns a stored event; everything else returns {}.
    function scriptRetrievalAndCreate(records: Array<Record<string, unknown>>): void {
      mockSend.mockImplementation((command: Command) => {
        if (command._commandName === 'RetrieveMemoryRecordsCommand') {
          return Promise.resolve({ memoryRecordSummaries: records })
        }
        if (command._commandName === 'CreateEventCommand') {
          return Promise.resolve({ event: { eventId: 'ev-1', memoryId: MEMORY_ID } })
        }
        return Promise.resolve({})
      })
    }

    it('retrieves per namespace with template substitution', async () => {
      scriptRetrievalAndCreate([{ memoryRecordId: 'r1', score: 0.9 }])

      await manager.processTurnWithLlm('actor-1', 'session-1', 'hello', {
        retrievalConfig: {
          'support/{actorId}/{sessionId}/{strategyId}/{memoryStrategyId}': { strategyId: 'strat-7' },
        },
        llmCallback: () => 'hi there',
      })

      const retrieveCall = mockSend.mock.calls
        .map((c) => c[0] as Command)
        .find((c) => c._commandName === 'RetrieveMemoryRecordsCommand')!
      expect(retrieveCall.input.namespace).toBe('support/actor-1/session-1/strat-7/strat-7')
      expect(retrieveCall.input.searchCriteria.memoryStrategyId).toBe('strat-7')
    })

    it('substitutes an empty string for strategy placeholders when strategyId is absent', async () => {
      scriptRetrievalAndCreate([])

      await manager.processTurnWithLlm('actor-1', 'session-1', 'hello', {
        retrievalConfig: { 'facts/{actorId}/{strategyId}/{memoryStrategyId}': {} },
        llmCallback: () => 'ok',
      })

      const retrieveCall = mockSend.mock.calls
        .map((c) => c[0] as Command)
        .find((c) => c._commandName === 'RetrieveMemoryRecordsCommand')!
      expect(retrieveCall.input.namespace).toBe('facts/actor-1//')
      expect(retrieveCall.input.searchCriteria.memoryStrategyId).toBeUndefined()
    })

    it('prepends retrievalQuery to userInput when provided', async () => {
      scriptRetrievalAndCreate([])

      await manager.processTurnWithLlm('actor-1', 'session-1', 'user message', {
        retrievalConfig: { 'ns/{actorId}/': { retrievalQuery: 'custom query' } },
        llmCallback: () => 'ok',
      })

      const retrieveCall = mockSend.mock.calls
        .map((c) => c[0] as Command)
        .find((c) => c._commandName === 'RetrieveMemoryRecordsCommand')!
      expect(retrieveCall.input.searchCriteria.searchQuery).toBe('custom query user message')
    })

    it('searches with the bare userInput when no retrievalQuery is set', async () => {
      scriptRetrievalAndCreate([])

      await manager.processTurnWithLlm('actor-1', 'session-1', 'user message', {
        retrievalConfig: { 'ns/{actorId}/': {} },
        llmCallback: () => 'ok',
      })

      const retrieveCall = mockSend.mock.calls
        .map((c) => c[0] as Command)
        .find((c) => c._commandName === 'RetrieveMemoryRecordsCommand')!
      expect(retrieveCall.input.searchCriteria.searchQuery).toBe('user message')
    })

    it('passes the default topK of 10 to the search command', async () => {
      scriptRetrievalAndCreate([])

      await manager.processTurnWithLlm('actor-1', 'session-1', 'hello', {
        retrievalConfig: { 'ns/{actorId}/': {} },
        llmCallback: () => 'ok',
      })

      const retrieveCall = mockSend.mock.calls
        .map((c) => c[0] as Command)
        .find((c) => c._commandName === 'RetrieveMemoryRecordsCommand')!
      expect(retrieveCall.input.searchCriteria.topK).toBe(10)
    })

    it('drops records below a positive relevance threshold', async () => {
      scriptRetrievalAndCreate([
        { memoryRecordId: 'low', score: 0.1 },
        { memoryRecordId: 'high', score: 0.5 },
      ])

      const result = await manager.processTurnWithLlm('actor-1', 'session-1', 'hello', {
        retrievalConfig: { 'ns/{actorId}/': { relevanceScore: 0.3 } },
        llmCallback: () => 'ok',
      })

      expect(result.memories.map((m) => m.memoryRecordId)).toEqual(['high'])
    })

    it('retains a record with a missing score when a positive threshold is set', async () => {
      // A missing score defaults to the threshold itself, so it passes (matching
      // the Python core's `record.get("relevanceScore", config.relevance_score)`).
      scriptRetrievalAndCreate([
        { memoryRecordId: 'low', score: 0.1 },
        { memoryRecordId: 'high', score: 0.5 },
        { memoryRecordId: 'noscore' },
      ])

      const result = await manager.processTurnWithLlm('actor-1', 'session-1', 'hello', {
        retrievalConfig: { 'ns/{actorId}/': { relevanceScore: 0.3 } },
        llmCallback: () => 'ok',
      })

      expect(result.memories.map((m) => m.memoryRecordId)).toEqual(['high', 'noscore'])
    })

    it('applies no relevance filtering by default (threshold 0.0)', async () => {
      scriptRetrievalAndCreate([
        { memoryRecordId: 'low', score: 0.1 },
        { memoryRecordId: 'high', score: 0.5 },
        { memoryRecordId: 'noscore' },
      ])

      const result = await manager.processTurnWithLlm('actor-1', 'session-1', 'hello', {
        retrievalConfig: { 'ns/{actorId}/': {} },
        llmCallback: () => 'ok',
      })

      expect(result.memories.map((m) => m.memoryRecordId)).toEqual(['low', 'high', 'noscore'])
    })

    it('disables relevance filtering when relevanceScore is 0', async () => {
      scriptRetrievalAndCreate([{ memoryRecordId: 'low', score: 0.01 }, { memoryRecordId: 'noscore' }])

      const result = await manager.processTurnWithLlm('actor-1', 'session-1', 'hello', {
        retrievalConfig: { 'ns/{actorId}/': { relevanceScore: 0 } },
        llmCallback: () => 'ok',
      })

      expect(result.memories.map((m) => m.memoryRecordId)).toEqual(['low', 'noscore'])
    })

    it('throws when the llmCallback returns a non-string value', async () => {
      scriptRetrievalAndCreate([])

      await expect(
        manager.processTurnWithLlm('actor-1', 'session-1', 'hello', {
          retrievalConfig: { 'ns/{actorId}/': {} },
          // Force a non-string return through the typed boundary.
          llmCallback: (() => 42) as unknown as () => string,
        })
      ).rejects.toThrow(/llmCallback must return a string/)
    })

    it('passes (userInput, memories) to the callback and stores its response', async () => {
      scriptRetrievalAndCreate([{ memoryRecordId: 'r1', score: 0.9 }])
      const callback = vi.fn(async () => 'assistant reply')

      const result = await manager.processTurnWithLlm('actor-1', 'session-1', 'user question', {
        retrievalConfig: { 'ns/{actorId}/': {} },
        llmCallback: callback,
      })

      expect(callback).toHaveBeenCalledWith('user question', [{ memoryRecordId: 'r1', score: 0.9 }])
      expect(result.response).toBe('assistant reply')

      const createCall = mockSend.mock.calls
        .map((c) => c[0] as Command)
        .find((c) => c._commandName === 'CreateEventCommand')!
      expect(createCall.input.payload).toEqual([
        { conversational: { content: { text: 'user question' }, role: 'USER' } },
        { conversational: { content: { text: 'assistant reply' }, role: 'ASSISTANT' } },
      ])
    })

    it('supports a synchronous callback', async () => {
      scriptRetrievalAndCreate([])

      const result = await manager.processTurnWithLlm('actor-1', 'session-1', 'hi', {
        retrievalConfig: { 'ns/{actorId}/': {} },
        llmCallback: (input) => `echo: ${input}`,
      })

      expect(result.response).toBe('echo: hi')
    })

    it('forwards eventTimestamp and metadata to the stored event', async () => {
      scriptRetrievalAndCreate([])
      const ts = new Date('2024-05-06T07:08:09.000Z')

      await manager.processTurnWithLlm('actor-1', 'session-1', 'hi', {
        retrievalConfig: {},
        llmCallback: () => 'ok',
        eventTimestamp: ts,
        metadata: { tag: { stringValue: 'x' } },
      })

      const createCall = mockSend.mock.calls
        .map((c) => c[0] as Command)
        .find((c) => c._commandName === 'CreateEventCommand')!
      expect(createCall.input.eventTimestamp).toBe(ts)
      expect(createCall.input.metadata).toEqual({ tag: { stringValue: 'x' } })
    })

    it('returns { memories, response, event } with the stored CreateEvent event', async () => {
      scriptRetrievalAndCreate([{ memoryRecordId: 'r1', score: 0.9 }])

      const result = await manager.processTurnWithLlm('actor-1', 'session-1', 'hello', {
        retrievalConfig: { 'ns/{actorId}/': {} },
        llmCallback: () => 'reply',
      })

      expect(result.memories.map((m) => m.memoryRecordId)).toEqual(['r1'])
      expect(result.response).toBe('reply')
      expect(result.event.eventId).toBe('ev-1')
    })

    it('skips retrieval but still stores the turn with an empty retrievalConfig', async () => {
      mockSend.mockImplementation((command: Command) => {
        if (command._commandName === 'CreateEventCommand') {
          return Promise.resolve({ event: { eventId: 'ev-1' } })
        }
        return Promise.resolve({})
      })

      const result = await manager.processTurnWithLlm('actor-1', 'session-1', 'hi', {
        retrievalConfig: {},
        llmCallback: () => 'ok',
      })

      const retrieveCalls = mockSend.mock.calls
        .map((c) => c[0] as Command)
        .filter((c) => c._commandName === 'RetrieveMemoryRecordsCommand')
      expect(retrieveCalls).toHaveLength(0)
      expect(result.memories).toEqual([])
      expect(result.event.eventId).toBe('ev-1')

      const createCall = mockSend.mock.calls
        .map((c) => c[0] as Command)
        .find((c) => c._commandName === 'CreateEventCommand')!
      expect(createCall.input.payload).toEqual([
        { conversational: { content: { text: 'hi' }, role: 'USER' } },
        { conversational: { content: { text: 'ok' }, role: 'ASSISTANT' } },
      ])
    })

    it('defaults to no retrieval when retrievalConfig is omitted', async () => {
      mockSend.mockImplementation((command: Command) => {
        if (command._commandName === 'CreateEventCommand') {
          return Promise.resolve({ event: { eventId: 'ev-1' } })
        }
        return Promise.resolve({})
      })

      const result = await manager.processTurnWithLlm('actor-1', 'session-1', 'hi', {
        llmCallback: () => 'ok',
      })

      const retrieveCalls = mockSend.mock.calls
        .map((c) => c[0] as Command)
        .filter((c) => c._commandName === 'RetrieveMemoryRecordsCommand')
      expect(retrieveCalls).toHaveLength(0)
      expect(result.memories).toEqual([])
    })
  })

  describe('listActors', () => {
    it('paginates all actor summaries', async () => {
      const manager = makeManager()
      mockSend
        .mockResolvedValueOnce({ actorSummaries: [{ actorId: 'a1' }], nextToken: 'p2' })
        .mockResolvedValueOnce({ actorSummaries: [{ actorId: 'a2' }], nextToken: undefined })

      const actors = await manager.listActors()

      expect(actors.map((a) => a.actorId)).toEqual(['a1', 'a2'])
      expect(mockSend).toHaveBeenCalledTimes(2)
      const command = mockSend.mock.calls[0]![0] as Command
      expect(command._commandName).toBe('ListActorsCommand')
      expect(command.input.memoryId).toBe(MEMORY_ID)
    })
  })

  describe('listActorSessions', () => {
    it('paginates all session summaries', async () => {
      const manager = makeManager()
      mockSend
        .mockResolvedValueOnce({ sessionSummaries: [{ sessionId: 's1', actorId: 'a1' }], nextToken: 'p2' })
        .mockResolvedValueOnce({ sessionSummaries: [{ sessionId: 's2', actorId: 'a1' }], nextToken: undefined })

      const sessions = await manager.listActorSessions('a1')

      expect(sessions.map((s) => s.sessionId)).toEqual(['s1', 's2'])
      const command = mockSend.mock.calls[0]![0] as Command
      expect(command._commandName).toBe('ListSessionsCommand')
      expect(command.input.actorId).toBe('a1')
    })
  })

  describe('createMemorySession', () => {
    it('returns a session handle without any network call', () => {
      const manager = makeManager()
      const session = manager.createMemorySession('actor-1', 'session-1')

      expect(session).toBeInstanceOf(MemorySession)
      expect(session.actorId).toBe('actor-1')
      expect(session.sessionId).toBe('session-1')
      expect(session.memoryId).toBe(MEMORY_ID)
      expect(mockSend).not.toHaveBeenCalled()
    })

    it('generates a session id when omitted', () => {
      const manager = makeManager()
      const session = manager.createMemorySession('actor-1')

      expect(typeof session.sessionId).toBe('string')
      expect(session.sessionId.length).toBeGreaterThan(0)
    })
  })
})

describe('MemorySession delegation', () => {
  let manager: MemorySessionManager
  let session: MemorySession

  beforeEach(() => {
    manager = makeManager()
    session = manager.createMemorySession('actor-1', 'session-1')
  })

  it('delegates addTurns with the bound actor/session', async () => {
    const spy = vi.spyOn(manager, 'addTurns').mockResolvedValue({} as never)
    const messages = [{ type: 'conversational' as const, text: 'hi', role: 'USER' as const }]

    await session.addTurns(messages)

    expect(spy).toHaveBeenCalledWith('actor-1', 'session-1', messages, undefined)
  })

  it('delegates forkConversation', async () => {
    const spy = vi.spyOn(manager, 'forkConversation').mockResolvedValue({} as never)
    const opts = { rootEventId: 'r', branchName: 'b', messages: [] }

    await session.forkConversation(opts)

    expect(spy).toHaveBeenCalledWith('actor-1', 'session-1', opts)
  })

  it('delegates listEvents', async () => {
    const spy = vi.spyOn(manager, 'listEvents').mockResolvedValue([])
    await session.listEvents({ maxResults: 5 })
    expect(spy).toHaveBeenCalledWith('actor-1', 'session-1', { maxResults: 5 })
  })

  it('delegates listBranches', async () => {
    const spy = vi.spyOn(manager, 'listBranches').mockResolvedValue([])
    await session.listBranches()
    expect(spy).toHaveBeenCalledWith('actor-1', 'session-1')
  })

  it('delegates getLastKTurns', async () => {
    const spy = vi.spyOn(manager, 'getLastKTurns').mockResolvedValue([])
    await session.getLastKTurns({ k: 2 })
    expect(spy).toHaveBeenCalledWith('actor-1', 'session-1', { k: 2 })
  })

  it('delegates getEvent and deleteEvent', async () => {
    const getSpy = vi.spyOn(manager, 'getEvent').mockResolvedValue({} as never)
    const delSpy = vi.spyOn(manager, 'deleteEvent').mockResolvedValue()

    await session.getEvent('ev-1')
    await session.deleteEvent('ev-1')

    expect(getSpy).toHaveBeenCalledWith('actor-1', 'session-1', 'ev-1')
    expect(delSpy).toHaveBeenCalledWith('actor-1', 'session-1', 'ev-1')
  })

  it('delegates the long-term-memory operations', async () => {
    const searchSpy = vi.spyOn(manager, 'searchLongTermMemories').mockResolvedValue([])
    const listSpy = vi.spyOn(manager, 'listLongTermMemoryRecords').mockResolvedValue([])
    const getSpy = vi.spyOn(manager, 'getMemoryRecord').mockResolvedValue({} as never)
    const delSpy = vi.spyOn(manager, 'deleteMemoryRecord').mockResolvedValue()

    await session.searchLongTermMemories('q', { namespace: 'ns/' })
    await session.listLongTermMemoryRecords({ namespace: 'ns/' })
    await session.getMemoryRecord('r1')
    await session.deleteMemoryRecord('r1')

    expect(searchSpy).toHaveBeenCalledWith('q', { namespace: 'ns/' })
    expect(listSpy).toHaveBeenCalledWith({ namespace: 'ns/' })
    expect(getSpy).toHaveBeenCalledWith('r1')
    expect(delSpy).toHaveBeenCalledWith('r1')
  })

  it('delegates processTurnWithLlm with the bound actor/session', async () => {
    const spy = vi.spyOn(manager, 'processTurnWithLlm').mockResolvedValue({} as never)
    const options = { retrievalConfig: {}, llmCallback: () => 'ok' }

    await session.processTurnWithLlm('hello', options)

    expect(spy).toHaveBeenCalledWith('actor-1', 'session-1', 'hello', options)
  })

  it('returns an Actor bound to the session actor', () => {
    const actor = session.getActor()
    expect(actor).toBeInstanceOf(Actor)
    expect(actor.actorId).toBe('actor-1')
  })
})

describe('Actor delegation', () => {
  it('delegates listSessions to the manager', async () => {
    const manager = makeManager()
    const actor = new Actor(manager, 'actor-1')
    const spy = vi.spyOn(manager, 'listActorSessions').mockResolvedValue([])

    await actor.listSessions()

    expect(spy).toHaveBeenCalledWith('actor-1')
  })
})
