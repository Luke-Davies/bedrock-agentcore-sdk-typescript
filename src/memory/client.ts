import { randomUUID } from 'node:crypto'
import {
  BedrockAgentCoreClient,
  CreateEventCommand,
  GetEventCommand,
  DeleteEventCommand,
  ListEventsCommand,
  RetrieveMemoryRecordsCommand,
  ListMemoryRecordsCommand,
  GetMemoryRecordCommand,
  DeleteMemoryRecordCommand,
  BatchCreateMemoryRecordsCommand,
  BatchDeleteMemoryRecordsCommand,
  ListActorsCommand,
  ListSessionsCommand,
} from '@aws-sdk/client-bedrock-agentcore'
import type {
  Branch as SdkBranch,
  BatchCreateMemoryRecordsInput,
  CreateEventInput,
  FilterInput,
  ListEventsInput,
  ListMemoryRecordsInput,
  MemoryRecordCreateInput,
  MemoryRecordDeleteInput,
  MemoryRecordMetadataValue,
  MemoryRecordOutput,
  PayloadType,
  RetrieveMemoryRecordsInput,
  SearchCriteria,
} from '@aws-sdk/client-bedrock-agentcore'
import { DEFAULT_REGION, getDataPlaneEndpoint } from '../_utils/endpoints.js'
import { buildUserAgentSuffix } from '../_utils/user-agent.js'
import {
  BATCH_DELETE_CHUNK_SIZE,
  DEFAULT_K_TURNS,
  DEFAULT_LIST_EVENTS_MAX_RESULTS,
  DEFAULT_LIST_MEMORY_RECORDS_MAX_RESULTS,
  DEFAULT_RELEVANCE_SCORE,
  DEFAULT_RETRIEVAL_TOP_K,
  DEFAULT_SEARCH_MAX_RESULTS,
  DEFAULT_TOP_K,
  MAX_METADATA_FILTERS,
  MAX_PAGE_SIZE,
} from './constants.js'
import { buildNamespaceParams, resolveNamespacePrefixDeprecation } from './namespace.js'
import type {
  ActorSummary,
  BatchDeleteResult,
  BranchInput,
  Event,
  EventMessage,
  EventMetadataFilter,
  EventMetadataValue,
  InputMessage,
  MemoryRecord,
  MemoryRecordSummary,
  MemorySessionManagerConfig,
  MemoryMetadataFilter,
  RetrievalConfig,
  SessionSummary,
} from './types.js'
import { MESSAGE_ROLES } from './constants.js'

/** Safety cap on pagination iterations to guard against runaway loops. */
const MAX_PAGINATION_ITERATIONS = 1000

/** The reserved name of the implicit root conversation branch. */
const MAIN_BRANCH_NAME = 'main'

/**
 * A summary of a conversation branch within a session, as returned by
 * {@link MemorySessionManager.listBranches}.
 *
 * Extends the AWS SDK `Branch` shape with the derived counts/timestamps
 * computed by paginating and grouping the session's events.
 */
export interface BranchSummary {
  /** The name of the branch (the synthesized root branch is named `main`). */
  name: string
  /** The identifier of the root event for this branch, if any. */
  rootEventId: string | undefined
  /** The identifier of the first event observed on this branch. */
  firstEventId: string | undefined
  /** The number of events observed on this branch. */
  eventCount: number
  /** The timestamp of the first event observed on this branch. */
  created: Date | undefined
}

/** Options for {@link MemorySessionManager.addTurns}. */
export interface AddTurnsOptions {
  /** Optional branch info to attach the event to a non-main thread. */
  branch?: BranchInput | undefined
  /** Optional custom key-value metadata to attach to the event. */
  metadata?: Record<string, EventMetadataValue> | undefined
  /** Optional event timestamp. Defaults to the current time. */
  eventTimestamp?: Date | undefined
}

/** Options for {@link MemorySessionManager.forkConversation}. */
export interface ForkConversationOptions {
  /** The event the new branch forks from. */
  rootEventId: string
  /** The name of the new branch. */
  branchName: string
  /** Messages to store on the new branch. */
  messages: InputMessage[]
  /** Optional custom key-value metadata to attach to the event. */
  metadata?: Record<string, EventMetadataValue> | undefined
  /** Optional event timestamp. Defaults to the current time. */
  eventTimestamp?: Date | undefined
}

/** Options for {@link MemorySessionManager.listEvents}. */
export interface ListEventsOptions {
  /** Optional branch name to filter events (omit for all branches). */
  branchName?: string | undefined
  /** Whether to include parent-branch events (only applies with `branchName`). */
  includeParentBranches?: boolean | undefined
  /** Optional list of event metadata filters to apply. */
  eventMetadata?: EventMetadataFilter[] | undefined
  /** Maximum number of events to return. */
  maxResults?: number | undefined
  /** Whether to include event payloads in the response. */
  includePayload?: boolean | undefined
}

/** Options for {@link MemorySessionManager.getLastKTurns}. */
export interface GetLastKTurnsOptions {
  /** Number of turns to return. */
  k?: number | undefined
  /** Optional branch name to filter events. */
  branchName?: string | undefined
  /** Whether to include parent-branch events (only applies with `branchName`). */
  includeParentBranches?: boolean | undefined
  /**
   * Optional cap on the number of events fetched. When omitted, paginates
   * until `k` turns are found.
   */
  maxResults?: number | undefined
}

