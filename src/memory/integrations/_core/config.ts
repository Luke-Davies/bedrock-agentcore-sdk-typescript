/**
 * Framework-agnostic configuration primitives shared by the AgentCore Memory
 * integrations (the LangGraph `BaseStore`, the checkpoint saver, and any future
 * framework adapter).
 *
 * These mirror the concepts in the Python SDK's
 * `memory/integrations/strands/config.py` (persistence mode, retrieval
 * defaults, metadata normalization rules) without coupling to any specific
 * agent framework.
 */
import type { MemoryRecordMetadataValue } from '@aws-sdk/client-bedrock-agentcore'

/**
 * Default number of top-scoring records requested from a long-term-memory
 * semantic search performed by an integration adapter.
 *
 * This intentionally differs from the lower-level data-plane default
 * (`DEFAULT_TOP_K = 3`): integrations follow the Python SDK's higher default of
 * 10 so that more candidates are available before client-side relevance
 * filtering is applied.
 */
export const DEFAULT_RETRIEVAL_TOP_K = 10

/**
 * Default client-side relevance-score threshold applied to semantic-search
 * results. Records whose `score` is below this value are dropped.
 *
 * Matches the Python SDK's `RetrievalConfig.relevance_score` default of 0.2.
 */
export const DEFAULT_RELEVANCE_SCORE = 0.2

/**
 * Maximum number of metadata key-value pairs that may be attached to a single
 * memory record / event. Mirrors the Python SDK's `MAX_METADATA_KEYS`.
 */
export const MAX_METADATA_KEYS = 15

/**
 * Controls what an integration persists to AgentCore Memory.
 *
 * - `'full'`: persist everything (the default behavior).
 * - `'none'`: disable all writes to AgentCore Memory while leaving local state
 *   management and long-term-memory retrieval working.
 *
 * Mirrors the Python SDK's `PersistenceMode` enum.
 */
export type PersistenceMode = 'full' | 'none'

/**
 * Configuration for a long-term-memory retrieval operation performed by an
 * integration adapter.
 *
 * Mirrors the Python SDK's `RetrievalConfig`, using the integration-level
 * defaults ({@link DEFAULT_RETRIEVAL_TOP_K}, {@link DEFAULT_RELEVANCE_SCORE}).
 */
export interface CoreRetrievalConfig {
  /** Number of top-scoring records to request. Defaults to {@link DEFAULT_RETRIEVAL_TOP_K}. */
  topK?: number | undefined
  /**
   * Minimum relevance score (0–1) used to filter responses CLIENT-SIDE after
   * retrieval. Defaults to {@link DEFAULT_RELEVANCE_SCORE}.
   */
  relevanceScore?: number | undefined
  /** Optional memory-strategy identifier to scope the search. */
  strategyId?: string | undefined
}

/**
 * A fully-resolved {@link CoreRetrievalConfig} with all defaults applied.
 */
export interface ResolvedRetrievalConfig {
  /** Number of top-scoring records to request. */
  topK: number
  /** Minimum client-side relevance score (0–1). */
  relevanceScore: number
  /** Optional memory-strategy identifier to scope the search. */
  strategyId?: string | undefined
}

/**
 * Applies the integration-level defaults to a (possibly partial)
 * {@link CoreRetrievalConfig}.
 *
 * @param config - The caller-supplied retrieval configuration, if any.
 * @returns A {@link ResolvedRetrievalConfig} with `topK` and `relevanceScore`
 *   defaulted; `strategyId` is preserved only when explicitly provided.
 */
export function resolveRetrievalConfig(config?: CoreRetrievalConfig): ResolvedRetrievalConfig {
  const resolved: ResolvedRetrievalConfig = {
    topK: config?.topK ?? DEFAULT_RETRIEVAL_TOP_K,
    relevanceScore: config?.relevanceScore ?? DEFAULT_RELEVANCE_SCORE,
  }
  if (config?.strategyId !== undefined) {
    resolved.strategyId = config.strategyId
  }
  return resolved
}

/**
 * Filters a list of scored records by a client-side relevance threshold,
 * dropping any whose `score` is below `relevanceScore`.
 *
 * Records with a missing/undefined score are treated as score `0` (mirroring
 * the Python SDK's `m.get("score", 0.0) >= relevance_score`). A threshold of
 * `0` keeps every record.
 *
 * @param records - The scored records to filter.
 * @param relevanceScore - The minimum score to retain (0–1).
 * @returns The records meeting the threshold, preserving order.
 */
export function filterByRelevance<T extends { score?: number | undefined }>(records: T[], relevanceScore: number): T[] {
  if (relevanceScore <= 0) {
    return records
  }
  return records.filter((record) => (record.score ?? 0) >= relevanceScore)
}

/**
 * Normalizes a metadata map so that bare string values are wrapped as
 * `{ stringValue }` (the AWS SDK `MemoryRecordMetadataValue` string member),
 * leaving already-structured values untouched.
 *
 * Mirrors the Python SDK's `normalize_metadata`.
 *
 * @param raw - A metadata map whose values may be bare strings or already
 *   structured {@link MemoryRecordMetadataValue} members.
 * @returns A map whose values are all {@link MemoryRecordMetadataValue}.
 * @throws Error if the resulting map has more than {@link MAX_METADATA_KEYS}
 *   keys.
 */
export function normalizeMetadata(
  raw: Record<string, string | MemoryRecordMetadataValue>
): Record<string, MemoryRecordMetadataValue> {
  const keys = Object.keys(raw)
  if (keys.length > MAX_METADATA_KEYS) {
    throw new Error(`Metadata has ${keys.length} keys, exceeding the maximum of ${MAX_METADATA_KEYS}.`)
  }

  const normalized: Record<string, MemoryRecordMetadataValue> = {}
  for (const key of keys) {
    const value = raw[key]!
    normalized[key] = typeof value === 'string' ? { stringValue: value } : value
  }
  return normalized
}
