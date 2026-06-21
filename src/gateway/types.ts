import type { AwsCredentialIdentityProvider } from '@aws-sdk/types'

/**
 * A tool definition returned by the AgentCore Gateway semantic tool-search.
 *
 * This is a framework-agnostic, plain-data shape. Framework integrations (e.g.
 * the LangGraph binding in `bedrock-agentcore/gateway/langgraph`) adapt these
 * into their own tool abstractions.
 */
export interface GatewayToolDefinition {
  /** The fully-qualified tool name, used as the `name` when calling the tool. */
  name: string
  /** Human-readable description of the tool. Empty string if none was provided. */
  description: string
  /**
   * JSON Schema describing the tool's input. Defaults to an empty object schema
   * (`{ type: 'object', properties: {} }`) when the gateway omits one.
   */
  inputSchema: Record<string, unknown>
}

/**
 * Configuration for {@link createGatewayMcpClient}.
 *
 * Exactly one authentication mode is used per client:
 * - SigV4 (default): requests are AWS SigV4-signed using {@link credentialsProvider}.
 * - Bearer token: an `Authorization: Bearer <token>` header is attached and no
 *   SigV4 signing is performed. Set {@link bearerToken} to select this mode.
 */
export interface GatewayMcpClientConfig {
  /**
   * The AgentCore Gateway MCP endpoint URL, e.g.
   * `https://<gateway-id>.gateway.bedrock-agentcore.<region>.amazonaws.com/mcp`.
   *
   * Provide either this or {@link gatewayId} (with optional {@link region}).
   */
  gatewayUrl?: string
  /**
   * The AgentCore Gateway identifier. When provided instead of
   * {@link gatewayUrl}, the MCP endpoint URL is constructed from the id and
   * {@link region}.
   */
  gatewayId?: string
  /**
   * AWS region used for SigV4 signing and (when {@link gatewayId} is supplied)
   * endpoint construction. Defaults to the SDK default region resolution.
   */
  region?: string
  /**
   * AWS credentials provider used for SigV4 signing. Defaults to the AWS SDK
   * default provider chain. Ignored when {@link bearerToken} is set.
   */
  credentialsProvider?: AwsCredentialIdentityProvider
  /**
   * OAuth/JWT bearer token. When set, the client authenticates with
   * `Authorization: Bearer <token>` and does NOT perform SigV4 signing.
   */
  bearerToken?: string
  /**
   * Client identity advertised to the MCP server during initialization.
   * Defaults to a generic AgentCore Gateway client identity.
   */
  clientInfo?: GatewayMcpClientInfo
}

/** Name and version advertised by the MCP client during initialization. */
export interface GatewayMcpClientInfo {
  /** Client name. */
  name: string
  /** Client version. */
  version: string
}

/** Options for {@link createSigV4Fetch}. */
export interface SigV4FetchOptions {
  /** AWS region used in the SigV4 signing scope. */
  region: string
  /** AWS credentials provider invoked once per signed request. */
  credentialsProvider: AwsCredentialIdentityProvider
}

/** Options for {@link searchTools}. */
export interface SearchToolsOptions {
  /**
   * Per-request timeout in milliseconds, forwarded to the underlying MCP
   * `callTool` request. When omitted, the MCP SDK default applies.
   */
  timeoutMs?: number
}

/** Options for {@link deriveIntentFromMessages}. */
export interface DeriveIntentOptions {
  /**
   * Number of trailing user messages to include in the derived query.
   * Defaults to `5`.
   */
  windowSize?: number
}

/**
 * Minimal chat-message shape accepted by {@link deriveIntentFromMessages}.
 *
 * Compatible by structure with common framework message types: only the
 * `role` and a textual `content` are read.
 */
export interface IntentMessage {
  /** Message role. Only `'user'` messages contribute to the derived intent. */
  role: string
  /**
   * Message content. Either a plain string, or an array of content blocks from
   * which `text`/`type: 'text'` blocks are extracted. Other shapes are ignored.
   */
  content: string | IntentMessageContentBlock[] | unknown
}

/** A single content block within an {@link IntentMessage}. */
export interface IntentMessageContentBlock {
  /** Block type discriminator (e.g. `'text'`). */
  type?: string
  /** Block text, used when present. */
  text?: string
}
