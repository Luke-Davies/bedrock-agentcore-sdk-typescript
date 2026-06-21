/**
 * An EXPERIMENTAL LangGraph {@link BaseCheckpointSaver} backed by AWS Bedrock
 * AgentCore Memory's short-term events (the data-plane `CreateEvent` /
 * `ListEvents` / `DeleteEvent` operations exposed by
 * {@link MemorySessionManager}).
 *
 * Importing this module requires the optional peer
 * `@langchain/langgraph-checkpoint` to be installed.
 *
 * ## Storage model
 *
 * AgentCore short-term events are append-only and immutable, which does not map
 * one-to-one onto LangGraph's mutable checkpoint store. This saver therefore
 * uses a **blob-event-per-record** scheme. A LangGraph `thread_id` maps to an
 * AgentCore `sessionId`; every checkpoint and every pending write is persisted
 * as its own blob {@link Event} in that session, carrying a tagged JSON
 * document:
 *
 * - A **checkpoint** event holds the serialized {@link Checkpoint} and
 *   {@link CheckpointMetadata} (round-tripped through the injected
 *   {@link SerializerProtocol}, never hand-rolled JSON), plus its
 *   `checkpoint_ns`, `checkpoint_id`, and optional `parent_checkpoint_id`.
 * - A **write** event holds a single serialized pending-write value tagged with
 *   `(checkpoint_id, checkpoint_ns, task_id, write_idx, channel)`.
 *
 * Because events are immutable the in-place de-duplication that
 * `MemorySaver.putWrites` performs (the {@link WRITES_IDX_MAP} negative-index
 * rules) is reproduced on **read**: regular writes (index ≥ 0) keep the first
 * event seen for a `(task_id, idx)` pair, and special writes (negative index)
 * keep the last. A monotonically increasing event timestamp clock is maintained
 * so the relative order of appended events is stable regardless of how the
 * service returns them.
 *
 * ## Caveats
 *
 * - **Append-only, never compacted.** Updating a checkpoint or re-running a task
 *   appends new events; superseded checkpoint/write events remain in the session
 *   until {@link AgentCoreMemorySaver.deleteThread} is called. `list`/`getTuple`
 *   read the logically-current state, but storage grows over time.
 * - **No extraction strategy.** A session used as a checkpoint thread stores
 *   opaque serialized blobs, not real conversation turns. Do NOT attach a
 *   long-term-memory extraction strategy to a memory resource used for
 *   checkpointing, or the extractor will attempt to process checkpoint blobs.
 * - **Best-effort ordering.** `ListEvents` ordering is not contractually
 *   guaranteed, so this saver sorts events client-side by event timestamp (with
 *   `eventId` as a tiebreaker) and, for checkpoints, by the lexically-sortable
 *   uuid6 `checkpoint_id`.
 * - **No delta/key-safety optimizations.** It inherits the base
 *   `getDeltaChannelHistory`, which walks the parent chain via `getTuple` — an
 *   O(depth) series of full-session scans — and does not apply langgraph's
 *   `assertSafeStorageKey` to thread/namespace identifiers. Acceptable while
 *   experimental; revisit before relying on it for deep histories or untrusted
 *   thread ids.
 *
 * @packageDocumentation
 */
import { BaseCheckpointSaver, WRITES_IDX_MAP, copyCheckpoint, getCheckpointId } from '@langchain/langgraph-checkpoint'
import type {
  ChannelVersions,
  Checkpoint,
  CheckpointListOptions,
  CheckpointMetadata,
  CheckpointPendingWrite,
  CheckpointTuple,
  PendingWrite,
  SerializerProtocol,
} from '@langchain/langgraph-checkpoint'
import type { RunnableConfig } from '@langchain/core/runnables'
import type { MemorySessionManager, AddTurnsOptions } from '../../client.js'
import type { Event, EventMetadataValue, InputMessage } from '../../types.js'

/**
 * Discriminates the two kinds of blob events this saver writes. Stored both in
 * the blob document (for reconstruction) and in the event metadata (so the
 * blobs are never confused with real conversation turns).
 */
const KIND_CHECKPOINT = 'checkpoint' as const
const KIND_WRITE = 'write' as const

/**
 * Marker field present on every blob document this saver writes, used to ignore
 * unrelated blobs that may share the session.
 */
