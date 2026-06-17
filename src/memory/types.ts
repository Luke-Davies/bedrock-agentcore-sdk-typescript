import { z } from 'zod'
import type { BedrockAgentCoreClientConfig } from '@aws-sdk/client-bedrock-agentcore'
import type { AwsCredentialIdentityProvider } from '@aws-sdk/types'
import type {
  ActorSummary as SdkActorSummary,
  Branch as SdkBranch,
  Event as SdkEvent,
  MemoryRecord as SdkMemoryRecord,
  MemoryRecordOutput as SdkMemoryRecordOutput,
  MemoryRecordSummary as SdkMemoryRecordSummary,
  Role as SdkRole,
  SessionSummary as SdkSessionSummary,
  EventMetadataFilterExpression,
  MemoryMetadataFilterExpression,
  MetadataValue,
} from '@aws-sdk/client-bedrock-agentcore'
import { MESSAGE_ROLES, DEFAULT_RETRIEVAL_TOP_K, DEFAULT_RELEVANCE_SCORE } from './constants.js'

// ===========================
// Re-exported AWS SDK return types
// ===========================

/**
 * An event stored in short-term memory (an actor/session turn or blob).
 * Re-exported from the AWS SDK as this module's public return type.
 */
export type Event = SdkEvent

/**
 * A long-term-memory record returned by `getMemoryRecord`.
 * Re-exported from the AWS SDK as this module's public return type.
 */
export type MemoryRecord = SdkMemoryRecord

/**
 * A long-term-memory record summary returned by search / list operations.
 * Re-exported from the AWS SDK as this module's public return type.
 */
export type MemoryRecordSummary = SdkMemoryRecordSummary

/**
 * Per-record result of a batch create/delete of long-term-memory records,
 * carrying the assigned `memoryRecordId`, `status`, and any error details.
 * Re-exported from the AWS SDK as this module's public return type.
 */
export type MemoryRecordOutput = SdkMemoryRecordOutput

/**
 * A conversation branch within a session.
 * Re-exported from the AWS SDK as this module's public return type.
 */
export type Branch = SdkBranch

/**
 * A summary of an actor that has events in a memory resource.
 * Re-exported from the AWS SDK as this module's public return type.
 */
export type ActorSummary = SdkActorSummary

/**
 * A summary of a session belonging to an actor.
 * Re-exported from the AWS SDK as this module's public return type.
 */
export type SessionSummary = SdkSessionSummary

/**
 * Event metadata filter expression consumed by `listEvents`.
 * Re-exported from the AWS SDK; build with the helpers in `filters.ts`.
 */
export type EventMetadataFilter = EventMetadataFilterExpression

/**
 * Memory-record metadata filter expression consumed by
 * `retrieveMemoryRecords` / `listMemoryRecords`.
 * Re-exported from the AWS SDK; build with the helpers in `filters.ts`.
 */
export type MemoryMetadataFilter = MemoryMetadataFilterExpression

/**
 * Value associated with an event metadata key (e.g. `{ stringValue: 'NYC' }`).
 * Re-exported from the AWS SDK.
 */
export type EventMetadataValue = MetadataValue

// ===========================
// Roles & messages
// ===========================

/**
 * Conversation roles supported on an event payload. Matches the AWS SDK
 * `Role` enum (`USER` | `ASSISTANT` | `TOOL` | `OTHER`).
 */
export type MessageRole = SdkRole

/**
 * Zod schema validating a {@link MessageRole}.
 */
export const MessageRoleSchema = z.enum(MESSAGE_ROLES)

/**
 * A conversational message to store in short-term memory.
 *
 * Maps to the AgentCore event payload
 * `{ conversational: { content: { text }, role } }`.
 */
export interface ConversationalMessage {
  /** Discriminant identifying this as conversational content. */
  type: 'conversational'
  /** The message text. */
  text: string
  /** The role of the message sender. */
  role: MessageRole
}

/**
 * An arbitrary binary/JSON blob to store in short-term memory.
 *
 * Maps to the AgentCore event payload `{ blob: data }`.
 */