/** Options for {@link MemorySessionManager.searchLongTermMemories}. */
export interface SearchLongTermMemoriesOptions {
  /** Number of top-scoring records to return. */
  topK?: number | undefined
  /** Optional memory-strategy identifier to scope the search. */
  strategyId?: string | undefined
  /** Maximum number of records to return. */
  maxResults?: number | undefined
  /** Exact-match namespace. */
  namespace?: string | undefined
  /** Hierarchical path-prefix namespace. */
  namespacePath?: string | undefined
  /** DEPRECATED alias for `namespace`. */
  namespacePrefix?: string | undefined
  /**
   * Optional metadata filter expressions (max 5) applied before semantic
   * search. Build with the helpers in `filters.ts`.
   */
  metadataFilters?: MemoryMetadataFilter[] | undefined
}

/** Options for {@link MemorySessionManager.listLongTermMemoryRecords}. */
export interface ListLongTermMemoryRecordsOptions {
  /** Exact-match namespace. */
  namespace?: string | undefined
  /** Hierarchical path-prefix namespace. */
  namespacePath?: string | undefined
  /** DEPRECATED alias for `namespace`. */
  namespacePrefix?: string | undefined
  /** Optional memory-strategy identifier to scope the listing. */
  strategyId?: string | undefined
  /** Maximum number of records to return. */
  maxResults?: number | undefined
}

/**
 * A callback that produces an assistant response from the user input and the
 * long-term-memory records retrieved for the turn.
 *
 * May be synchronous or asynchronous.
 */
export type LlmCallback = (userInput: string, memories: MemoryRecordSummary[]) => Promise<string> | string

/** Options for {@link MemorySessionManager.processTurnWithLlm}. */
export interface ProcessTurnWithLlmOptions {
  /**
   * Namespace-keyed retrieval configuration. Each key is a namespace template
   * (supporting the `{actorId}`, `{sessionId}`, `{strategyId}` and
   * `{memoryStrategyId}` placeholders); each value tunes the retrieval for that
   * namespace. Omit (or pass `{}`) to skip retrieval entirely.
   */
  retrievalConfig?: Record<string, RetrievalConfig> | undefined
  /** Produces the assistant response from the user input and retrieved memories. */
  llmCallback: LlmCallback
  /** Optional event timestamp for the stored turn. Defaults to the current time. */
  eventTimestamp?: Date | undefined
  /** Optional custom key-value metadata to attach to the stored event. */
  metadata?: Record<string, EventMetadataValue> | undefined
}

/** Result of {@link MemorySessionManager.processTurnWithLlm}. */
export interface ProcessTurnResult {
  /** The long-term-memory records retrieved for the turn. */
  memories: MemoryRecordSummary[]
  /** The assistant response produced by the LLM callback. */
  response: string
  /** The event created for the USER + ASSISTANT turn. */
  event: Event
}

/**
 * A single long-term-memory record to create directly via
 * {@link MemorySessionManager.createMemoryRecords}.
 *
 * Maps to the AWS SDK `MemoryRecordCreateInput` shape. Record content is
 * TEXT-ONLY: callers wishing to persist structured data must serialize it to a
 * string (e.g. via `JSON.stringify`) before passing it as `text`.
 */
export interface CreateMemoryRecordInput {
  /**
   * A client-provided identifier used to correlate this record with its result
   * in the batch response. Defaults to a generated UUID when omitted.
   */
  requestIdentifier?: string | undefined
  /** The namespace identifiers that categorize/group this memory record. */
  namespaces: string[]
  /** The text content to store within the record (text-only). */
  content: { text: string }
  /** The record timestamp. Defaults to the current time when omitted. */
  timestamp?: Date | undefined
  /** Optional memory-strategy identifier that groups this record. */
  memoryStrategyId?: string | undefined
  /** Optional metadata key-value pairs to store with the record. */
  metadata?: Record<string, MemoryRecordMetadataValue> | undefined
}

/** Options for {@link MemorySessionManager.createMemoryRecords}. */
export interface CreateMemoryRecordsOptions {
  /**
   * A unique, case-sensitive idempotency token for the batch request. The same
   * token may be supplied on retries to avoid duplicate record creation.
   */
  clientToken?: string | undefined
}

/**
 * Result of a batch creation of long-term-memory records.
 */
export interface CreateMemoryRecordsResult {
  /** Records successfully created, with their assigned `memoryRecordId`. */
  successfulRecords: MemoryRecordOutput[]
  /** Records that failed to create, with per-record error details. */
  failedRecords: MemoryRecordOutput[]
}

/**
 * Manages conversational sessions and long-term-memory operations for AWS
 * Bedrock AgentCore Memory.
 *
 * This is the primary data-plane entry point a running agent uses to store and
 * retrieve conversational events (short-term memory) and semantic memory
 * records (long-term memory). Control-plane operations (creating/listing/
 * deleting memory resources and strategies) are intentionally not part of this
 * surface.
 *
 * @example
 * ```typescript
 * const manager = new MemorySessionManager({ memoryId: 'mem-123', region: 'us-west-2' })
 *
 * await manager.addTurns('user-1', 'session-1', [
 *   { type: 'conversational', text: 'Hello!', role: 'USER' },
 *   { type: 'conversational', text: 'Hi there!', role: 'ASSISTANT' },
 * ])
 *
 * const records = await manager.searchLongTermMemories('What did we discuss?', {
 *   namespace: 'support/facts/session-1/',
 * })
 * ```
 */