const BLOB_MARKER = '__agentCoreCheckpoint' as const

/** Default `checkpoint_ns` when the caller does not supply one. */
const DEFAULT_CHECKPOINT_NS = ''

/**
 * A serialized value as produced by {@link SerializerProtocol.dumpsTyped},
 * transport-encoded for the JSON blob document. The serializer returns
 * `[type, Uint8Array]`; the bytes are base64-encoded so they survive the
 * JSON-document round-trip and are decoded back to a `Uint8Array` before being
 * handed to {@link SerializerProtocol.loadsTyped}.
 */
interface SerializedBlob {
  /** The serializer type tag (e.g. `'json'` or `'bytes'`). */
  type: string
  /** Base64-encoded serialized bytes. */
  b64: string
}

/** The JSON document stored in a checkpoint blob event. */
interface CheckpointBlobDocument {
  [BLOB_MARKER]: true
  kind: typeof KIND_CHECKPOINT
  checkpoint_ns: string
  checkpoint_id: string
  parent_checkpoint_id?: string
  checkpoint: SerializedBlob
  metadata: SerializedBlob
}

/** The JSON document stored in a pending-write blob event. */
interface WriteBlobDocument {
  [BLOB_MARKER]: true
  kind: typeof KIND_WRITE
  checkpoint_ns: string
  checkpoint_id: string
  task_id: string
  /** The resolved write index (negative for special writes, see WRITES_IDX_MAP). */
  write_idx: number
  channel: string
  value: SerializedBlob
}

/** A parsed checkpoint event paired with its source {@link Event}. */
interface ParsedCheckpoint {
  doc: CheckpointBlobDocument
  event: Event
}

/**
 * Configuration for an {@link AgentCoreMemorySaver}.
 */
export interface AgentCoreMemorySaverConfig {
  /** The data-plane manager used for all event operations. */
  manager: MemorySessionManager
  /**
   * The actor identifier under which checkpoint events are stored. All
   * checkpoints for a thread are scoped to this actor + the thread's session.
   */
  actorId: string
  /**
   * Optional serializer used to round-trip checkpoints and writes. Defaults to
   * the {@link BaseCheckpointSaver} default (`JsonPlusSerializer`).
   */
  serde?: SerializerProtocol | undefined
}

/**
 * An EXPERIMENTAL LangGraph checkpoint saver persisting state as AgentCore
 * short-term blob events.
 *
 * @experimental This saver is built on AgentCore's append-only event model,
 * which differs structurally from LangGraph's mutable checkpoint store. It
 * faithfully reproduces the reference `MemorySaver` read semantics (including
 * pending-write de-duplication and parent-chain reconstruction) but never
 * compacts superseded events. Validate against your workload before relying on
 * it in production, and see the module-level caveats.
 *
 * @example
 * ```typescript
 * import { MemorySessionManager } from 'bedrock-agentcore/memory'
 * import { AgentCoreMemorySaver } from 'bedrock-agentcore/memory/langgraph'
 *
 * const manager = new MemorySessionManager({ memoryId: 'mem-123' })
 * const saver = new AgentCoreMemorySaver({ manager, actorId: 'agent-1' })
 *
 * // thread_id maps to the AgentCore sessionId
 * const graph = workflow.compile({ checkpointer: saver })
 * await graph.invoke(input, { configurable: { thread_id: 'session-1' } })
 * ```
 */
export class AgentCoreMemorySaver extends BaseCheckpointSaver {
  private readonly _manager: MemorySessionManager
  private readonly _actorId: string

  /**
   * The next event timestamp to use, in epoch milliseconds. Maintained as a
   * monotonic clock so successively appended events never share a timestamp and
   * therefore retain a stable relative order on read.
   */
  private _clockMs = 0

  /**
   * Creates an {@link AgentCoreMemorySaver}.
   *
   * @param config - The manager, actor, and optional serializer.
   */
  constructor(config: AgentCoreMemorySaverConfig) {
    super(config.serde)
    this._manager = config.manager
    this._actorId = config.actorId
  }

