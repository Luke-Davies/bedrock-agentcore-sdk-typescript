# A2A Protocol Serving

Serve any [`@a2a-js/sdk`](https://www.npmjs.com/package/@a2a-js/sdk) `AgentExecutor` over the A2A (Agent2Agent) JSON-RPC transport, wrapped in an Express app with the Bedrock AgentCore per-request context middleware, a Bedrock-style `GET /ping` health check, and an auto-built agent card. Framework-agnostic: it works with *any* `AgentExecutor` (the SDK ships no framework adapter — you wrap your agent yourself).

## Install

```bash
npm install bedrock-agentcore @a2a-js/sdk express
```

`@a2a-js/sdk` and `express` are **optional peer dependencies**, loaded lazily. If they're missing you get an actionable error: *"A2A protocol support requires the @a2a-js/sdk and express packages."*

## Import

This feature is **not** re-exported from `bedrock-agentcore/runtime`; import it from the dedicated subpath so the base runtime never pulls in `@a2a-js/sdk` or `express`:

```typescript
import { buildA2AApp, serveA2A, buildRuntimeUrl } from 'bedrock-agentcore/runtime/a2a'
```

Also exported: `buildAgentCard`, `bedrockContextMiddleware`, `loadA2A`, and the types `A2AAppOptions`, `A2AServeOptions`.

## Minimal example: serve an AgentExecutor

```typescript
import { serveA2A } from 'bedrock-agentcore/runtime/a2a'
import type {
  AgentExecutor,
  RequestContext,
  ExecutionEventBus,
} from '@a2a-js/sdk/server'

// A trivial echo executor. Any @a2a-js/sdk AgentExecutor works.
const executor: AgentExecutor = {
  async execute(requestContext: RequestContext, eventBus: ExecutionEventBus): Promise<void> {
    const userText = requestContext.userMessage.parts
      .filter((p) => p.kind === 'text')
      .map((p) => (p as { text: string }).text)
      .join(' ')

    eventBus.publish({
      kind: 'message',
      role: 'agent',
      messageId: crypto.randomUUID(),
      parts: [{ kind: 'text', text: `You said: ${userText}` }],
    })
    eventBus.finished()
  },
  async cancelTask(): Promise<void> {
    // No long-running work to cancel in this example.
  },
}

// Listens on 0.0.0.0:9000 in a container, else 127.0.0.1:9000.
serveA2A(executor)
```

This exposes:
- `POST /` — A2A JSON-RPC endpoint
- `GET /.well-known/agent-card.json` — the agent card
- `GET /ping` — Bedrock health check (`{ status, time_of_last_update }`)

## Sketch: wrapping a LangGraph agent

There is no built-in LangGraph adapter — implement `AgentExecutor` over your compiled graph:

```typescript
import type {
  AgentExecutor,
  RequestContext,
  ExecutionEventBus,
} from '@a2a-js/sdk/server'
import { buildA2AApp } from 'bedrock-agentcore/runtime/a2a'
// import { graph } from './my-langgraph-agent.js' // your compiled StateGraph

class LangGraphExecutor implements AgentExecutor {
  // `name`/`description` here are read by buildAgentCard() for the agent card.
  agent = { name: 'research-agent', description: 'A LangGraph research agent' }

  async execute(ctx: RequestContext, eventBus: ExecutionEventBus): Promise<void> {
    const userText = ctx.userMessage.parts
      .filter((p) => p.kind === 'text')
      .map((p) => (p as { text: string }).text)
      .join(' ')

    const result = await graph.invoke({ messages: [{ role: 'user', content: userText }] })
    const last = result.messages.at(-1)

    eventBus.publish({
      kind: 'message',
      role: 'agent',
      messageId: crypto.randomUUID(),
      parts: [{ kind: 'text', text: String(last?.content ?? '') }],
    })
    eventBus.finished()
  }

  async cancelTask(): Promise<void> {}
}

// buildA2AApp returns the Express app without listening — handy for tests
// (e.g. supertest) or custom hosting.
const app = buildA2AApp(new LangGraphExecutor())
app.listen(9000)
```

## Key APIs

- **`serveA2A(executor, options?)`** — builds the app and starts listening; returns the Node `http.Server`.
- **`buildA2AApp(executor, options?)`** — builds and returns the configured Express `app` (call `app.listen(...)` yourself or pass to a test client).
- **`buildRuntimeUrl(agentArn, region?)`** — builds the public runtime invocation URL from an agent runtime ARN. Region is taken from the argument, else extracted from the ARN's region field; it is validated (SSRF guard) and the ARN is URL-encoded. Throws if the region cannot be resolved.
- **`buildAgentCard(executor, url)`** — best-effort `AgentCard` built by reading `executor.agent.name` / `executor.agent.description` (defaults `'agent'` / `'A Bedrock AgentCore agent'`).
- **`bedrockContextMiddleware()`** — the Express middleware that extracts AgentCore headers (session/request id, OAuth2 callback URL, workload access token, forwardable headers with Authorization canonicalization, routing-experiment baggage) into the request context so the executor and any identity/tools observe it via `getContext()`.

### `A2AAppOptions`

- `agentCard?` — supply your own `AgentCard` instead of introspecting the executor.
- `taskStore?` — a `@a2a-js/sdk/server` `TaskStore`; defaults to `InMemoryTaskStore`.
- `pingHandler?` — `() => HealthStatus | Promise<HealthStatus>` for `GET /ping` (`HealthStatus` is `'Healthy' | 'HealthyBusy'`). If it throws, the endpoint falls back to `Healthy`.
- `region?` — accepted for parity/forward compatibility; currently unused for serving.

### `A2AServeOptions` (extends `A2AAppOptions`, for `serveA2A`)

- `port?` — defaults to `9000`.
- `host?` — auto-detected: `0.0.0.0` inside a container, otherwise `127.0.0.1`.

## Caveats

- The agent-card `url` is resolved from the `AGENTCORE_RUNTIME_URL` env var (default `http://localhost:9000/`). When that env var is set and you also pass `agentCard`, its `url` is overridden with the env value.
- Uses the non-deprecated `jsonRpcHandler` / `agentCardHandler` middlewares (not the deprecated `A2AExpressApp`); the JSON-RPC `userBuilder` is `noAuthentication` — AgentCore auth is handled by the Bedrock context middleware, not the A2A user builder.
- This mirrors the Python SDK's `bedrock_agentcore.runtime.a2a` (`serve_a2a` / `build_runtime_url`).