export class MemorySessionManager {
  /** The AWS region this manager's client is configured for. */
  readonly region: string
  /** The AgentCore Memory resource identifier this manager operates against. */
  readonly memoryId: string

  private _client: BedrockAgentCoreClient

  /**
   * Creates a new {@link MemorySessionManager}.
   *
   * @param config - Configuration including the target `memoryId` and optional
   *   region/credentials/client overrides.
   */
  constructor(config: MemorySessionManagerConfig) {
    this.memoryId = config.memoryId
    this.region = config.region ?? process.env.AWS_REGION ?? DEFAULT_REGION

    this._client = new BedrockAgentCoreClient({
      region: this.region,
      endpoint: getDataPlaneEndpoint(this.region),
      customUserAgent: buildUserAgentSuffix(config.integrationSource),
      ...(config.credentialsProvider && { credentials: config.credentialsProvider }),
      ...config.clientConfig,
    })
  }

  // ===========================
  // Short-term memory (events)
  // ===========================

  /**
   * Adds conversational turns and/or blob objects to short-term memory.
   *
   * Maps to: `CreateEvent`.
   *
   * @param actorId - Actor identifier.
   * @param sessionId - Session identifier.
   * @param messages - Conversational and/or blob messages to store.
   * @param options - Optional branch, metadata, and event timestamp.
   * @returns The created event.
   * @throws Error if `messages` is empty.
   */
  async addTurns(
    actorId: string,
    sessionId: string,
    messages: InputMessage[],
    options?: AddTurnsOptions
  ): Promise<Event> {
    if (messages.length === 0) {
      throw new Error('At least one message is required')
    }

    const payload: PayloadType[] = messages.map((message) => {
      if (message.type === 'conversational') {
        return { conversational: { content: { text: message.text }, role: message.role } }
      }
      return { blob: message.data as PayloadType.BlobMember['blob'] }
    })

    const input: CreateEventInput = {
      memoryId: this.memoryId,
      actorId,
      sessionId,
      eventTimestamp: options?.eventTimestamp ?? new Date(),
      payload,
    }

    if (options?.branch) {
      const branch: SdkBranch = { name: options.branch.name }
      if (options.branch.rootEventId !== undefined) {
        branch.rootEventId = options.branch.rootEventId
      }
      input.branch = branch
    }

    if (options?.metadata) {
      input.metadata = options.metadata
    }

    const response = await this._client.send(new CreateEventCommand(input))
    if (!response.event) {
      throw new Error('CreateEvent response did not include an event')
    }
    return response.event
  }

  /**
   * Forks a conversation from a specific event to create a new branch.
   *
   * Maps to: `CreateEvent` (with a `branch` referencing the root event).
   *
   * @param actorId - Actor identifier.
   * @param sessionId - Session identifier.
   * @param options - Fork details (root event, branch name, messages, ...).
   * @returns The created event on the new branch.
   */
  async forkConversation(actorId: string, sessionId: string, options: ForkConversationOptions): Promise<Event> {
    const addOptions: AddTurnsOptions = {
      branch: { name: options.branchName, rootEventId: options.rootEventId },
    }
    if (options.metadata !== undefined) {
      addOptions.metadata = options.metadata
    }
    if (options.eventTimestamp !== undefined) {
      addOptions.eventTimestamp = options.eventTimestamp
    }
    return this.addTurns(actorId, sessionId, options.messages, addOptions)
  }

  /**
   * Lists events in a session, automatically paginating until `maxResults`
   * events are collected (or the session is exhausted).
   *
   * Maps to: `ListEvents`.
   *
   * @param actorId - Actor identifier.
   * @param sessionId - Session identifier.
   * @param options - Optional branch/metadata filters and pagination controls.
   * @returns The matching events in chronological order.
   */
  async listEvents(actorId: string, sessionId: string, options?: ListEventsOptions): Promise<Event[]> {
    const maxResults = options?.maxResults ?? DEFAULT_LIST_EVENTS_MAX_RESULTS
    const includePayloads = options?.includePayload ?? true

    const allEvents: Event[] = []
    let nextToken: string | undefined
    let iterations = 0

    while (allEvents.length < maxResults && iterations < MAX_PAGINATION_ITERATIONS) {
      iterations += 1

      const input: ListEventsInput = {
        memoryId: this.memoryId,
        actorId,
        sessionId,
        maxResults: Math.min(MAX_PAGE_SIZE, maxResults - allEvents.length),
        includePayloads,
      }

      if (nextToken) {
        input.nextToken = nextToken
      }

      const filter = this._buildListEventsFilter(options)
      if (filter) {
        input.filter = filter
      }

      const response = await this._client.send(new ListEventsCommand(input))
      const events = response.events ?? []

      if (events.length === 0) {
        break
      }

      allEvents.push(...events)

      nextToken = response.nextToken
      if (!nextToken || allEvents.length >= maxResults) {
        break
      }
    }

    return allEvents.slice(0, maxResults)
  }