  /**
   * Persists a checkpoint and its metadata as a new blob event.
   *
   * The checkpoint and metadata are serialized via the injected
   * {@link SerializerProtocol} (never hand-rolled JSON) and stored alongside the
   * `checkpoint_ns`, `checkpoint_id`, and optional `parent_checkpoint_id`.
   *
   * @param config - Carries `thread_id` (the session), `checkpoint_ns`, and the
   *   optional parent `checkpoint_id`.
   * @param checkpoint - The checkpoint to persist.
   * @param metadata - The checkpoint metadata to persist.
   * @param _newVersions - Unused (the full checkpoint already carries versions).
   * @returns The config updated with the stored `checkpoint_id`.
   */
  override async put(
    config: RunnableConfig,
    checkpoint: Checkpoint,
    metadata: CheckpointMetadata,
    _newVersions: ChannelVersions
  ): Promise<RunnableConfig> {
    const threadId = this._requireThreadId(config)
    const checkpointNs = this._checkpointNs(config)
    const parentCheckpointId = config.configurable?.['checkpoint_id'] as string | undefined

    const prepared = copyCheckpoint(checkpoint)
    const [serializedCheckpoint, serializedMetadata] = await Promise.all([
      this._serialize(prepared),
      this._serialize(metadata),
    ])

    const doc: CheckpointBlobDocument = {
      [BLOB_MARKER]: true,
      kind: KIND_CHECKPOINT,
      checkpoint_ns: checkpointNs,
      checkpoint_id: checkpoint.id,
      checkpoint: serializedCheckpoint,
      metadata: serializedMetadata,
    }
    if (parentCheckpointId !== undefined) {
      doc.parent_checkpoint_id = parentCheckpointId
    }

    const eventMetadata: Record<string, EventMetadataValue> = {
      kind: { stringValue: KIND_CHECKPOINT },
      checkpoint_ns: { stringValue: checkpointNs },
      checkpoint_id: { stringValue: checkpoint.id },
      source: { stringValue: String(metadata.source) },
      step: { stringValue: String(metadata.step) },
    }
    if (parentCheckpointId !== undefined) {
      eventMetadata.parent_checkpoint_id = { stringValue: parentCheckpointId }
    }

    await this._appendBlobEvent(threadId, doc, eventMetadata)

    return {
      configurable: {
        thread_id: threadId,
        checkpoint_ns: checkpointNs,
        checkpoint_id: checkpoint.id,
      },
    }
  }

  /**
   * Persists intermediate (pending) writes linked to a checkpoint.
   *
   * Each write is stored as its own immutable blob event. The reference
   * {@link WRITES_IDX_MAP} index resolution is applied here (special writes get
   * negative indices); the de-duplication those indices enable is applied on
   * read by {@link AgentCoreMemorySaver.getTuple} / `list`.
   *
   * @param config - Carries `thread_id`, `checkpoint_ns`, and `checkpoint_id`.
   * @param writes - The `[channel, value]` pending writes for the task.
   * @param taskId - The id of the task that produced the writes.
   */
  override async putWrites(config: RunnableConfig, writes: PendingWrite[], taskId: string): Promise<void> {
    const threadId = this._requireThreadId(config)
    const checkpointNs = this._checkpointNs(config)
    const checkpointId = config.configurable?.['checkpoint_id'] as string | undefined
    if (checkpointId === undefined) {
      throw new Error(
        'Failed to put writes. The passed RunnableConfig is missing a required "checkpoint_id" field in its "configurable" property.'
      )
    }

    // Append in order; index resolution mirrors the reference MemorySaver.
    for (let idx = 0; idx < writes.length; idx += 1) {
      const [channel, value] = writes[idx]!
      const writeIdx = WRITES_IDX_MAP[channel] ?? idx
      const serializedValue = await this._serialize(value)
      const doc: WriteBlobDocument = {
        [BLOB_MARKER]: true,
        kind: KIND_WRITE,
        checkpoint_ns: checkpointNs,
        checkpoint_id: checkpointId,
        task_id: taskId,
        write_idx: writeIdx,
        channel,
        value: serializedValue,
      }
      const eventMetadata: Record<string, EventMetadataValue> = {
        kind: { stringValue: KIND_WRITE },
        checkpoint_ns: { stringValue: checkpointNs },
        checkpoint_id: { stringValue: checkpointId },
        task_id: { stringValue: taskId },
        write_idx: { stringValue: String(writeIdx) },
      }
      await this._appendBlobEvent(threadId, doc, eventMetadata)
    }
  }

