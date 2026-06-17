import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  ERROR,
  WRITES_IDX_MAP,
  uuid6,
  type Checkpoint,
  type CheckpointMetadata,
  type PendingWrite,
  type SerializerProtocol,
} from '@langchain/langgraph-checkpoint'
import type { RunnableConfig } from '@langchain/core/runnables'
import { AgentCoreMemorySaver } from '../saver.js'
import type { MemorySessionManager, AddTurnsOptions } from '../../../client.js'
import type { Event, InputMessage } from '../../../types.js'

// ---------------------------------------------------------------------------
// In-memory fake MemorySessionManager backing addTurns/listEvents/deleteEvent
// so saver round-trips actually exercise real storage semantics.
// ---------------------------------------------------------------------------

interface StoredEvent extends Event {
  // narrow the optionals we always populate
  eventId: string
  sessionId: string
  actorId: string
  eventTimestamp: Date
}

class FakeManager {
  /** session id -> ordered events as the service would return them. */
  readonly sessions = new Map<string, StoredEvent[]>()
  private _seq = 0

  addTurns = vi.fn(
    async (actorId: string, sessionId: string, messages: InputMessage[], options?: AddTurnsOptions): Promise<Event> => {
      if (messages.length === 0) {
        throw new Error('At least one message is required')
      }
      const payload = messages.map((message) => {
        if (message.type === 'conversational') {
          return { conversational: { content: { text: message.text }, role: message.role } }
        }
        return { blob: message.data }
      })
      this._seq += 1
      const event: StoredEvent = {
        memoryId: 'mem-test',
        actorId,
        sessionId,
        eventId: `evt-${String(this._seq).padStart(6, '0')}`,
        eventTimestamp: options?.eventTimestamp ?? new Date(),
        payload: payload as Event['payload'],
        ...(options?.metadata ? { metadata: options.metadata } : {}),
      }
      const list = this.sessions.get(sessionId) ?? []
      list.push(event)
      this.sessions.set(sessionId, list)
      return event
    }
  )

  listEvents = vi.fn(async (_actorId: string, sessionId: string): Promise<Event[]> => {
    // Return a copy so callers cannot mutate internal state.
    return (this.sessions.get(sessionId) ?? []).map((e) => ({ ...e }))
  })

  deleteEvent = vi.fn(async (_actorId: string, sessionId: string, eventId: string): Promise<void> => {
    const list = this.sessions.get(sessionId) ?? []
    this.sessions.set(
      sessionId,
      list.filter((e) => e.eventId !== eventId)
    )
  })

  asManager(): MemorySessionManager {
    return this as unknown as MemorySessionManager
  }
}

// A spy serializer that wraps the real default-equivalent JSON behavior but lets
// us assert dumpsTyped/loadsTyped are actually used (i.e. no raw JSON shortcut).
class SpySerde implements SerializerProtocol {
  dumpsTyped = vi.fn(async (data: unknown): Promise<[string, Uint8Array]> => {
    const json = JSON.stringify(data)
    return ['json', new TextEncoder().encode(json)]
  })

  loadsTyped = vi.fn(async (type: string, data: Uint8Array | string): Promise<unknown> => {
    const text = typeof data === 'string' ? data : new TextDecoder().decode(data)
    if (type !== 'json') {
      throw new Error(`unexpected serde type ${type}`)
    }
    return JSON.parse(text)
  })
}

const ACTOR = 'actor-1'
const THREAD = 'thread-1'

function makeCheckpoint(overrides?: Partial<Checkpoint>): Checkpoint {
  return {
    v: 4,
    id: uuid6(-1),
    ts: new Date().toISOString(),
    channel_values: { messages: ['hello'], counter: 1 },
    channel_versions: { messages: 2, counter: 1 },
    versions_seen: { agent: { messages: 1 } },
    ...overrides,
  }
}

function makeMetadata(overrides?: Partial<CheckpointMetadata>): CheckpointMetadata {
  return { source: 'loop', step: 1, parents: {}, ...overrides }
}

function config(checkpointId?: string, checkpointNs = ''): RunnableConfig {
  const configurable: Record<string, unknown> = { thread_id: THREAD, checkpoint_ns: checkpointNs }
  if (checkpointId !== undefined) {
    configurable['checkpoint_id'] = checkpointId
  }
  return { configurable }
}

let manager: FakeManager
let serde: SpySerde
let saver: AgentCoreMemorySaver

beforeEach(() => {
  manager = new FakeManager()
  serde = new SpySerde()
  saver = new AgentCoreMemorySaver({ manager: manager.asManager(), actorId: ACTOR, serde })
})