  /**
   * Lists all branches in a session, synthesizing a `main` pseudo-branch for
   * events that have no explicit branch.
   *
   * Auto-paginates all session events and groups them by branch name.
   *
   * @param actorId - Actor identifier.
   * @param sessionId - Session identifier.
   * @returns The branch summaries (with the synthesized `main` branch first
   *   when there are unbranched events).
   */
  async listBranches(actorId: string, sessionId: string): Promise<BranchSummary[]> {
    const allEvents = await this._listAllEvents(actorId, sessionId)

    const branches = new Map<string, BranchSummary>()
    const mainBranchEvents: Event[] = []

    for (const event of allEvents) {
      const branchInfo = event.branch
      if (branchInfo && branchInfo.name) {
        const branchName = branchInfo.name
        const existing = branches.get(branchName)
        if (!existing) {
          branches.set(branchName, {
            name: branchName,
            rootEventId: branchInfo.rootEventId,
            firstEventId: event.eventId,
            eventCount: 1,
            created: event.eventTimestamp,
          })
        } else {
          existing.eventCount += 1
        }
      } else {
        mainBranchEvents.push(event)
      }
    }

    const result: BranchSummary[] = []

    if (mainBranchEvents.length > 0) {
      const first = mainBranchEvents[0]!
      result.push({
        name: MAIN_BRANCH_NAME,
        rootEventId: undefined,
        firstEventId: first.eventId,
        eventCount: mainBranchEvents.length,
        created: first.eventTimestamp,
      })
    }

    result.push(...branches.values())

    return result
  }

  /**
   * Gets the last `k` conversation turns.
   *
   * A turn is a group of consecutive conversational messages; a new turn begins
   * at each `USER` message. When `maxResults` is omitted this auto-paginates
   * until `k` turns are found; when provided it fetches at most that many events.
   *
   * Maps to: `ListEvents`.
   *
   * @param actorId - Actor identifier.
   * @param sessionId - Session identifier.
   * @param options - Optional `k`, branch filter, and event cap.
   * @returns A list of turns, each a list of {@link EventMessage}.
   */
  async getLastKTurns(actorId: string, sessionId: string, options?: GetLastKTurnsOptions): Promise<EventMessage[][]> {
    const k = options?.k ?? DEFAULT_K_TURNS
    const maxResults = options?.maxResults

    const filter = this._buildBranchOnlyFilter(options?.branchName, options?.includeParentBranches)

    const turns: EventMessage[][] = []
    let currentTurn: EventMessage[] = []
    let nextToken: string | undefined
    let totalFetched = 0

    while (turns.length < k) {
      let batchSize: number
      if (maxResults !== undefined) {
        const remaining = maxResults - totalFetched
        if (remaining <= 0) {
          break
        }
        batchSize = Math.min(MAX_PAGE_SIZE, remaining)
      } else {
        batchSize = MAX_PAGE_SIZE
      }

      const input: ListEventsInput = {
        memoryId: this.memoryId,
        actorId,
        sessionId,
        maxResults: batchSize,
        includePayloads: true,
      }
      if (filter) {
        input.filter = filter
      }
      if (nextToken) {
        input.nextToken = nextToken
      }

      const response = await this._client.send(new ListEventsCommand(input))
      const events = response.events ?? []

      if (events.length === 0) {
        break
      }

      totalFetched += events.length

      for (const event of events) {
        if (turns.length >= k) {
          break
        }
        for (const payloadItem of event.payload ?? []) {
          if (payloadItem.conversational) {
            const role = payloadItem.conversational.role
            if (role === MESSAGE_ROLES[0] && currentTurn.length > 0) {
              turns.push(currentTurn)
              currentTurn = []
            }
            currentTurn.push({
              role: payloadItem.conversational.role,
              content: payloadItem.conversational.content,
            })
          }
        }
      }

      nextToken = response.nextToken
      if (!nextToken) {
        break
      }
    }

    if (currentTurn.length > 0 && turns.length < k) {
      turns.push(currentTurn)
    }

    return turns.slice(0, k)
  }

  /**
   * Retrieves a specific event from short-term memory by its ID.
   *
   * Maps to: `GetEvent`.
   *
   * @param actorId - Actor identifier.
   * @param sessionId - Session identifier.
   * @param eventId - The identifier of the event to retrieve.
   * @returns The retrieved event.
   */
  async getEvent(actorId: string, sessionId: string, eventId: string): Promise<Event> {
    const response = await this._client.send(
      new GetEventCommand({
        memoryId: this.memoryId,
        actorId,
        sessionId,
        eventId,
      })
    )
    if (!response.event) {
      throw new Error('GetEvent response did not include an event')
    }
    return response.event
  }

  /**
   * Deletes a specific event from short-term memory by its ID.
   *
   * Maps to: `DeleteEvent`.
   *
   * @param actorId - Actor identifier.
   * @param sessionId - Session identifier.
   * @param eventId - The identifier of the event to delete.
   */
  async deleteEvent(actorId: string, sessionId: string, eventId: string): Promise<void> {
    await this._client.send(
      new DeleteEventCommand({
        memoryId: this.memoryId,
        actorId,
        sessionId,
        eventId,
      })
    )
  }

  // ===========================
  // Long-term memory (records)
  // ===========================

