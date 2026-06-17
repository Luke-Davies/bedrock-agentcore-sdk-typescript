/**
 * Framework-agnostic core shared by the AgentCore Memory integrations
 * (LangGraph `BaseStore` / checkpoint saver, and any future framework adapter).
 *
 * Exposes namespace-template resolution, message / event-payload conversion,
 * and retrieval/metadata configuration helpers. The LangChain message mapping
 * (`converter.langchain.ts`) is intentionally NOT re-exported here so that
 * importing this barrel does not require `@langchain/core`.
 */

// ===========================
// Namespace templating
// ===========================

export { resolveNamespaceTemplate } from './namespace.js'
export type { NamespaceTemplateVars } from './namespace.js'

// ===========================
// Conversion
// ===========================

export {
  CONVERSATIONAL_MAX_SIZE,
  DefaultMemoryConverter,
  exceedsConversationalLimit,
  normalizeRole,
} from './converter.js'
export type { MemoryConverter, MemoryMessage } from './converter.js'

// ===========================
// Configuration
// ===========================

export {
  DEFAULT_RETRIEVAL_TOP_K,
  DEFAULT_RELEVANCE_SCORE,
  MAX_METADATA_KEYS,
  filterByRelevance,
  normalizeMetadata,
  resolveRetrievalConfig,
} from './config.js'
export type { CoreRetrievalConfig, PersistenceMode, ResolvedRetrievalConfig } from './config.js'