describe('AgentCoreMemorySaver.put / getTuple round-trip', () => {
  it('returns a structurally-identical checkpoint and metadata', async () => {
    const checkpoint = makeCheckpoint()
    const metadata = makeMetadata({ step: 7, source: 'update', parents: { '': 'p-0' } })

    const returned = await saver.put(config(), checkpoint, metadata, {})
    expect(returned.configurable?.checkpoint_id).toBe(checkpoint.id)
    expect(returned.configurable?.thread_id).toBe(THREAD)

    const tuple = await saver.getTuple(config(checkpoint.id))
    expect(tuple).toBeDefined()
    expect(tuple!.checkpoint).toEqual(checkpoint)
    expect(tuple!.checkpoint.channel_values).toEqual(checkpoint.channel_values)
    expect(tuple!.checkpoint.channel_versions).toEqual(checkpoint.channel_versions)
    expect(tuple!.checkpoint.versions_seen).toEqual(checkpoint.versions_seen)
    expect(tuple!.metadata).toEqual(metadata)
    expect(tuple!.config.configurable?.checkpoint_id).toBe(checkpoint.id)
  })

  it('returns the latest checkpoint when no checkpoint_id is given', async () => {
    const c1 = makeCheckpoint({ id: uuid6(-1) })
    await saver.put(config(), c1, makeMetadata({ step: 1 }), {})
    const c2 = makeCheckpoint({ id: uuid6(-1), channel_values: { messages: ['second'] } })
    await saver.put(config(c1.id), c2, makeMetadata({ step: 2 }), {})

    const tuple = await saver.getTuple(config())
    expect(tuple!.checkpoint.id).toBe(c2.id)
    expect(tuple!.checkpoint.channel_values).toEqual({ messages: ['second'] })
  })

  it('returns undefined for an unknown thread', async () => {
    const tuple = await saver.getTuple({ configurable: { thread_id: 'nope', checkpoint_ns: '' } })
    expect(tuple).toBeUndefined()
  })

  it('uses the injected serde (dumpsTyped/loadsTyped), not raw JSON', async () => {
    const checkpoint = makeCheckpoint()
    await saver.put(config(), checkpoint, makeMetadata(), {})
    // put serializes checkpoint + metadata.
    expect(serde.dumpsTyped).toHaveBeenCalled()
    const dumpsCallsAfterPut = serde.dumpsTyped.mock.calls.length
    expect(dumpsCallsAfterPut).toBeGreaterThanOrEqual(2)

    await saver.getTuple(config(checkpoint.id))
    expect(serde.loadsTyped).toHaveBeenCalled()
    // loadsTyped received the serde type tag from dumpsTyped, proving the
    // round-trip went through the protocol.
    expect(serde.loadsTyped.mock.calls.every(([type]) => type === 'json')).toBe(true)
  })
})