  /**
   * Reads a single checkpoint tuple.
   *
   * When `config` carries a `checkpoint_id` that exact checkpoint is returned;
   * otherwise the latest checkpoint (by uuid6 `checkpoint_id`) in the
   * `checkpoint_ns` is returned. Pending writes are gathered and de-duplicated,
   * and `parentConfig` is reconstructed from the stored
   * `parent_checkpoint_id`.
   *
   * @param config - Carries `thread_id`, `checkpoint_ns`, and optional
   *   `checkpoint_id`.
   * @returns The matching {@link CheckpointTuple}, or `undefined`.
   */
  override async getTuple(config: RunnableConfig): Promise<CheckpointTuple | undefined> {
    const threadId = config.configurable?.['thread_id'] as string | undefined
    if (threadId === undefined) {
      return undefined
    }
    const checkpointNs = this._checkpointNs(config)
    const requestedId = getCheckpointId(config)

    const events = await this._listThreadEvents(threadId)
    const checkpoints = this._parseCheckpoints(events).filter((c) => c.doc.checkpoint_ns === checkpointNs)
    if (checkpoints.length === 0) {
      return undefined
    }

    let target: ParsedCheckpoint | undefined
    if (requestedId) {
      target = checkpoints.find((c) => c.doc.checkpoint_id === requestedId)
    } else {
      // Newest first by uuid6-sortable checkpoint id.
      target = this._sortCheckpointsDescending(checkpoints)[0]
    }
    if (target === undefined) {
      return undefined
    }

    return this._toTuple(threadId, target, events)
  }

  /**
   * Lists checkpoint tuples for a thread, newest first.
   *
   * Honors `limit`, `before` (exclusive upper bound by `checkpoint_id`), and a
   * client-side metadata `filter`, scoped to `config`'s `checkpoint_ns`.
   *
   * @param config - Carries `thread_id` and optional `checkpoint_ns`.
   * @param options - Optional `limit` / `before` / `filter`.
   * @returns An async generator yielding matching {@link CheckpointTuple}s,
   *   newest first.
   */
  override async *list(config: RunnableConfig, options?: CheckpointListOptions): AsyncGenerator<CheckpointTuple> {
    const threadId = config.configurable?.['thread_id'] as string | undefined
    if (threadId === undefined) {
      return
    }
    const { before, limit, filter } = options ?? {}
    const configCheckpointNs = config.configurable?.['checkpoint_ns'] as string | undefined
    const beforeId = before?.configurable?.['checkpoint_id'] as string | undefined

    const events = await this._listThreadEvents(threadId)
    let checkpoints = this._parseCheckpoints(events)
    if (configCheckpointNs !== undefined) {
      checkpoints = checkpoints.filter((c) => c.doc.checkpoint_ns === configCheckpointNs)
    }
    checkpoints = this._sortCheckpointsDescending(checkpoints)

    let remaining = limit
    for (const checkpoint of checkpoints) {
      if (beforeId !== undefined && checkpoint.doc.checkpoint_id >= beforeId) {
        continue
      }
      const tuple = await this._toTuple(threadId, checkpoint, events)
      if (filter && !this._matchesFilter(tuple.metadata, filter)) {
        continue
      }
      if (remaining !== undefined) {
        if (remaining <= 0) {
          break
        }
        remaining -= 1
      }
      yield tuple
    }
  }

  /**
   * Deletes every checkpoint and write event belonging to a thread.
   *
   * @param threadId - The thread (AgentCore session) to delete.
   */
  override async deleteThread(threadId: string): Promise<void> {
    const events = await this._listThreadEvents(threadId)
    for (const event of events) {
      if (event.eventId !== undefined && this._isOwnedBlob(event)) {
        await this._manager.deleteEvent(this._actorId, threadId, event.eventId)
      }
    }
  }

  // ===========================
  // Private helpers
  // ===========================