  /**
   * Creates long-term-memory records directly (the data-plane write path),
   * bypassing the strategy-driven extraction that normally produces records
   * from conversational events.
   *
   * Maps to: `BatchCreateMemoryRecords`.
   *
   * Record content is TEXT-ONLY — to persist structured data, serialize it
   * (e.g. `JSON.stringify`) into {@link CreateMemoryRecordInput.content | content.text}.
   * Each record may omit `requestIdentifier` (a UUID is generated) and
   * `timestamp` (defaults to now).
   *
   * @param records - The records to create. Must be non-empty.
   * @param options - Optional idempotency token.
   * @returns The successful and failed record results from the batch.
   * @throws Error if `records` is empty.
   */
  async createMemoryRecords(
    records: CreateMemoryRecordInput[],
    options?: CreateMemoryRecordsOptions
  ): Promise<CreateMemoryRecordsResult> {
    if (records.length === 0) {
      throw new Error('At least one record is required')
    }

    const sdkRecords: MemoryRecordCreateInput[] = records.map((record) => {
      const sdkRecord: MemoryRecordCreateInput = {
        requestIdentifier: record.requestIdentifier ?? randomUUID(),
        namespaces: record.namespaces,
        content: { text: record.content.text },
        timestamp: record.timestamp ?? new Date(),
      }
      if (record.memoryStrategyId !== undefined) {
        sdkRecord.memoryStrategyId = record.memoryStrategyId
      }
      if (record.metadata !== undefined) {
        sdkRecord.metadata = record.metadata
      }
      return sdkRecord
    })

    const input: BatchCreateMemoryRecordsInput = {
      memoryId: this.memoryId,
      records: sdkRecords,
    }
    if (options?.clientToken !== undefined) {
      input.clientToken = options.clientToken
    }

    const response = await this._client.send(new BatchCreateMemoryRecordsCommand(input))
    return {
      successfulRecords: response.successfulRecords ?? [],
      failedRecords: response.failedRecords ?? [],
    }
  }

  /**
   * Performs a semantic search against long-term memory.
   *
   * Maps to: `RetrieveMemoryRecords`.
   *
   * Exactly one of `namespace`, `namespacePath`, or the deprecated
   * `namespacePrefix` must be provided via `options`.
   *
   * @param query - The semantic search query.
   * @param options - Search controls (topK, strategy, namespace, filters, ...).
   * @returns The matching memory-record summaries, ordered by relevance.
   * @throws Error if more than {@link MAX_METADATA_FILTERS} filters are supplied.
   */
  async searchLongTermMemories(query: string, options?: SearchLongTermMemoriesOptions): Promise<MemoryRecordSummary[]> {
    const metadataFilters = options?.metadataFilters
    if (metadataFilters !== undefined && metadataFilters.length > MAX_METADATA_FILTERS) {
      throw new Error(
        `metadataFilters supports a maximum of ${MAX_METADATA_FILTERS} expressions; received ${metadataFilters.length}.`
      )
    }

    const resolvedNamespace = resolveNamespacePrefixDeprecation(options?.namespacePrefix, options?.namespace)
    const nsParams = buildNamespaceParams(resolvedNamespace, options?.namespacePath)

    const searchCriteria: SearchCriteria = {
      searchQuery: query,
      topK: options?.topK ?? DEFAULT_TOP_K,
    }
    if (options?.strategyId !== undefined) {
      searchCriteria.memoryStrategyId = options.strategyId
    }
    if (metadataFilters && metadataFilters.length > 0) {
      searchCriteria.metadataFilters = metadataFilters
    }

    const input: RetrieveMemoryRecordsInput = {
      memoryId: this.memoryId,
      searchCriteria,
      maxResults: options?.maxResults ?? DEFAULT_SEARCH_MAX_RESULTS,
      ...nsParams,
    }

    const response = await this._client.send(new RetrieveMemoryRecordsCommand(input))
    return response.memoryRecordSummaries ?? []
  }

  /**
   * Lists long-term memory records in a namespace without a semantic query,
   * auto-paginating up to `maxResults`.
   *
   * Maps to: `ListMemoryRecords`.
   *
   * Exactly one of `namespace`, `namespacePath`, or the deprecated
   * `namespacePrefix` must be provided via `options`.
   *
   * @param options - Namespace, strategy, and pagination controls.
   * @returns The matching memory-record summaries.
   */
  async listLongTermMemoryRecords(options?: ListLongTermMemoryRecordsOptions): Promise<MemoryRecordSummary[]> {
    const resolvedNamespace = resolveNamespacePrefixDeprecation(options?.namespacePrefix, options?.namespace)
    const nsParams = buildNamespaceParams(resolvedNamespace, options?.namespacePath)
    const maxResults = options?.maxResults ?? DEFAULT_LIST_MEMORY_RECORDS_MAX_RESULTS

    const allRecords: MemoryRecordSummary[] = []
    let nextToken: string | undefined
    let iterations = 0

    while (iterations < MAX_PAGINATION_ITERATIONS) {
      iterations += 1

      const input: ListMemoryRecordsInput = {
        memoryId: this.memoryId,
        ...nsParams,
      }
      if (options?.strategyId !== undefined) {
        input.memoryStrategyId = options.strategyId
      }
      if (nextToken) {
        input.nextToken = nextToken
      }

      const response = await this._client.send(new ListMemoryRecordsCommand(input))
      // The service returns `memoryRecordSummaries`; tolerate a `memoryRecords`
      // key for forward/backward compatibility.
      const responseRecords = response as typeof response & { memoryRecords?: MemoryRecordSummary[] }
      const records = responseRecords.memoryRecords?.length
        ? responseRecords.memoryRecords
        : (response.memoryRecordSummaries ?? [])

      allRecords.push(...records)

      nextToken = response.nextToken
      if (!nextToken || allRecords.length >= maxResults) {
        break
      }
    }

    return allRecords.slice(0, maxResults)
  }

