# Runtime serving primitive — `BedrockAgentCoreApp`

`BedrockAgentCoreApp` is a Fastify-based HTTP server that hosts an agent on AWS Bedrock
AgentCore Runtime. It implements the runtime protocol with a `/ping` health endpoint and a
`POST /invocations` endpoint, and supports both plain JSON responses and Server-Sent Events
(SSE) streaming. The server listens on port `8080` by default.

## Install

```bash
npm install bedrock-agentcore zod
```

`zod` is used to declare the request schema. `fastify` and `@fastify/sse` are bundled as
direct dependencies of the SDK, so no extra peer deps are required for this feature.

## Import

```typescript
import { BedrockAgentCoreApp, getContext, runWithContext } from 'bedrock-agentcore/runtime'
import type { RequestContext, HealthStatus } from 'bedrock-agentcore/runtime'
import { z } from 'zod'
```

## Minimal end-to-end example

```typescript
import { BedrockAgentCoreApp } from 'bedrock-agentcore/runtime'
import { z } from 'zod'

const app = new BedrockAgentCoreApp({
  invocationHandler: {
    // Optional: validates request.body and types the handler's `request` arg.
    requestSchema: z.object({ message: z.string() }),
    process: async (request, context) => {
      // request is typed as { message: string } thanks to requestSchema.
      context.log.info({ sessionId: context.sessionId }, 'handling request')
      return { reply: `Hello ${request.message}!` }
    },
  },
})

app.run() // listens on 0.0.0.0:8080
```

## Streaming responses (SSE)

Return an **async generator** from `process` to stream. The runtime sends each yielded value
as an SSE event. Streaming requires the client to send `Accept: text/event-stream`; otherwise
the server replies `406`. Strings/Buffers are sent as-is; plain objects are wrapped as the
`data` payload of an SSE message.

```typescript
const app = new BedrockAgentCoreApp({
  invocationHandler: {
    requestSchema: z.object({ message: z.string() }),
    process: async function* (request, context) {
      yield { token: 'Hello ' }
      yield { token: request.message }
      yield 'done' // plain string event
    },
  },
})
```

## Request context

Each invocation runs inside an `AsyncLocalStorage` scope. The context is passed as the
second handler argument and is also retrievable anywhere down the async call chain via
`getContext()`.

```typescript
import { getContext } from 'bedrock-agentcore/runtime'

function deepHelper() {
  const ctx = getContext() // RequestContext | undefined
  ctx?.log.info({ requestId: ctx.requestId }, 'inside helper')
}
```

`RequestContext` fields include:

- `sessionId?: string` — optional; AgentCore Runtime may invoke without one.
- `headers: Record<string, string>` — forwarded headers only (Authorization plus the
  runtime header allowlist; signing/restricted headers are dropped).
- `requestId?`, `workloadAccessToken?`, `oauth2CallbackUrl?`.
- `log: FastifyBaseLogger` — request-scoped logger; prefer this for correlated logs.

`runWithContext(context, fn)` is exported for advanced callers (tests / custom transports)
that need to establish a context scope manually.

## Health checks and ping status

`GET /ping` returns `{ status, time_of_last_update }` where `status` is `'Healthy'` or
`'HealthyBusy'`. Status is resolved by priority: **forced > custom `pingHandler` > automatic**
(automatic is `HealthyBusy` while any tracked async task is active).

```typescript
const app = new BedrockAgentCoreApp({
  invocationHandler: { process: async () => 'ok' },
  // Custom handler; may be sync or async, returns a HealthStatus.
  pingHandler: async () => (isWarm() ? 'Healthy' : 'HealthyBusy'),
})

// Pin the status for background work, then resume computed status:
app.forcePingStatus('HealthyBusy')
app.clearForcedPingStatus()
```

## Key constructor options (`BedrockAgentCoreAppParams`)

- `invocationHandler.process` — required; `(request, context) => result | Promise | AsyncGenerator`.
- `invocationHandler.requestSchema?` — Zod schema; validates `request.body` (invalid bodies
  get a `400`) and infers the handler's request type.
- `pingHandler?` — `() => HealthStatus | Promise<HealthStatus>`.
- `websocketHandler?` — registers a `GET /ws` endpoint when provided.
- `config?` — `logging` (enable/disable, `disableRequestLogging`, Fastify `options`) and
  `contentTypeParsers` for custom content types (`'application/json'`/`'text/plain'` are built in).

## Key methods

- `run(options?)` — starts the server. `options.port` (default `8080`), `options.host`
  (default `'0.0.0.0'`).
- `forcePingStatus(status)` / `clearForcedPingStatus()` — override/restore `/ping` status.
- `getCurrentPingStatus()` — current resolved `HealthStatus` (sync; async ping handlers fall
  back to automatic status).
- `addAsyncTask(name, metadata?)` / `completeAsyncTask(taskId)` / `asyncTask(fn)` /
  `getAsyncTaskInfo()` — track background work that influences automatic health status.

## Caveats

- Requires Node.js (uses `async_hooks` `AsyncLocalStorage`); engines require Node `>=20`.
- `getContext()` returns `undefined` outside a request scope (e.g. during app init).
- Forwarded `headers` are an allowlisted subset — do not expect arbitrary `x-amz-*`/`x-amzn-*`
  headers (except the `x-amzn-bedrock-agentcore-runtime-custom-` prefix) to be present.
- Streaming requires the caller to request `text/event-stream`; non-streaming JSON responses
  honor the client's `Accept` header.