  /**
   * Builds a full {@link CheckpointTuple} from a parsed checkpoint event and the
   * thread's full event list (used to gather pending writes).
   */
  private async _toTuple(threadId: string, parsed: ParsedCheckpoint, events: Event[]): Promise<CheckpointTuple> {
    const { doc } = parsed
    const checkpoint = (await this._deserialize(doc.checkpoint)) as Checkpoint
    const metadata = (await this._deserialize(doc.metadata)) as CheckpointMetadata
    const pendingWrites = await this._gatherPendingWrites(events, doc.checkpoint_ns, doc.checkpoint_id)

    const tuple: CheckpointTuple = {
      config: {
        configurable: {
          thread_id: threadId,
          checkpoint_ns: doc.checkpoint_ns,
          checkpoint_id: doc.checkpoint_id,
        },
      },
      checkpoint,
      metadata,
      pendingWrites,
    }
    if (doc.parent_checkpoint_id !== undefined) {
      tuple.parentConfig = {
        configurable: {
          thread_id: threadId,
          checkpoint_ns: doc.checkpoint_ns,
          checkpoint_id: doc.parent_checkpoint_id,
        },
      }
    }
    return tuple
  }

  /**
   * Gathers and de-duplicates the pending writes for a checkpoint, reproducing
   * the reference {@link WRITES_IDX_MAP} semantics on the append-only event log:
   * for a given `(task_id, write_idx)` pair regular writes (index ≥ 0) keep the
   * FIRST event observed and special writes (index &lt; 0) keep the LAST.
   *
   * Events are processed in stable chronological order (by event timestamp,
   * `eventId` tiebreak) so "first" / "last" are deterministic.
   */
  private async _gatherPendingWrites(
    events: Event[],
    checkpointNs: string,
    checkpointId: string
  ): Promise<CheckpointPendingWrite[]> {
    const ordered = this._sortEventsAscending(events)
    // Keyed by `${task_id} ${write_idx}` preserving insertion order.
    const chosen = new Map<string, WriteBlobDocument>()
    for (const event of ordered) {
      const doc = this._parseWriteDoc(event)
      if (doc === undefined || doc.checkpoint_ns !== checkpointNs || doc.checkpoint_id !== checkpointId) {
        continue
      }
      const key = `${doc.task_id} ${doc.write_idx}`
      const existing = chosen.get(key)
      if (existing === undefined) {
        chosen.set(key, doc)
      } else if (doc.write_idx < 0) {
        // Special write: last-write-wins (reference overwrites in place).
        chosen.set(key, doc)
      }
      // Regular write already present: first-write-wins (reference skips).
    }

    const result: CheckpointPendingWrite[] = []
    for (const doc of chosen.values()) {
      const value = await this._deserialize(doc.value)
      result.push([doc.task_id, doc.channel, value])
    }
    return result
  }

  /** Lists every event in a thread's session (auto-paginated). */
  private _listThreadEvents(threadId: string): Promise<Event[]> {
    return this._manager.listEvents(this._actorId, threadId, {
      maxResults: Number.MAX_SAFE_INTEGER,
      includePayload: true,
    })
  }

  /** Parses every owned checkpoint blob event from a thread's event list. */
  private _parseCheckpoints(events: Event[]): ParsedCheckpoint[] {
    const parsed: ParsedCheckpoint[] = []
    for (const event of events) {
      const doc = this._parseCheckpointDoc(event)
      if (doc !== undefined) {
        parsed.push({ doc, event })
      }
    }
    return parsed
  }

  /** Extracts the single blob document from an event payload, if present. */
  private _readBlobDocument(event: Event): Record<string, unknown> | undefined {
    for (const item of event.payload ?? []) {
      if (item.blob !== undefined && item.blob !== null) {
        const blob = item.blob
        if (typeof blob === 'object' && !Array.isArray(blob)) {
          return blob as Record<string, unknown>
        }
      }
    }
    return undefined
  }

  /** Whether an event is a blob event written by this saver. */
  private _isOwnedBlob(event: Event): boolean {
    const doc = this._readBlobDocument(event)
    return doc !== undefined && doc[BLOB_MARKER] === true
  }

  /** Parses an event into a {@link CheckpointBlobDocument}, or `undefined`. */
  private _parseCheckpointDoc(event: Event): CheckpointBlobDocument | undefined {
    const doc = this._readBlobDocument(event)
    if (
      doc === undefined ||
      doc[BLOB_MARKER] !== true ||
      doc['kind'] !== KIND_CHECKPOINT ||
      typeof doc['checkpoint_id'] !== 'string' ||
      typeof doc['checkpoint_ns'] !== 'string'
    ) {
      return undefined
    }
    return doc as unknown as CheckpointBlobDocument
  }

