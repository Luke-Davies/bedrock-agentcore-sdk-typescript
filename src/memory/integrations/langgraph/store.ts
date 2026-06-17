/**
 * A LangGraph {@link BaseStore} backed by AWS Bedrock AgentCore Memory's
 * long-term-memory records.
 *
 * This adapts the AgentCore data-plane ({@link MemorySessionManager}) to the
 * LangGraph store contract so a graph's long-term memory (the
 * `get`/`put`/`search`/`delete`/`listNamespaces` operations) is persisted as
 * AgentCore memory records.
 *
 * Importing this module requires the optional peer
 * `@langchain/langgraph-checkpoint` to be installed.
 *
 * ## Storage model & caveats
 *
 * LangGraph stores arbitrary JSON objects keyed by `(namespace, key)`, whereas
 * an AgentCore memory record holds TEXT-ONLY content, an auto-assigned
 * `memoryRecordId`, and a list of namespace strings. The mapping is therefore:
 *
 * - **Namespace**: a LangGraph `string[]` namespace is joined with `'/'` into a
 *   single AgentCore namespace string (and split back on read).
 * - **Value**: serialized with `JSON.stringify` into the record's text content.
 *   On read it is parsed back; if parsing fails the raw text is surfaced under a
 *   `text` field.
 * - **Key**: AgentCore assigns its own `memoryRecordId`, which becomes the
 *   LangGraph `key` on read. The caller-supplied LangGraph key is preserved in
 *   record metadata under {@link LG_KEY_METADATA_KEY} (`lgKey`) for traceability
 *   — it is NOT used to address the record. As a consequence `put` does not
 *   overwrite a prior value for the same logical key; it appends a new record.
 *   Callers needing strict key-addressable semantics should treat `key` on
 *   returned items as the canonical id (e.g. for subsequent `get`/`delete`).
 * - **listNamespaces**: best-effort — AgentCore exposes no namespace-listing
 *   API, so this lists records under the requested prefix and derives the
 *   distinct namespaces, then applies prefix/suffix/maxDepth client-side. It is
 *   bounded by the number of records listed and is not exhaustive for very
 *   large namespaces.
 */
import { BaseStore } from '@langchain/langgraph-checkpoint'
import type {
  GetOperation,
  Item,
  ListNamespacesOperation,
  Operation,
  OperationResults,
  PutOperation,
  SearchItem,
  SearchOperation,
} from '@langchain/langgraph-checkpoint'
import type { MemoryRecord, MemoryRecordSummary } from '../../types.js'
import type { MemorySessionManager } from '../../client.js'
import type { MemoryMetadataFilter } from '../../types.js'
import { filterByRelevance, resolveRetrievalConfig } from '../_core/config.js'
import type { CoreRetrievalConfig, ResolvedRetrievalConfig } from '../_core/config.js'

/** Metadata key under which the originating LangGraph key is preserved. */
export const LG_KEY_METADATA_KEY = 'lgKey'

/**
 * Configuration for an {@link AgentCoreMemoryStore}.
 */
export interface AgentCoreMemoryStoreConfig {
  /** The data-plane manager used for all record operations. */
  manager: MemorySessionManager
  /**
   * Optional actor identifier recorded in metadata for traceability. Not used
   * to scope reads/writes (namespaces fully determine scope).
   */
  actorId?: string | undefined
  /**
   * Optional memory-strategy identifier applied to record creation and
   * retrieval.
   */
  strategyId?: string | undefined
  /**
   * Retrieval defaults applied to {@link AgentCoreMemoryStore.search}. The
   * `relevanceScore` threshold is applied CLIENT-SIDE after retrieval.
   */
  retrieval?: CoreRetrievalConfig | undefined
}

/**
 * A LangGraph {@link BaseStore} persisting items as AgentCore memory records.
 *
 * @example
 * ```typescript
 * import { MemorySessionManager } from 'bedrock-agentcore/memory'
 * import { AgentCoreMemoryStore } from 'bedrock-agentcore/memory/langgraph'
 *
 * const manager = new MemorySessionManager({ memoryId: 'mem-123' })
 * const store = new AgentCoreMemoryStore({ manager })
 *
 * await store.put(['users', 'u1'], 'profile', { name: 'Ada' })
 * const hits = await store.search(['users', 'u1'], { query: 'who is the user?' })
 * ```
 */
export class AgentCoreMemoryStore extends BaseStore {
  private readonly _manager: MemorySessionManager
  private readonly _actorId: string | undefined
  private readonly _strategyId: string | undefined
  private readonly _retrieval: CoreRetrievalConfig | undefined

