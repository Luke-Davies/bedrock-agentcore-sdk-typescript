/**
 * AgentCore Gateway tool-search module.
 *
 * Framework-agnostic, consumption-only surface for a running agent to connect
 * to an AgentCore Gateway over the Model Context Protocol (streamable HTTP) and
 * discover tools via the built-in `x_amz_bedrock_agentcore_search` semantic
 * search tool.
 *
 * This module does not include any gateway/target control-plane operations
 * (create/update/delete); it is purely for discovering and calling tools at
 * runtime.
 */

export { createGatewayMcpClient } from './client.js'
export { createSigV4Fetch } from './transport.js'
export { searchTools, deriveIntentFromMessages, GATEWAY_SEARCH_TOOL_NAME } from './tool-search.js'
export type {
  GatewayToolDefinition,
  GatewayMcpClientConfig,
  GatewayMcpClientInfo,
  SigV4FetchOptions,
  SearchToolsOptions,
  DeriveIntentOptions,
  IntentMessage,
  IntentMessageContentBlock,
} from './types.js'