  /** Parses an event into a {@link WriteBlobDocument}, or `undefined`. */
  private _parseWriteDoc(event: Event): WriteBlobDocument | undefined {
    const doc = this._readBlobDocument(event)
    if (
      doc === undefined ||
      doc[BLOB_MARKER] !== true ||
      doc['kind'] !== KIND_WRITE ||
      typeof doc['checkpoint_id'] !== 'string' ||
      typeof doc['checkpoint_ns'] !== 'string' ||
      typeof doc['task_id'] !== 'string' ||
      typeof doc['write_idx'] !== 'number' ||
      typeof doc['channel'] !== 'string'
    ) {
      return undefined
    }
    return doc as unknown as WriteBlobDocument
  }

  /** Sorts parsed checkpoints newest-first by uuid6-sortable checkpoint id. */
  private _sortCheckpointsDescending(checkpoints: ParsedCheckpoint[]): ParsedCheckpoint[] {
    return [...checkpoints].sort((a, b) => b.doc.checkpoint_id.localeCompare(a.doc.checkpoint_id))
  }

  /**
   * Sorts events into a stable chronological order: by event timestamp, then by
   * `eventId` to break ties deterministically.
   */
  private _sortEventsAscending(events: Event[]): Event[] {
    return [...events].sort((a, b) => {
      const at = a.eventTimestamp?.getTime() ?? 0
      const bt = b.eventTimestamp?.getTime() ?? 0
      if (at !== bt) {
        return at - bt
      }
      return (a.eventId ?? '').localeCompare(b.eventId ?? '')
    })
  }

  /** Whether a tuple's metadata matches every key/value in `filter`. */
  private _matchesFilter(metadata: CheckpointMetadata | undefined, filter: Record<string, unknown>): boolean {
    if (metadata === undefined) {
      return Object.keys(filter).length === 0
    }
    const record = metadata as unknown as Record<string, unknown>
    return Object.entries(filter).every(([key, value]) => record[key] === value)
  }

  /** Appends a single blob event with a monotonically increasing timestamp. */
  private async _appendBlobEvent(
    threadId: string,
    doc: CheckpointBlobDocument | WriteBlobDocument,
    metadata: Record<string, EventMetadataValue>
  ): Promise<void> {
    const messages: InputMessage[] = [{ type: 'blob', data: doc }]
    const options: AddTurnsOptions = {
      eventTimestamp: this._nextTimestamp(),
      metadata,
    }
    await this._manager.addTurns(this._actorId, threadId, messages, options)
  }

  /**
   * Returns the next event timestamp, advancing a monotonic clock so no two
   * appended events share a timestamp (guaranteeing a stable relative order).
   */
  private _nextTimestamp(): Date {
    const now = Date.now()
    this._clockMs = now > this._clockMs ? now : this._clockMs + 1
    return new Date(this._clockMs)
  }

  /** Serializes a value via the injected serde and base64-encodes its bytes. */
  private async _serialize(value: unknown): Promise<SerializedBlob> {
    const [type, bytes] = await this.serde.dumpsTyped(value)
    return { type, b64: Buffer.from(bytes).toString('base64') }
  }

  /** Base64-decodes a {@link SerializedBlob} and deserializes via the serde. */
  private _deserialize(blob: SerializedBlob): Promise<unknown> {
    const bytes = new Uint8Array(Buffer.from(blob.b64, 'base64'))
    return this.serde.loadsTyped(blob.type, bytes)
  }

  /** Resolves the `checkpoint_ns`, defaulting to `''`. */
  private _checkpointNs(config: RunnableConfig): string {
    return (config.configurable?.['checkpoint_ns'] as string | undefined) ?? DEFAULT_CHECKPOINT_NS
  }

  /** Reads and validates the required `thread_id` from `config`. */
  private _requireThreadId(config: RunnableConfig): string {
    const threadId = config.configurable?.['thread_id'] as string | undefined
    if (threadId === undefined) {
      throw new Error(
        'Failed to put checkpoint. The passed RunnableConfig is missing a required "thread_id" field in its "configurable" property.'
      )
    }
    return threadId
  }
}
