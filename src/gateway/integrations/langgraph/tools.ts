import { tool } from '@langchain/core/tools'
import type { DynamicStructuredTool } from '@langchain/core/tools'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { searchTools } from '../../tool-search.js'
import type { GatewayToolDefinition, SearchToolsOptions } from '../../types.js'

/**
 * Narrows an unknown value to a non-null record.
 *
 * @param value - The value to test.
 * @returns `true` if `value` is a non-null, non-array object.
 *
 * @internal
 */
function _isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Extracts a string result from a raw MCP `callTool` result for return to the
 * agent.
 *
 * Resolution order:
 * 1. Concatenate the `text` of every `content` block that has a string `text`.
 * 2. If no textual content is present but `structuredContent` is, return the
 *    JSON-serialized `structuredContent`.
 * 3. Otherwise return an empty string.
 *
 * @param result - The raw `callTool` result (untyped).
 * @returns A string suitable for use as a LangChain tool message body.
 *
 * @internal
 */
function _extractResultText(result: unknown): string {
  if (!_isRecord(result)) {
    return ''
  }

  const content = result['content']
  if (Array.isArray(content)) {
    const texts: string[] = []
    for (const block of content) {
      if (_isRecord(block) && typeof block['text'] === 'string') {
        texts.push(block['text'])
      }
    }
    if (texts.length > 0) {
      return texts.join('\n')
    }
  }

  const structured = result['structuredContent']
  if (structured !== undefined) {
    return JSON.stringify(structured)
  }

  return ''
}

/**
 * Adapts AgentCore Gateway tool definitions into LangChain/LangGraph tools.
 *
 * Each {@link GatewayToolDefinition} becomes a LangChain tool whose JSON Schema
 * (`def.inputSchema`) is passed DIRECTLY to `tool()` as its `schema` — the
 * `@langchain/core` `tool()` factory accepts a JSON Schema overload, so no
 * JSON-Schema-to-Zod conversion is performed. When invoked, the tool calls the
 * gateway tool via `client.callTool({ name, arguments })` and returns the
 * textual content of the result (see {@link _extractResultText}).
 *
 * The returned array can be passed straight to `createReactAgent({ llm, tools })`.
 *
 * @param client - A connected MCP {@link Client} (see `createGatewayMcpClient`).
 * @param toolDefs - The gateway tool definitions to adapt (e.g. from
 *   `searchTools`).
 * @returns An array of LangChain tools, one per definition.
 *
 * @example
 * ```typescript
 * import { createReactAgent } from '@langchain/langgraph/prebuilt'
 * import { createGatewayMcpClient, searchTools } from 'bedrock-agentcore/gateway'
 * import { toLangChainTools } from 'bedrock-agentcore/gateway/langgraph'
 *
 * const client = await createGatewayMcpClient({ gatewayId: 'my-gw' })
 * const defs = await searchTools(client, 'send a payment to a vendor')
 * const tools = toLangChainTools(client, defs)
 *
 * const agent = createReactAgent({ llm, tools })
 * ```
 */
export function toLangChainTools(client: Client, toolDefs: GatewayToolDefinition[]): DynamicStructuredTool[] {
  return toolDefs.map((def) =>
    tool(
      async (args: unknown) => {
        const result = await client.callTool({
          name: def.name,
          arguments: _isRecord(args) ? args : {},
        })
        return _extractResultText(result)
      },
      {
        name: def.name,
        description: def.description,
        schema: def.inputSchema,
      }
    )
  )
}

/**
 * Convenience helper that performs a semantic gateway tool search and binds the
 * results into LangChain/LangGraph tools in one call.
 *
 * Equivalent to calling {@link searchTools} followed by
 * {@link toLangChainTools}. The returned tools are ready to pass to
 * `createReactAgent({ llm, tools })`.
 *
 * @param client - A connected MCP {@link Client} (see `createGatewayMcpClient`).
 * @param query - The natural-language search query (intent).
 * @param options - Optional search options forwarded to {@link searchTools}.
 * @returns An array of LangChain tools, possibly empty when no tools match.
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
export async function searchAndBindTools(
  client: Client,
  query: string,
  options?: SearchToolsOptions
): Promise<DynamicStructuredTool[]> {
  const defs = await searchTools(client, query, options)
  return toLangChainTools(client, defs)
}
