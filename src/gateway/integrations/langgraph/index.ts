/**
 * LangChain / LangGraph integration for AgentCore Gateway tool-search.
 *
 * Adapts gateway tool definitions (from `searchTools`) into LangChain tools
 * built with `tool()` from `@langchain/core/tools`, ready to pass to
 * `createReactAgent({ llm, tools })`. The gateway tool's JSON Schema is used
 * directly as the LangChain tool schema (no JSON-Schema-to-Zod conversion).
 *
 * @example
 * ```typescript
 * import { createReactAgent } from '@langchain/langgraph/prebuilt'
 * import { createGatewayMcpClient } from 'bedrock-agentcore/gateway'
 * import { searchAndBindTools } from 'bedrock-agentcore/gateway/langgraph'
 *
 * const client = await createGatewayMcpClient({ gatewayId: 'my-gw' })
 * const tools = await searchAndBindTools(client, 'send a payment to a vendor')
 *
 * const agent = createReactAgent({ llm, tools })
 * ```
 */

export { toLangChainTools, searchAndBindTools } from './tools.js'
