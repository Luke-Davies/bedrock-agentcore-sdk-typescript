/**
 * Public entry point for the Bedrock AgentCore Memory data plane.
 *
 * Exposes the {@link MemorySessionManager} (and the {@link MemorySession} /
 * {@link Actor} handles it produces) for storing and retrieving conversational
 * events and long-term-memory records, plus the metadata-filter and namespace
 * helpers used to scope those operations.
 */

// ===========================
// Client classes
// ===========================

export { MemorySessionManager, MemorySession, Actor } from './client.js'

// ===========================
// Client option/return types
// ===========================

export type {
  BranchSummary,
  AddTurnsOptions,
  ForkConversationOptions,
  ListEventsOptions,
  GetLastKTurnsOptions,
  SearchLongTermMemoriesOptions,
  ListLongTermMemoryRecordsOptions,
  LlmCallback,
  ProcessTurnWithLlmOptions,
  ProcessTurnResult,
  CreateMemoryRecordInput,
  CreateMemoryRecordsOptions,
  CreateMemoryRecordsResult,
} from './client.js'

// ===========================
// Public types
// ===========================

export type {
  Event,
  MemoryRecord,
  MemoryRecordSummary,
  MemoryRecordOutput,
  Branch,
  ActorSummary,
  SessionSummary,
  EventMetadataFilter,
  MemoryMetadataFilter,
  EventMetadataValue,
  MessageRole,
  ConversationalMessage,
  BlobMessage,
  InputMessage,
  EventMessage,
  RetrievalConfig,
  MemorySessionManagerConfig,
  BranchInput,
  BatchDeleteResult,
} from './types.js'

export { MessageRoleSchema, InputMessageSchema, RetrievalConfigSchema } from './types.js'

// ===========================
// Metadata filter builders
// ===========================

export {
  OperatorType,
  MemoryRecordOperatorType,
  buildEventLeftExpression,
  buildEventRightExpression,
  buildEventMetadataFilter,
  buildMemoryRecordLeftExpression,
  buildMemoryRecordStringValue,
  buildMemoryRecordNumberValue,
  buildMemoryRecordDateTimeValue,
  buildMemoryRecordStringListValue,
  buildMemoryMetadataFilter,
} from './filters.js'

export type { EventOperatorType } from './filters.js'

// ===========================
// Namespace helpers
// ===========================

export { buildNamespaceParams, resolveNamespacePrefixDeprecation } from './namespace.js'

export type { NamespaceParams } from './namespace.js'

// ===========================
// Data-plane constants
// ===========================

export {
  MESSAGE_ROLES,
  DEFAULT_TOP_K,
  DEFAULT_RETRIEVAL_TOP_K,
  DEFAULT_RELEVANCE_SCORE,
  DEFAULT_SEARCH_MAX_RESULTS,
  DEFAULT_LIST_MEMORY_RECORDS_MAX_RESULTS,
  DEFAULT_LIST_EVENTS_MAX_RESULTS,
  DEFAULT_K_TURNS,
  MAX_PAGE_SIZE,
  MAX_METADATA_FILTERS,
  BATCH_DELETE_CHUNK_SIZE,
} from './constants.js'
