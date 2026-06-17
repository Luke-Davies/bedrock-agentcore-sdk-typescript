/**
 * LangGraph integration for AWS Bedrock AgentCore Memory.
 *
 * Provides:
 * - {@link AgentCoreMemoryStore}, a LangGraph `BaseStore` backed by AgentCore
 *   long-term-memory records, ready to pass as the `store` to a graph.
 * - {@link AgentCoreMemorySaver}, an EXPERIMENTAL LangGraph
 *   `BaseCheckpointSaver` backed by AgentCore short-term events, ready to pass
 *   as the `checkpointer` to a graph.
 *
 * Requires the optional peer `@langchain/langgraph-checkpoint`.
 *
 * @example
 * ```typescript
 * import { MemorySessionManager } from 'bedrock-agentcore/memory'
 * import { AgentCoreMemoryStore, AgentCoreMemorySaver } from 'bedrock-agentcore/memory/langgraph'
 *
 * const manager = new MemorySessionManager({ memoryId: 'mem-123' })
 * const store = new AgentCoreMemoryStore({ manager })
 * const checkpointer = new AgentCoreMemorySaver({ manager, actorId: 'agent-1' })
 * ```
 */

export { AgentCoreMemoryStore, LG_KEY_METADATA_KEY } from './store.js'
export type { AgentCoreMemoryStoreConfig } from './store.js'

export { AgentCoreMemorySaver } from './saver.js'
export type { AgentCoreMemorySaverConfig } from './saver.js'

// Shared framework-agnostic core public types, re-exported for convenience so
// consumers of the LangGraph integration can configure retrieval/conversion
// without importing the internal `_core` path directly.
export {
  CONVERSATIONAL_MAX_SIZE,
  DEFAULT_RELEVANCE_SCORE,
  DEFAULT_RETRIEVAL_TOP_K,
  DefaultMemoryConverter,
  MAX_METADATA_KEYS,
  exceedsConversationalLimit,
  filterByRelevance,
  normalizeMetadata,
  normalizeRole,
  resolveNamespaceTemplate,
  resolveRetrievalConfig,
} from '../_core/index.js'
export type {
  CoreRetrievalConfig,
  MemoryConverter,
  MemoryMessage,
  NamespaceTemplateVars,
  PersistenceMode,
  ResolvedRetrievalConfig,
} from '../_core/index.js'