  /**
   * Creates an {@link AgentCoreMemoryStore}.
   *
   * @param config - The manager and optional actor/strategy/retrieval settings.
   */
  constructor(config: AgentCoreMemoryStoreConfig) {
    super()
    this._manager = config.manager
    this._actorId = config.actorId
    this._strategyId = config.strategyId
    this._retrieval = config.retrieval
  }

  /**
   * Retrieves a single item by its AgentCore `memoryRecordId`.
   *
   * Returns `null` when the record does not exist (the underlying
   * `ResourceNotFoundException` is swallowed), matching the LangGraph contract.
   *
   * @param namespace - The hierarchical namespace (used for the returned item).
   * @param key - The AgentCore `memoryRecordId` (see the class-level caveat).
   * @returns The item, or `null` if not found.
   */
  override async get(namespace: string[], key: string): Promise<Item | null> {
    let record: MemoryRecord
    try {
      record = await this._manager.getMemoryRecord(key)
    } catch (error) {
      if (this._isNotFound(error)) {
        return null
      }
      throw error
    }
    return this._recordToItem(record, namespace)
  }

  /**
   * Searches for items within a namespace prefix.
   *
   * When `options.query` is provided, a semantic search
   * (`searchLongTermMemories`) is performed; otherwise records are listed
   * (`listLongTermMemoryRecords`). Results are mapped to {@link SearchItem}s and
   * filtered by the configured client-side relevance threshold.
   *
   * @param namespacePrefix - The namespace prefix to search within.
   * @param options - Search options (`query`, `limit`, `filter`).
   * @returns The matching items, highest-scoring first for semantic search.
   */
  override async search(
    namespacePrefix: string[],
    options?: {
      filter?: Record<string, unknown>
      limit?: number
      offset?: number
      query?: string
    }
  ): Promise<SearchItem[]> {
    const resolved = this._resolveRetrieval()
    const namespacePath = this._namespaceToPath(namespacePrefix)
    const limit = options?.limit ?? resolved.topK
    const metadataFilters = this._buildMetadataFilters(options?.filter)

    if (options?.query !== undefined && options.query !== '') {
      const searchOptions: Parameters<MemorySessionManager['searchLongTermMemories']>[1] = {
        namespacePath,
        topK: limit,
        maxResults: limit,
      }
      if (resolved.strategyId !== undefined) {
        searchOptions.strategyId = resolved.strategyId
      }
      if (metadataFilters.length > 0) {
        searchOptions.metadataFilters = metadataFilters
      }
      const records = (await this._manager.searchLongTermMemories(
        options.query,
        searchOptions
      )) as MemoryRecordSummary[]
      // The relevance threshold only applies to scored (semantic) results.
      const filtered = filterByRelevance(records, resolved.relevanceScore)
      return filtered.map((record) => this._recordToSearchItem(record, namespacePrefix))
    }

    const listOptions: Parameters<MemorySessionManager['listLongTermMemoryRecords']>[0] = {
      namespacePath,
      maxResults: limit,
    }
    if (resolved.strategyId !== undefined) {
      listOptions.strategyId = resolved.strategyId
    }
    const listed = (await this._manager.listLongTermMemoryRecords(listOptions)) as MemoryRecordSummary[]
    return listed.map((record) => this._recordToSearchItem(record, namespacePrefix))
  }

  /**
   * Stores an item as a new AgentCore memory record.
   *
   * The `value` is serialized with `JSON.stringify` into the record's text
   * content, the LangGraph `key` is preserved in metadata under
   * {@link LG_KEY_METADATA_KEY}, and `namespace.join('/')` becomes the record's
   * single namespace. See the class-level caveat: this appends a record rather
   * than overwriting by logical key.
   *
   * @param namespace - The hierarchical namespace.
   * @param key - The logical LangGraph key (stored in metadata).
   * @param value - The JSON-serializable value to store.
   */
  override async put(namespace: string[], key: string, value: Record<string, unknown>): Promise<void> {
    const namespacePath = this._namespaceToPath(namespace)
    const record: Parameters<MemorySessionManager['createMemoryRecords']>[0][number] = {
      namespaces: [namespacePath],
      content: { text: JSON.stringify(value) },
      metadata: { [LG_KEY_METADATA_KEY]: { stringValue: key } },
    }
    if (this._strategyId !== undefined) {
      record.memoryStrategyId = this._strategyId
    }
    if (this._actorId !== undefined) {
      record.metadata = { ...record.metadata, actorId: { stringValue: this._actorId } }
    }
    await this._manager.createMemoryRecords([record])
  }