  /**
   * Retrieves a specific long-term memory record by its ID.
   *
   * Maps to: `GetMemoryRecord`.
   *
   * @param recordId - The identifier of the memory record to retrieve.
   * @returns The memory record.
   */
  async getMemoryRecord(recordId: string): Promise<MemoryRecord> {
    const response = await this._client.send(
      new GetMemoryRecordCommand({
        memoryId: this.memoryId,
        memoryRecordId: recordId,
      })
    )
    if (!response.memoryRecord) {
      throw new Error('GetMemoryRecord response did not include a memory record')
    }
    return response.memoryRecord
  }

  /**
   * Deletes a specific long-term memory record by its ID.
   *
   * Maps to: `DeleteMemoryRecord`.
   *
   * @param recordId - The identifier of the memory record to delete.
   */
  async deleteMemoryRecord(recordId: string): Promise<void> {
    await this._client.send(
      new DeleteMemoryRecordCommand({
        memoryId: this.memoryId,
        memoryRecordId: recordId,
      })
    )
  }

  /**
   * Deletes all long-term memory records within a namespace.
   *
   * Paginates `ListMemoryRecords` for the namespace then issues
   * `BatchDeleteMemoryRecords` in chunks of {@link BATCH_DELETE_CHUNK_SIZE}.
   *
   * Note: this deletes ALL records in the namespace. (The Python SDK silently
   * caps deletion at 10 records due to its default page size; deleting every
   * record here is a deliberate, documented divergence.)
   *
   * @param namespace - The exact-match namespace to delete records from.
   * @returns The aggregated successful and failed deletion results.
   */
  async deleteAllLongTermMemoriesInNamespace(namespace: string): Promise<BatchDeleteResult> {
    const records = await this.listLongTermMemoryRecords({ namespace, maxResults: Number.MAX_SAFE_INTEGER })

    if (records.length === 0) {
      return { successfulRecords: [], failedRecords: [] }
    }

    const deleteInputs: MemoryRecordDeleteInput[] = records.map((record) => ({
      memoryRecordId: record.memoryRecordId,
    }))

    const allSuccessful: unknown[] = []
    const allFailed: unknown[] = []

    for (let i = 0; i < deleteInputs.length; i += BATCH_DELETE_CHUNK_SIZE) {
      const chunk = deleteInputs.slice(i, i + BATCH_DELETE_CHUNK_SIZE)
      const response = await this._client.send(
        new BatchDeleteMemoryRecordsCommand({
          memoryId: this.memoryId,
          records: chunk,
        })
      )
      allSuccessful.push(...(response.successfulRecords ?? []))
      allFailed.push(...(response.failedRecords ?? []))
    }

    return { successfulRecords: allSuccessful, failedRecords: allFailed }
  }

  // ===========================
  // Turn orchestration
  // ===========================

  /**
   * Processes a conversational turn end-to-end: retrieves relevant long-term
   * memories, invokes an LLM callback to produce the assistant response, then
   * persists the USER + ASSISTANT turn to short-term memory.
   *
   * This is a framework-agnostic convenience that composes the existing public
   * {@link MemorySessionManager.searchLongTermMemories} and
   * {@link MemorySessionManager.addTurns} methods; it issues no new SDK calls.
   * Framework integrations (e.g. LangGraph) typically orchestrate the LLM
   * in-graph and call `searchLongTermMemories` + `addTurns` directly instead.
   *
   * For each entry in `options.retrievalConfig`, the namespace template key is
   * resolved by substituting `{actorId}`, `{sessionId}`, `{strategyId}` and
   * `{memoryStrategyId}` (the latter two from the config's `strategyId`, or the
   * empty string), a semantic search is run, and results are filtered by the
   * config's `relevanceScore` (a value of `0` or less disables filtering). When
   * a config supplies a `retrievalQuery`, it is prepended to the user input to
   * form the search query (`"${retrievalQuery} ${userInput}"`); a record whose
   * score is missing is treated as meeting the threshold and is retained.
   *
   * @param actorId - Actor identifier.
   * @param sessionId - Session identifier.
   * @param userInput - The user's message for this turn.
   * @param options - Retrieval config, LLM callback, and optional event details.
   * @returns The retrieved memories, the assistant response, and the stored event.
   * @throws Error if the LLM callback does not return a string.
   */
  async processTurnWithLlm(
    actorId: string,
    sessionId: string,
    userInput: string,
    options: ProcessTurnWithLlmOptions
  ): Promise<ProcessTurnResult> {
    const retrievalConfig = options.retrievalConfig ?? {}

    const memories: MemoryRecordSummary[] = []
    for (const [namespaceTemplate, cfg] of Object.entries(retrievalConfig)) {
      const strategyId = cfg.strategyId ?? ''
      const namespace = namespaceTemplate
        .replace(/\{actorId\}/g, actorId)
        .replace(/\{sessionId\}/g, sessionId)
        .replace(/\{strategyId\}/g, strategyId)
        .replace(/\{memoryStrategyId\}/g, strategyId)

      const searchQuery = cfg.retrievalQuery ? `${cfg.retrievalQuery} ${userInput}` : userInput
      const records = await this.searchLongTermMemories(searchQuery, {
        namespace,
        topK: cfg.topK ?? DEFAULT_RETRIEVAL_TOP_K,
        ...(cfg.strategyId ? { strategyId: cfg.strategyId } : {}),
      })

      const threshold = cfg.relevanceScore ?? DEFAULT_RELEVANCE_SCORE
      for (const record of records) {
        // A missing score defaults to the threshold itself so the record is
        // retained (matching the Python core's `record.get(..., relevance_score)`).
        const score = record.score ?? threshold
        if (threshold <= 0 || score >= threshold) {
          memories.push(record)
        }
      }
    }

    const response = await options.llmCallback(userInput, memories)
    if (typeof response !== 'string') {
      throw new Error('llmCallback must return a string, got: ' + typeof response)
    }

    const event = await this.addTurns(
      actorId,
      sessionId,
      [
        { type: 'conversational', text: userInput, role: 'USER' },
        { type: 'conversational', text: response, role: 'ASSISTANT' },
      ],
      {
        ...(options.eventTimestamp ? { eventTimestamp: options.eventTimestamp } : {}),
        ...(options.metadata ? { metadata: options.metadata } : {}),
      }
    )

    return { memories, response, event }
  }

