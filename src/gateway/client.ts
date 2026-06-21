import { fromNodeProviderChain } from '@aws-sdk/credential-providers'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { DEFAULT_REGION } from '../_utils/endpoints.js'
import { createSigV4Fetch } from './transport.js'
import type { GatewayMcpClientConfig, GatewayMcpClientInfo } from './types.js'

/** Default identity advertised by the gateway MCP client. */
const DEFAULT_CLIENT_INFO: GatewayMcpClientInfo = {
  name: 'bedrock-agentcore-gateway-client',
  version: '1.0.0',
}

/**
 * Resolves the gateway MCP endpoint URL from config, accepting either a full
 * {@link GatewayMcpClientConfig.gatewayUrl | gatewayUrl} or a
 * {@link GatewayMcpClientConfig.gatewayId | gatewayId} (combined with the
 * resolved region).
 *
 * @param config - The client configuration.
 * @param region - The resolved AWS region.
 * @returns The fully-qualified MCP endpoint URL.
 * @throws Error if neither `gatewayUrl` nor `gatewayId` is provided.
 *
 * @internal
 */
function _resolveGatewayUrl(config: GatewayMcpClientConfig, region: string): string {
  if (config.gatewayUrl) {
    return config.gatewayUrl
  }
  if (config.gatewayId) {
    return `https://${config.gatewayId}.gateway.bedrock-agentcore.${region}.amazonaws.com/mcp`
  }
  throw new Error('Either config.gatewayUrl or config.gatewayId must be provided')
}

/**
 * Creates and connects a Model Context Protocol {@link Client} to an AgentCore
 * Gateway streamable-HTTP MCP endpoint.
 *
 * Two authentication modes are supported:
 * - SigV4 (default): every transport request is AWS SigV4-signed for the
 *   `bedrock-agentcore` service using the configured credentials provider.
 * - Bearer token: when {@link GatewayMcpClientConfig.bearerToken | bearerToken}
 *   is set, an `Authorization: Bearer <token>` header is attached to all
 *   requests and no SigV4 signing is performed.
 *
 * The returned client is already connected and ready for `callTool` /
 * `listTools`. Callers own its lifecycle and should `await client.close()`
 * when finished.
 *
 * @param config - Endpoint and authentication configuration.
 * @returns A connected MCP {@link Client}.
 * @throws Error if no endpoint can be resolved from the config.
 *
 * @example
 * ```typescript
 * // SigV4 (default credential chain)
 * const client = await createGatewayMcpClient({
 *   gatewayUrl: 'https://my-gw.gateway.bedrock-agentcore.us-west-2.amazonaws.com/mcp',
 *   region: 'us-west-2',
 * })
 *
 * // Bearer token
 * const client = await createGatewayMcpClient({
 *   gatewayId: 'my-gw',
 *   region: 'us-west-2',
 *   bearerToken: process.env.GATEWAY_TOKEN,
 * })
 * ```
 */
export async function createGatewayMcpClient(config: GatewayMcpClientConfig): Promise<Client> {
  const region = config.region ?? process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION ?? DEFAULT_REGION
  const url = new URL(_resolveGatewayUrl(config, region))

  const transport = config.bearerToken
    ? new StreamableHTTPClientTransport(url, {
        requestInit: {
          headers: { Authorization: `Bearer ${config.bearerToken}` },
        },
      })
    : new StreamableHTTPClientTransport(url, {
        fetch: createSigV4Fetch({
          region,
          credentialsProvider: config.credentialsProvider ?? fromNodeProviderChain(),
        }),
      })

  const client = new Client(config.clientInfo ?? DEFAULT_CLIENT_INFO, { capabilities: {} })

  // The concrete transport satisfies the Transport interface at runtime; the
  // cast only bridges an upstream type quirk where the transport's
  // `sessionId` getter is `string | undefined` while `Transport.sessionId` is
  // an optional `string` (incompatible under exactOptionalPropertyTypes).
  await client.connect(transport as Transport)
  return client
}