  /**
   * Deletes an item by its AgentCore `memoryRecordId`.
   *
   * @param _namespace - Unused (records are addressed by id, not namespace).
   * @param key - The AgentCore `memoryRecordId`.
   */
  override async delete(_namespace: string[], key: string): Promise<void> {
    await this._manager.deleteMemoryRecord(key)
  }

  /**
   * Lists distinct namespaces (best-effort) under a prefix.
   *
   * AgentCore exposes no namespace-listing API, so this lists records under the
   * requested prefix, derives their distinct namespaces, and applies
   * prefix/suffix/maxDepth filtering client-side. It is bounded by the number
   * of records listed and is not exhaustive for very large namespaces.
   *
   * @param options - Prefix/suffix/maxDepth/limit/offset filters.
   * @returns The distinct namespace paths matching the filters.
   */
  override async listNamespaces(options?: {
    prefix?: string[]
    suffix?: string[]
    maxDepth?: number
    limit?: number
    offset?: number
  }): Promise<string[][]> {
    const prefix = options?.prefix ?? []
    const namespacePath = prefix.length > 0 ? this._namespaceToPath(prefix) : ''

    const listOptions: Parameters<MemorySessionManager['listLongTermMemoryRecords']>[0] =
      namespacePath === '' ? { namespacePath: '/' } : { namespacePath }
    const records = (await this._manager.listLongTermMemoryRecords(listOptions)) as MemoryRecordSummary[]

    const seen = new Set<string>()
    const namespaces: string[][] = []
    for (const record of records) {
      for (const ns of record.namespaces ?? []) {
        let parts = this._pathToNamespace(ns)
        if (options?.maxDepth !== undefined && parts.length > options.maxDepth) {
          parts = parts.slice(0, options.maxDepth)
        }
        if (!this._matchesPrefix(parts, options?.prefix) || !this._matchesSuffix(parts, options?.suffix)) {
          continue
        }
        const dedupeKey = parts.join(' ')
        if (!seen.has(dedupeKey)) {
          seen.add(dedupeKey)
          namespaces.push(parts)
        }
      }
    }

    const offset = options?.offset ?? 0
    const limit = options?.limit ?? namespaces.length
    return namespaces.slice(offset, offset + limit)
  }

  /**
   * Executes a batch of operations as a sequential fan-out over the convenience
   * methods, returning results positionally aligned with `operations`.
   *
   * @param operations - The operations to execute.
   * @returns The per-operation results, in the same order as `operations`.
   */
  async batch<Op extends readonly Operation[]>(operations: Op): Promise<OperationResults<Op>> {
    const results: unknown[] = []
    for (const operation of operations) {
      if (this._isPutOperation(operation)) {
        if (operation.value === null) {
          await this.delete(operation.namespace, operation.key)
        } else {
          await this.put(operation.namespace, operation.key, operation.value)
        }
        results.push(undefined)
      } else if (this._isSearchOperation(operation)) {
        const searchOptions: Parameters<AgentCoreMemoryStore['search']>[1] = {}
        if (operation.filter !== undefined) {
          searchOptions.filter = operation.filter
        }
        if (operation.limit !== undefined) {
          searchOptions.limit = operation.limit
        }
        if (operation.offset !== undefined) {
          searchOptions.offset = operation.offset
        }
        if (operation.query !== undefined) {
          searchOptions.query = operation.query
        }
        results.push(await this.search(operation.namespacePrefix, searchOptions))
      } else if (this._isListNamespacesOperation(operation)) {
        results.push(await this._batchListNamespaces(operation))
      } else {
        const getOp = operation as GetOperation
        results.push(await this.get(getOp.namespace, getOp.key))
      }
    }
    return results as OperationResults<Op>
  }

  // ===========================
  // Private helpers
  // ===========================

  /**
   * Resolves the retrieval config, defaulting the strategy to the store-level
   * `strategyId` when the retrieval config does not specify one.
   */
  private _resolveRetrieval(): ResolvedRetrievalConfig {
    const base: CoreRetrievalConfig = { ...this._retrieval }
    if (base.strategyId === undefined && this._strategyId !== undefined) {
      base.strategyId = this._strategyId
    }
    return resolveRetrievalConfig(base)
  }

  /** Joins a LangGraph namespace array into an AgentCore namespace string. */
  private _namespaceToPath(namespace: string[]): string {
    return namespace.join('/')
  }