describe('AgentCoreMemorySaver.putWrites / getTuple', () => {
  it('returns pending writes for a checkpoint', async () => {
    const checkpoint = makeCheckpoint()
    await saver.put(config(), checkpoint, makeMetadata(), {})

    const writes: PendingWrite[] = [
      ['messages', { role: 'ai', content: 'hi' }],
      ['counter', 5],
    ]
    await saver.putWrites(config(checkpoint.id), writes, 'task-A')

    const tuple = await saver.getTuple(config(checkpoint.id))
    expect(tuple!.pendingWrites).toEqual([
      ['task-A', 'messages', { role: 'ai', content: 'hi' }],
      ['task-A', 'counter', 5],
    ])
  })

  it('does NOT overwrite a regular write for the same (task, idx) — first-write-wins', async () => {
    const checkpoint = makeCheckpoint()
    await saver.put(config(), checkpoint, makeMetadata(), {})

    await saver.putWrites(config(checkpoint.id), [['messages', 'first']], 'task-A')
    // Same task, same idx 0 -> ignored on read.
    await saver.putWrites(config(checkpoint.id), [['messages', 'second']], 'task-A')

    const tuple = await saver.getTuple(config(checkpoint.id))
    const forTask = tuple!.pendingWrites!.filter(([t]) => t === 'task-A')
    expect(forTask).toEqual([['task-A', 'messages', 'first']])
  })

  it('overwrites special writes (negative WRITES_IDX_MAP index) — last-write-wins', async () => {
    expect(WRITES_IDX_MAP[ERROR]).toBeLessThan(0)
    const checkpoint = makeCheckpoint()
    await saver.put(config(), checkpoint, makeMetadata(), {})

    await saver.putWrites(config(checkpoint.id), [[ERROR, 'boom-1']], 'task-A')
    await saver.putWrites(config(checkpoint.id), [[ERROR, 'boom-2']], 'task-A')

    const tuple = await saver.getTuple(config(checkpoint.id))
    const errorWrites = tuple!.pendingWrites!.filter(([, ch]) => ch === ERROR)
    expect(errorWrites).toEqual([['task-A', ERROR, 'boom-2']])
  })

  it('keeps writes from distinct tasks at the same idx', async () => {
    const checkpoint = makeCheckpoint()
    await saver.put(config(), checkpoint, makeMetadata(), {})

    await saver.putWrites(config(checkpoint.id), [['messages', 'from-A']], 'task-A')
    await saver.putWrites(config(checkpoint.id), [['messages', 'from-B']], 'task-B')

    const tuple = await saver.getTuple(config(checkpoint.id))
    expect(tuple!.pendingWrites).toEqual(
      expect.arrayContaining([
        ['task-A', 'messages', 'from-A'],
        ['task-B', 'messages', 'from-B'],
      ])
    )
    expect(tuple!.pendingWrites).toHaveLength(2)
  })

  it('throws when checkpoint_id is missing', async () => {
    await expect(saver.putWrites(config(), [['c', 1]], 'task-A')).rejects.toThrow(/checkpoint_id/)
  })

  it('scopes writes to their own checkpoint', async () => {
    const c1 = makeCheckpoint({ id: uuid6(-1) })
    await saver.put(config(), c1, makeMetadata(), {})
    const c2 = makeCheckpoint({ id: uuid6(-1) })
    await saver.put(config(c1.id), c2, makeMetadata(), {})

    await saver.putWrites(config(c1.id), [['c', 'for-c1']], 'task-A')
    await saver.putWrites(config(c2.id), [['c', 'for-c2']], 'task-A')

    const t1 = await saver.getTuple(config(c1.id))
    const t2 = await saver.getTuple(config(c2.id))
    expect(t1!.pendingWrites).toEqual([['task-A', 'c', 'for-c1']])
    expect(t2!.pendingWrites).toEqual([['task-A', 'c', 'for-c2']])
  })
})

describe('AgentCoreMemorySaver.put parentConfig reconstruction', () => {
  it('reconstructs parentConfig from parent_checkpoint_id', async () => {
    const parent = makeCheckpoint({ id: uuid6(-1) })
    await saver.put(config(), parent, makeMetadata({ step: 1 }), {})

    const child = makeCheckpoint({ id: uuid6(-1) })
    await saver.put(config(parent.id), child, makeMetadata({ step: 2 }), {})

    const tuple = await saver.getTuple(config(child.id))
    expect(tuple!.parentConfig).toBeDefined()
    expect(tuple!.parentConfig!.configurable?.thread_id).toBe(THREAD)
    expect(tuple!.parentConfig!.configurable?.checkpoint_id).toBe(parent.id)
    expect(tuple!.parentConfig!.configurable?.checkpoint_ns).toBe('')
  })

  it('omits parentConfig for a root checkpoint', async () => {
    const root = makeCheckpoint()
    await saver.put(config(), root, makeMetadata(), {})
    const tuple = await saver.getTuple(config(root.id))
    expect(tuple!.parentConfig).toBeUndefined()
  })
})

