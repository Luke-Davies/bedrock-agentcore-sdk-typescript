/**
 * Constants for the Bedrock AgentCore Memory data plane.
 *
 * Only data-plane defaults that a running agent relies on are defined here.
 * Control-plane constants (strategy types, status enums, namespace templates,
 * configuration wrapper keys) are intentionally omitted from this SDK surface.
 */

/**
 * Conversation roles supported on an event payload.
 *
 * Mirrors the AWS SDK `Role` enum (`USER` | `ASSISTANT` | `TOOL` | `OTHER`).
 */
export const MESSAGE_ROLES = ['USER', 'ASSISTANT', 'TOOL', 'OTHER'] as const

/**
 * Default number of top-scoring records returned by a long-term-memory
 * semantic search ({@link MemorySessionManager.searchLongTermMemories}).
 */
export const DEFAULT_TOP_K = 3

/**
 * Default number of top-scoring records retrieved per namespace by
 * {@link MemorySessionManager.processTurnWithLlm} when a
 * {@link RetrievalConfig} omits `topK`. Matches the Python SDK
 * `RetrievalConfig.top_k` default.
 */
export const DEFAULT_RETRIEVAL_TOP_K = 10

/**
 * Default minimum relevance score applied by
 * {@link MemorySessionManager.processTurnWithLlm} when a
 * {@link RetrievalConfig} omits `relevanceScore`. Matches the Python SDK core
 * `RetrievalConfig.relevance_score` default of `0.0` (no relevance filtering).
 */
export const DEFAULT_RELEVANCE_SCORE = 0.0

/**
 * Default maximum number of records returned by a long-term-memory semantic
 * search ({@link MemorySessionManager.searchLongTermMemories}).
 */
export const DEFAULT_SEARCH_MAX_RESULTS = 20

/**
 * Default maximum number of records returned when listing long-term-memory
 * records without a query ({@link MemorySessionManager.listLongTermMemoryRecords}).
 */
export const DEFAULT_LIST_MEMORY_RECORDS_MAX_RESULTS = 10

/**
 * Default maximum number of events returned by
 * {@link MemorySessionManager.listEvents}.
 */
export const DEFAULT_LIST_EVENTS_MAX_RESULTS = 100

/**
 * Default number of conversation turns returned by
 * {@link MemorySessionManager.getLastKTurns}.
 */
export const DEFAULT_K_TURNS = 5

/**
 * Maximum page size accepted by the data-plane `listEvents` /
 * `listMemoryRecords` APIs in a single call.
 */
export const MAX_PAGE_SIZE = 100

/**
 * Maximum number of metadata filter expressions accepted by the service when
 * searching long-term memory records.
 */
export const MAX_METADATA_FILTERS = 5

/**
 * Maximum number of records that can be deleted in a single
 * `batchDeleteMemoryRecords` call.
 */
export const BATCH_DELETE_CHUNK_SIZE = 100