export interface BlobMessage {
  /** Discriminant identifying this as blob content. */
  type: 'blob'
  /** Arbitrary data to store as a blob. */
  data: unknown
}

/**
 * A message to add to short-term memory: either a {@link ConversationalMessage}
 * or a {@link BlobMessage}, discriminated on the `type` field.
 */
export type InputMessage = ConversationalMessage | BlobMessage

/**
 * Zod schema validating an {@link InputMessage}.
 */
export const InputMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('conversational'),
    text: z.string(),
    role: MessageRoleSchema,
  }),
  z.object({
    type: z.literal('blob'),
    data: z.unknown(),
  }),
])

/**
 * A single message within a turn, as returned by the `getLastKTurns`
 * operation.
 *
 * Built from the `conversational` portion of an event payload.
 */
export interface EventMessage {
  /** The role of the message sender. */
  role: MessageRole | undefined
  /** The content of the conversational message. */
  content: { text?: string | undefined } | undefined
}

// ===========================
// Retrieval configuration
// ===========================

/**
 * Configuration for a per-namespace long-term-memory retrieval operation.
 *
 * Consumed by {@link MemorySessionManager.processTurnWithLlm} as the value of
 * its namespace-keyed retrieval map.
 *
 * Defaults match the Python SDK core: `topK` defaults to
 * {@link DEFAULT_RETRIEVAL_TOP_K} (10) and `relevanceScore` defaults to
 * {@link DEFAULT_RELEVANCE_SCORE} (0.0). A `relevanceScore` of `0` (or less)
 * disables relevance filtering.
 */
export interface RetrievalConfig {
  /** Number of top-scoring records to return (defaults to 10). */
  topK?: number | undefined
  /**
   * Minimum relevance score used to filter semantic-search responses (defaults
   * to 0.0, i.e. no filtering). `0` disables filtering.
   */
  relevanceScore?: number | undefined
  /** Optional memory-strategy identifier to scope the search. */
  strategyId?: string | undefined
  /** Optional custom query for semantic search (defaults to the user input). */
  retrievalQuery?: string | undefined
}

/**
 * Zod schema validating a {@link RetrievalConfig}.
 */
export const RetrievalConfigSchema = z.object({
  topK: z.number().int().positive().max(100).default(DEFAULT_RETRIEVAL_TOP_K),
  relevanceScore: z.number().min(0).max(1).default(DEFAULT_RELEVANCE_SCORE),
  strategyId: z.string().optional(),
  retrievalQuery: z.string().optional(),
})

// ===========================
// Configuration
// ===========================

/**
 * Configuration for the {@link MemorySessionManager}.
 */
export interface MemorySessionManagerConfig {
  /** The AgentCore Memory resource identifier this manager operates against. */
  memoryId: string

  /**
   * AWS region. Defaults to `process.env.AWS_REGION` then the SDK default
   * region.
   */
  region?: string

  /**
   * Optional AWS credentials provider. When omitted, the SDK uses the default
   * Node.js credential provider chain.
   */
  credentialsProvider?: AwsCredentialIdentityProvider

  /**
   * Optional integration-source identifier appended to the User-Agent suffix
   * (e.g. `'langgraph'`).
   */
  integrationSource?: string

  /** Optional AWS SDK client configuration for advanced use cases. */
  clientConfig?: Partial<BedrockAgentCoreClientConfig>
}

// ===========================
// Branch
// ===========================

/**
 * Branch information attached when adding turns to a non-main thread.
 *
 * Maps to the AWS SDK `Branch` input shape.
 */
export interface BranchInput {
  /** The name of the branch. */
  name: string
  /** The identifier of the root event for this branch. */
  rootEventId?: string | undefined
}

// ===========================
// Result types
// ===========================

/**
 * Result of a batch deletion of long-term-memory records.
 */
export interface BatchDeleteResult {
  /** Records successfully deleted. */
  successfulRecords: unknown[]
  /** Records that failed to delete. */
  failedRecords: unknown[]
}