describe('AgentCoreMemorySaver.list', () => {
  async function seed(): Promise<string[]> {
    const ids: string[] = []
    let parent: string | undefined
    for (let step = 0; step < 4; step += 1) {
      const cp = makeCheckpoint({ id: uuid6(-1) })
      await saver.put(config(parent), cp, makeMetadata({ step, source: step % 2 === 0 ? 'loop' : 'update' }), {})
      ids.push(cp.id)
      parent = cp.id
    }
    return ids
  }

  it('yields newest -> oldest', async () => {
    const ids = await seed()
    const seen: string[] = []
    for await (const tuple of saver.list(config())) {
      seen.push(tuple.checkpoint.id)
    }
    expect(seen).toEqual([...ids].reverse())
  })

  it('honors limit', async () => {
    const ids = await seed()
    const seen: string[] = []
    for await (const tuple of saver.list(config(), { limit: 2 })) {
      seen.push(tuple.checkpoint.id)
    }
    expect(seen).toEqual([ids[3], ids[2]])
  })

  it('honors before (exclusive upper bound by checkpoint_id)', async () => {
    const ids = await seed()
    const before: RunnableConfig = { configurable: { thread_id: THREAD, checkpoint_id: ids[2]! } }
    const seen: string[] = []
    for await (const tuple of saver.list(config(), { before })) {
      seen.push(tuple.checkpoint.id)
    }
    // ids[2] and everything >= it excluded; remaining are ids[1], ids[0] newest first.
    expect(seen).toEqual([ids[1], ids[0]])
  })

  it('honors a client-side metadata filter', async () => {
    const ids = await seed()
    const seen: string[] = []
    for await (const tuple of saver.list(config(), { filter: { source: 'update' } })) {
      seen.push(tuple.checkpoint.id)
    }
    // steps 1 and 3 used source 'update'.
    expect(seen).toEqual([ids[3], ids[1]])
  })

  it('scopes by checkpoint_ns', async () => {
    const cpDefault = makeCheckpoint({ id: uuid6(-1) })
    await saver.put(config(undefined, ''), cpDefault, makeMetadata(), {})
    const cpOther = makeCheckpoint({ id: uuid6(-1) })
    await saver.put(config(undefined, 'inner'), cpOther, makeMetadata(), {})

    const seenDefault: string[] = []
    for await (const tuple of saver.list(config(undefined, ''))) {
      seenDefault.push(tuple.checkpoint.id)
    }
    expect(seenDefault).toEqual([cpDefault.id])

    const seenInner: string[] = []
    for await (const tuple of saver.list(config(undefined, 'inner'))) {
      seenInner.push(tuple.checkpoint.id)
    }
    expect(seenInner).toEqual([cpOther.id])
  })

  it('returns nothing for an unknown thread', async () => {
    const seen: string[] = []
    for await (const tuple of saver.list({ configurable: { thread_id: 'nope' } })) {
      seen.push(tuple.checkpoint.id)
    }
    expect(seen).toEqual([])
  })
})

describe('AgentCoreMemorySaver.deleteThread', () => {
  it('removes all checkpoint and write events for the thread', async () => {
    const checkpoint = makeCheckpoint()
    await saver.put(config(), checkpoint, makeMetadata(), {})
    await saver.putWrites(config(checkpoint.id), [['messages', 'x']], 'task-A')
    await saver.putWrites(config(checkpoint.id), [[ERROR, 'boom']], 'task-A')

    expect(manager.sessions.get(THREAD)!.length).toBe(3)

    await saver.deleteThread(THREAD)

    expect(manager.sessions.get(THREAD)).toEqual([])
    expect(await saver.getTuple(config(checkpoint.id))).toBeUndefined()
    const seen: unknown[] = []
    for await (const tuple of saver.list(config())) {
      seen.push(tuple)
    }
    expect(seen).toEqual([])
  })

  it('only deletes blobs owned by this saver', async () => {
    // A foreign conversational event the saver must not touch.
    await manager.addTurns(ACTOR, THREAD, [{ type: 'conversational', text: 'real turn', role: 'USER' }])
    const checkpoint = makeCheckpoint()
    await saver.put(config(), checkpoint, makeMetadata(), {})

    await saver.deleteThread(THREAD)

    const remaining = manager.sessions.get(THREAD)!
    expect(remaining).toHaveLength(1)
    expect(remaining[0]!.payload![0]!.conversational?.content?.text).toBe('real turn')
  })
})

describe('AgentCoreMemorySaver event tagging', () => {
  it('tags checkpoint events with kind=checkpoint metadata', async () => {
    const checkpoint = makeCheckpoint()
    await saver.put(config(), checkpoint, makeMetadata({ step: 3, source: 'loop' }), {})
    const event = manager.sessions.get(THREAD)![0]!
    expect(event.metadata?.['kind']).toEqual({ stringValue: 'checkpoint' })
    expect(event.metadata?.['checkpoint_id']).toEqual({ stringValue: checkpoint.id })
    expect(event.metadata?.['step']).toEqual({ stringValue: '3' })
  })

  it('tags write events with kind=write metadata', async () => {
    const checkpoint = makeCheckpoint()
    await saver.put(config(), checkpoint, makeMetadata(), {})
    await saver.putWrites(config(checkpoint.id), [['messages', 'x']], 'task-A')
    const writeEvent = manager.sessions.get(THREAD)![1]!
    expect(writeEvent.metadata?.['kind']).toEqual({ stringValue: 'write' })
    expect(writeEvent.metadata?.['task_id']).toEqual({ stringValue: 'task-A' })
  })

  it('ignores foreign (non-saver) blobs when reading', async () => {
    await manager.addTurns(ACTOR, THREAD, [{ type: 'blob', data: { not: 'ours' } }])
    const checkpoint = makeCheckpoint()
    await saver.put(config(), checkpoint, makeMetadata(), {})

    const tuple = await saver.getTuple(config())
    expect(tuple!.checkpoint.id).toBe(checkpoint.id)
  })
})
