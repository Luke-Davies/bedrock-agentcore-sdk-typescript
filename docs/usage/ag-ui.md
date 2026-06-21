# AG-UI Protocol Serving

Serve a single agent handler over the [AG-UI](https://github.com/ag-ui-protocol) protocol on the Bedrock AgentCore runtime. One `AGUIHandler` async generator yields AG-UI events that are exposed over two interchangeable transports — Server-Sent Events (`POST /invocations`) and WebSocket (`GET /ws`) — plus a `GET /ping` health check.

This is a separate entry point from `BedrockAgentCoreApp`: it is **not** re-exported from `runtime/index.ts`, so the base runtime never loads `@ag-ui/*`. Import it via the dedicated subpath.

## Install

```bash
npm install bedrock-agentcore @ag-ui/core @ag-ui/encoder
```

`@ag-ui/core` and `@ag-ui/encoder` are **optional peer dependencies** (loaded lazily). If they are missing, constructing an app throws an actionable error telling you to install them. Optionally add `@ag-ui/langgraph` if you want to drive the stream from a LangGraph agent (see below).

## Import

```typescript
import {
  AGUIApp,
  buildAgUiApp,
  serveAgUi,
  loadAgUi,
} from 'bedrock-agentcore/runtime/ag-ui'
import type {
  AGUIHandler,
  AGUIAppOptions,
  AGUIAppParams,
  AGUIRunOptions,
} from 'bedrock-agentcore/runtime/ag-ui'

// AG-UI event types come from the optional peer:
import { EventType } from '@ag-ui/core'
```

## Minimal end-to-end example

The handler is an async generator `(input: RunAgentInput, context: RequestContext) => AsyncGenerator<BaseEvent>`. Both arguments are always passed.

```typescript
import { serveAgUi } from 'bedrock-agentcore/runtime/ag-ui'
import type { AGUIHandler } from 'bedrock-agentcore/runtime/ag-ui'
import { EventType } from '@ag-ui/core'

const handler: AGUIHandler = async function* (input, context) {
  // input is a validated RunAgentInput; context is the per-request AgentCore context.
  yield { type: EventType.RUN_STARTED, threadId: input.threadId, runId: input.runId }

  yield {
    type: EventType.TEXT_MESSAGE_CHUNK,
    messageId: 'msg-1',
    delta: `Hello from session ${context.sessionId ?? 'unknown'}`,
  }

  yield { type: EventType.RUN_FINISHED, threadId: input.threadId, runId: input.runId }
}

// Starts a Fastify server: POST /invocations (SSE), GET /ws (WebSocket), GET /ping.
serveAgUi(handler, { port: 8080 })
```

### Class form

```typescript
import { AGUIApp } from 'bedrock-agentcore/runtime/ag-ui'

const app = new AGUIApp({ handler })
app.run({ port: 8080 }) // host auto-detected: 0.0.0.0 in a container, else 127.0.0.1
```

### Driving the stream from a LangGraph agent

`@ag-ui/langgraph` can convert a LangGraph agent's output into the AG-UI `BaseEvent` stream. Adapt that stream inside your `AGUIHandler` and `yield` each event — the serving layer here is agnostic to how the events are produced.

## Key APIs

- **`new AGUIApp(params)`** — `params.handler` (required), plus optional `pingHandler` and `logging`. Validates `@ag-ui/*` are installed at construction time.
  - `app.run(options?)` — registers routes and starts listening. `AGUIRunOptions`: `port` (default `8080`), `host` (auto-detected).
  - `app.register()` — registers the WebSocket plugin + routes and awaits readiness (without listening).
  - `app.fastify` — the underlying `FastifyInstance` (for tests, `inject`, or mounting).
- **`buildAgUiApp(handler, options?)`** — `Promise<FastifyInstance>`; constructs an `AGUIApp`, registers routes, and returns the ready Fastify instance. Useful for testing via `fastify.inject(...)`.
- **`serveAgUi(handler, options?)`** — one-call build-and-serve; accepts `AGUIAppOptions & AGUIRunOptions` (`pingHandler`, `logging`, `port`, `host`).
- **`loadAgUi()`** — lazily resolves the optional peers, throwing the install instruction if absent.

### Options (`AGUIAppOptions`)

- `pingHandler?: () => HealthStatus | Promise<HealthStatus>` — custom `GET /ping` status. If it throws (or is omitted), the endpoint reports `Healthy`.
- `logging?` — Fastify logging config (same shape as `BedrockAgentCoreAppConfig.logging`).

## Transport behavior & caveats

- **`POST /invocations` (SSE):** body is validated with `RunAgentInputSchema`. Malformed JSON returns `400 { error: 'Invalid JSON', details }`; an invalid `RunAgentInput` returns `400 { error: 'Invalid RunAgentInput', details }`. Errors that occur **after** streaming starts are emitted as an `EventType.RUN_ERROR` event on the open connection (the HTTP status cannot change). The response `Content-Type` is dictated by the encoder, honoring the client's `Accept` header (e.g. a protobuf media type).
- **`GET /ws` (WebSocket):** client sends exactly one JSON message (the `RunAgentInput`); the server streams AG-UI events as text frames, then closes. Bad JSON or invalid input closes with code `1003`. No `Accept` negotiation — frames are SSE-encoded text. A mid-stream error sends a `RUN_ERROR` frame before closing.
- **`GET /ping`** returns `{ status, time_of_last_update }`.
- The subpath `bedrock-agentcore/runtime/ag-ui` is the **only** way to import this; it is deliberately not part of the base `runtime` barrel.