  // ===========================
  // Actors & sessions
  // ===========================

  /**
   * Lists all actors that have events in this memory resource.
   *
   * Maps to: `ListActors` (auto-paginated).
   *
   * @returns The actor summaries.
   */
  async listActors(): Promise<ActorSummary[]> {
    const allActors: ActorSummary[] = []
    let nextToken: string | undefined
    let iterations = 0

    while (iterations < MAX_PAGINATION_ITERATIONS) {
      iterations += 1

      const response = await this._client.send(
        new ListActorsCommand({
          memoryId: this.memoryId,
          ...(nextToken && { nextToken }),
        })
      )
      allActors.push(...(response.actorSummaries ?? []))

      nextToken = response.nextToken
      if (!nextToken) {
        break
      }
    }

    return allActors
  }

  /**
   * Lists all sessions for a specific actor in this memory resource.
   *
   * Maps to: `ListSessions` (auto-paginated).
   *
   * @param actorId - Actor identifier.
   * @returns The session summaries.
   */
  async listActorSessions(actorId: string): Promise<SessionSummary[]> {
    const allSessions: SessionSummary[] = []
    let nextToken: string | undefined
    let iterations = 0

    while (iterations < MAX_PAGINATION_ITERATIONS) {
      iterations += 1

      const response = await this._client.send(
        new ListSessionsCommand({
          memoryId: this.memoryId,
          actorId,
          ...(nextToken && { nextToken }),
        })
      )
      allSessions.push(...(response.sessionSummaries ?? []))

      nextToken = response.nextToken
      if (!nextToken) {
        break
      }
    }

    return allSessions
  }

  /**
   * Creates a local {@link MemorySession} handle for an actor/session.
   *
   * This performs no network call or provisioning — it simply binds an
   * actor/session pair to this manager. A random session id is generated when
   * one is not supplied.
   *
   * @param actorId - Actor identifier.
   * @param sessionId - Optional session identifier; a UUID is generated if omitted.
   * @returns A {@link MemorySession} bound to this manager.
   */
  createMemorySession(actorId: string, sessionId?: string): MemorySession {
    const resolvedSessionId = sessionId ?? randomUUID()
    return new MemorySession(this, actorId, resolvedSessionId)
  }

  // ===========================
  // Private helpers
  // ===========================

  /** Builds the `ListEvents` filter from branch and metadata options. */
  private _buildListEventsFilter(options?: ListEventsOptions): FilterInput | undefined {
    const filter: FilterInput = {}

    if (options?.branchName && options.branchName !== MAIN_BRANCH_NAME) {
      filter.branch = {
        name: options.branchName,
        includeParentBranches: options.includeParentBranches ?? false,
      }
    }

    if (options?.eventMetadata && options.eventMetadata.length > 0) {
      filter.eventMetadata = options.eventMetadata
    }

    return filter.branch || filter.eventMetadata ? filter : undefined
  }

  /** Builds a branch-only `ListEvents` filter (used by `getLastKTurns`). */
  private _buildBranchOnlyFilter(branchName?: string, includeParentBranches?: boolean): FilterInput | undefined {
    if (branchName && branchName !== MAIN_BRANCH_NAME) {
      return {
        branch: {
          name: branchName,
          includeParentBranches: includeParentBranches ?? false,
        },
      }
    }
    return undefined
  }

  /** Auto-paginates every event in a session (used by `listBranches`). */
  private async _listAllEvents(actorId: string, sessionId: string): Promise<Event[]> {
    const allEvents: Event[] = []
    let nextToken: string | undefined
    let iterations = 0

    while (iterations < MAX_PAGINATION_ITERATIONS) {
      iterations += 1

      const input: ListEventsInput = {
        memoryId: this.memoryId,
        actorId,
        sessionId,
        maxResults: MAX_PAGE_SIZE,
      }
      if (nextToken) {
        input.nextToken = nextToken
      }

      const response = await this._client.send(new ListEventsCommand(input))
      const events = response.events ?? []

      if (events.length === 0) {
        break
      }

      allEvents.push(...events)

      nextToken = response.nextToken
      if (!nextToken) {
        break
      }
    }

    return allEvents
  }
}

