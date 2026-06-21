# Gateway MCP Tool-Search

Connect a running agent to a provisioned AWS Bedrock AgentCore **Gateway** over the Model Context Protocol (streamable HTTP) and discover tools at runtime via the gateway's built-in `x_amz_bedrock_agentcore_search` semantic-search tool. This surface is **consumption-only**: it does not create, update, or delete gateways/targets (that is a control-plane operation done out of band).

## Install

```bash
npm install bedrock-agentcore @modelcontextprotocol/sdk
# Optional, only for the LangGraph binding:
npm install @langchain/core
```

`@modelcontextprotocol/sdk` is a direct dependency of the SDK; `@langchain/core` is an optional peer dependency needed only for `bedrock-agentcore/gateway/langgraph`.

## Imports

```typescript
// Framework-agnostic core
import {
  createGatewayMcpClient,
  searchTools,
  deriveIntentFromMessages,
  GATEWAY_SEARCH_TOOL_NAME,
} from 'bedrock-agentcore/gateway'
import type {
  GatewayMcpClientConfig,
  GatewayToolDefinition,
  SearchToolsOptions,
  DeriveIntentOptions,
  IntentMessage,
} from 'bedrock-agentcore/gateway'

// LangGraph binding (needs @langchain/core)
import { toLangChainTools, searchAndBindTools } from 'bedrock-agentcore/gateway/langgraph'
```

## Minimal end-to-end example

```typescript
import { createGatewayMcpClient, searchTools } from 'bedrock-agentcore/gateway'

// 1. Connect to the gateway's /mcp endpoint (SigV4 by default).
const client = await createGatewayMcpClient({
  gatewayId: 'my-gw',      // or gatewayUrl: 'https://my-gw.gateway.bedrock-agentcore.us-west-2.amazonaws.com/mcp'
  region: 'us-west-2',
})

try {
  // 2. Semantic tool search over x_amz_bedrock_agentcore_search.
  const tools = await searchTools(client, 'send a payment to a vendor', { timeoutMs: 10_000 })

  for (const tool of tools) {
    console.log(tool.name, '-', tool.description)
    // tool.inputSchema is JSON Schema; call it directly via MCP:
    // await client.callTool({ name: tool.name, arguments: { /* ... */ } })
  }
} finally {
  // 3. The caller owns the client lifecycle.
  await client.close()
}
```

### Bearer-token auth (OAuth / JWT)

```typescript
const client = await createGatewayMcpClient({
  gatewayId: 'my-gw',
  region: 'us-west-2',
  bearerToken: process.env.GATEWAY_TOKEN, // sends Authorization: Bearer <token>, no SigV4
})
```

### Deriving a query from conversation history

`deriveIntentFromMessages` builds a query from the last N **user** messages only (assistant/system/tool messages are excluded for PII safety) — no LLM call involved.

```typescript
import { deriveIntentFromMessages, searchTools } from 'bedrock-agentcore/gateway'

const query = deriveIntentFromMessages(messages, { windowSize: 3 }) // default windowSize: 5
if (query) {
  const tools = await searchTools(client, query)
}
```

### LangGraph binding

```typescript
import { createReactAgent } from '@langchain/langgraph/prebuilt'
import { createGatewayMcpClient } from 'bedrock-agentcore/gateway'
import { searchAndBindTools } from 'bedrock-agentcore/gateway/langgraph'

const client = await createGatewayMcpClient({ gatewayId: 'my-gw' })
const tools = await searchAndBindTools(client, 'send a payment to a vendor')

const agent = createReactAgent({ llm, tools })
```

## Key API

- **`createGatewayMcpClient(config): Promise<Client>`** — Returns a connected MCP `Client` (from `@modelcontextprotocol/sdk`) over streamable HTTP. Config fields: `gatewayUrl` **or** `gatewayId` (one required); `region` (defaults to SDK default); `credentialsProvider` (defaults to the AWS default provider chain; ignored when `bearerToken` set); `bearerToken` (selects bearer auth, disables SigV4); `clientInfo` (`{ name, version }` advertised to the server). Caller must `await client.close()`.
- **`searchTools(client, query, options?): Promise<GatewayToolDefinition[]>`** — Calls the gateway's `x_amz_bedrock_agentcore_search` tool with `{ query }`. Robust: malformed/empty responses yield `[]` rather than throwing. `options.timeoutMs` sets a per-request timeout. Each result is `{ name, description, inputSchema }` (`inputSchema` defaults to `{ type: 'object', properties: {} }`).
- **`deriveIntentFromMessages(messages, options?): string`** — Concatenates the text of the last `options.windowSize` (default `5`) `role: 'user'` messages, oldest to newest. Returns `''` when there are no user messages with text. Accepts string or content-block-array `content`.
- **`GATEWAY_SEARCH_TOOL_NAME`** — The constant `'x_amz_bedrock_agentcore_search'`.
- **`toLangChainTools(client, toolDefs): DynamicStructuredTool[]`** — Wraps gateway tool defs as LangChain tools; the gateway JSON Schema is passed directly to `tool()` (no JSON-Schema-to-Zod conversion). On invocation each tool runs `client.callTool({ name, arguments })` and returns the result's text content.
- **`searchAndBindTools(client, query, options?): Promise<DynamicStructuredTool[]>`** — Convenience for `searchTools` then `toLangChainTools` in one call.

## Prerequisites & caveats

- **Provisioned gateway required.** You need an existing AgentCore Gateway with **semantic search enabled**. Creating/configuring the gateway and its targets is a control-plane task performed out of band — it is not part of this module.
- **Auth modes are mutually exclusive per client.** Setting `bearerToken` disables SigV4 signing; otherwise every transport request is SigV4-signed for the `bedrock-agentcore` service.
- **`searchTools` never throws on empty/garbled results** — it returns `[]`, so handle the "no matching tools" case explicitly.
- **LangGraph binding is optional.** `bedrock-agentcore/gateway/langgraph` requires `@langchain/core` (an optional peer dependency, `>=0.3`); `createReactAgent` lives in `@langchain/langgraph/prebuilt`, which you install separately.