  /** Splits an AgentCore namespace string into a LangGraph namespace array. */
  private _pathToNamespace(path: string): string[] {
    return path.split('/').filter((part) => part !== '')
  }

  /** Detects an AgentCore "not found" error. */
  private _isNotFound(error: unknown): boolean {
    return (
      typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'ResourceNotFoundException'
    )
  }

  /** Parses a record's text content into a value object. */
  private _parseContent(record: MemoryRecord | MemoryRecordSummary): Record<string, unknown> {
    const text = record.content?.text ?? ''
    try {
      const parsed: unknown = JSON.parse(text)
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
      return { value: parsed }
    } catch {
      return { text }
    }
  }

  /** Maps a record to a LangGraph {@link Item}. */
  private _recordToItem(record: MemoryRecord | MemoryRecordSummary, namespace: string[]): Item {
    const createdAt = record.createdAt ?? new Date(0)
    const itemNamespace = record.namespaces?.[0] ? this._pathToNamespace(record.namespaces[0]) : namespace
    return {
      value: this._parseContent(record),
      key: record.memoryRecordId ?? '',
      namespace: itemNamespace,
      createdAt,
      // AgentCore records expose only createdAt; reuse it as updatedAt.
      updatedAt: createdAt,
    }
  }

  /** Maps a record summary to a LangGraph {@link SearchItem}. */
  private _recordToSearchItem(record: MemoryRecordSummary, namespace: string[]): SearchItem {
    const item = this._recordToItem(record, namespace)
    if (record.score !== undefined) {
      return { ...item, score: record.score }
    }
    return item
  }

  /**
   * Builds metadata filter expressions from a LangGraph `filter` map. Only
   * plain string equality is supported; non-string values are ignored (the
   * service only indexes string/number/datetime/string-list metadata and the
   * convenience filter surface here is intentionally limited to string `EQUALS`).
   */
  private _buildMetadataFilters(filter?: Record<string, unknown>): MemoryMetadataFilter[] {
    if (!filter) {
      return []
    }
    const filters: MemoryMetadataFilter[] = []
    for (const [key, value] of Object.entries(filter)) {
      if (typeof value === 'string') {
        filters.push({
          left: { metadataKey: key },
          operator: 'EQUALS_TO',
          right: { metadataValue: { stringValue: value } },
        })
      }
    }
    return filters
  }

  /** Whether `parts` starts with `prefix`. */
  private _matchesPrefix(parts: string[], prefix?: string[]): boolean {
    if (!prefix || prefix.length === 0) {
      return true
    }
    if (prefix.length > parts.length) {
      return false
    }
    return prefix.every((segment, index) => segment === '*' || segment === parts[index])
  }

  /** Whether `parts` ends with `suffix`. */
  private _matchesSuffix(parts: string[], suffix?: string[]): boolean {
    if (!suffix || suffix.length === 0) {
      return true
    }
    if (suffix.length > parts.length) {
      return false
    }
    const offset = parts.length - suffix.length
    return suffix.every((segment, index) => segment === '*' || segment === parts[offset + index])
  }

  /** Runs {@link listNamespaces} for a batch {@link ListNamespacesOperation}. */
  private _batchListNamespaces(operation: ListNamespacesOperation): Promise<string[][]> {
    const options: Parameters<AgentCoreMemoryStore['listNamespaces']>[0] = {
      limit: operation.limit,
      offset: operation.offset,
    }
    if (operation.maxDepth !== undefined) {
      options.maxDepth = operation.maxDepth
    }
    for (const condition of operation.matchConditions ?? []) {
      const path = condition.path.map((segment) => String(segment))
      if (condition.matchType === 'prefix') {
        options.prefix = path
      } else {
        options.suffix = path
      }
    }
    return this.listNamespaces(options)
  }

  /** Narrows an operation to a {@link PutOperation}. */
  private _isPutOperation(operation: Operation): operation is PutOperation {
    return 'value' in operation && 'key' in operation && 'namespace' in operation
  }

  /** Narrows an operation to a {@link SearchOperation}. */
  private _isSearchOperation(operation: Operation): operation is SearchOperation {
    return 'namespacePrefix' in operation
  }

  /** Narrows an operation to a {@link ListNamespacesOperation}. */
  private _isListNamespacesOperation(operation: Operation): operation is ListNamespacesOperation {
    return 'limit' in operation && 'offset' in operation && !('namespacePrefix' in operation)
  }
}