/**
 * A per-(actor, session) handle that delegates operations to a
 * {@link MemorySessionManager}, omitting the actor/session arguments.
 *
 * @example
 * ```typescript
 * const session = manager.createMemorySession('user-1')
 * await session.addTurns([{ type: 'conversational', text: 'Hi', role: 'USER' }])
 * const turns = await session.getLastKTurns()
 * ```
 */
export class MemorySession {
  /** The AgentCore Memory resource identifier this session belongs to. */
  readonly memoryId: string
  /** The actor identifier bound to this session. */
  readonly actorId: string
  /** The session identifier. */
  readonly sessionId: string

  private _manager: MemorySessionManager

  /**
   * Creates a {@link MemorySession}. Prefer
   * {@link MemorySessionManager.createMemorySession} over constructing directly.
   *
   * @param manager - The manager that performs the underlying operations.
   * @param actorId - Actor identifier.
   * @param sessionId - Session identifier.
   */
  constructor(manager: MemorySessionManager, actorId: string, sessionId: string) {
    this._manager = manager
    this.memoryId = manager.memoryId
    this.actorId = actorId
    this.sessionId = sessionId
  }

  /** Delegates to {@link MemorySessionManager.addTurns}. */
  addTurns(messages: InputMessage[], options?: AddTurnsOptions): Promise<Event> {
    return this._manager.addTurns(this.actorId, this.sessionId, messages, options)
  }

  /** Delegates to {@link MemorySessionManager.forkConversation}. */
  forkConversation(options: ForkConversationOptions): Promise<Event> {
    return this._manager.forkConversation(this.actorId, this.sessionId, options)
  }

  /** Delegates to {@link MemorySessionManager.listEvents}. */
  listEvents(options?: ListEventsOptions): Promise<Event[]> {
    return this._manager.listEvents(this.actorId, this.sessionId, options)
  }

  /** Delegates to {@link MemorySessionManager.listBranches}. */
  listBranches(): Promise<BranchSummary[]> {
    return this._manager.listBranches(this.actorId, this.sessionId)
  }

  /** Delegates to {@link MemorySessionManager.getLastKTurns}. */
  getLastKTurns(options?: GetLastKTurnsOptions): Promise<EventMessage[][]> {
    return this._manager.getLastKTurns(this.actorId, this.sessionId, options)
  }

  /** Delegates to {@link MemorySessionManager.getEvent}. */
  getEvent(eventId: string): Promise<Event> {
    return this._manager.getEvent(this.actorId, this.sessionId, eventId)
  }

  /** Delegates to {@link MemorySessionManager.deleteEvent}. */
  deleteEvent(eventId: string): Promise<void> {
    return this._manager.deleteEvent(this.actorId, this.sessionId, eventId)
  }

  /** Delegates to {@link MemorySessionManager.searchLongTermMemories}. */
  searchLongTermMemories(query: string, options?: SearchLongTermMemoriesOptions): Promise<MemoryRecordSummary[]> {
    return this._manager.searchLongTermMemories(query, options)
  }

  /** Delegates to {@link MemorySessionManager.listLongTermMemoryRecords}. */
  listLongTermMemoryRecords(options?: ListLongTermMemoryRecordsOptions): Promise<MemoryRecordSummary[]> {
    return this._manager.listLongTermMemoryRecords(options)
  }

  /** Delegates to {@link MemorySessionManager.getMemoryRecord}. */
  getMemoryRecord(recordId: string): Promise<MemoryRecord> {
    return this._manager.getMemoryRecord(recordId)
  }

  /** Delegates to {@link MemorySessionManager.deleteMemoryRecord}. */
  deleteMemoryRecord(recordId: string): Promise<void> {
    return this._manager.deleteMemoryRecord(recordId)
  }

  /** Delegates to {@link MemorySessionManager.processTurnWithLlm}. */
  processTurnWithLlm(userInput: string, options: ProcessTurnWithLlmOptions): Promise<ProcessTurnResult> {
    return this._manager.processTurnWithLlm(this.actorId, this.sessionId, userInput, options)
  }

  /** Returns an {@link Actor} handle for this session's actor. */
  getActor(): Actor {
    return new Actor(this._manager, this.actorId)
  }
}

/**
 * A per-actor handle that delegates actor-scoped operations to a
 * {@link MemorySessionManager}.
 */
export class Actor {
  /** The actor identifier. */
  readonly actorId: string

  private _manager: MemorySessionManager

  /**
   * Creates an {@link Actor} handle.
   *
   * @param manager - The manager that performs the underlying operations.
   * @param actorId - Actor identifier.
   */
  constructor(manager: MemorySessionManager, actorId: string) {
    this._manager = manager
    this.actorId = actorId
  }

  /** Delegates to {@link MemorySessionManager.listActorSessions}. */
  listSessions(): Promise<SessionSummary[]> {
    return this._manager.listActorSessions(this.actorId)
  }
}
