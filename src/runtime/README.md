# BedrockAgentCore Runtime

HTTP server infrastructure for hosting agents on AWS Bedrock AgentCore Runtime.

## Overview

The `BedrockAgentCoreApp` class provides an Express-based HTTP server that implements the AWS Bedrock AgentCore Runtime protocol. It handles health checks, agent invocations, and supports both JSON and streaming responses via Server-Sent Events (SSE).

## Installation

```bash
npm install bedrock-agentcore
```

## Basic Usage

```typescript
import { BedrockAgentCoreApp } from 'bedrock-agentcore/runtime'

// Define your handler function
const handler = async (request, context) => {
  console.log(`Processing request with session ${context.sessionId}`)
  return {
    message: 'Hello from BedrockAgentCore!',
    timestamp: new Date().toISOString(),
  }
}

// Create and start the server
const app = new BedrockAgentCoreApp({
  invocationHandler: { process: handler },
})
app.run()
```

The server will start on port 8080 and expose two endpoints:

- `GET /ping` - Health check endpoint
- `POST /invocations` - Handler invocation endpoint

## Request Validation with Zod

The runtime supports automatic request validation using Zod schemas. When a schema is provided, the request body is validated before being passed to your handler:

```typescript
import { BedrockAgentCoreApp } from 'bedrock-agentcore/runtime'
import { z } from 'zod'

// Define request schema
const requestSchema = z.object({
  message: z.string(),
  userId: z.number().optional(),
  metadata: z.record(z.string()).optional(),
})

const handler = async (request, context) => {
  // request is now typed as { message: string; userId?: number; metadata?: Record<string, string> }
  return {
    echo: request.message,
    sessionId: context.sessionId,
  }
}

const app = new BedrockAgentCoreApp({
  invocationHandler: {
    process: handler,
    requestSchema, // Validates and types the request
  },
})
app.run()
```

### Validation Benefits

- **Type Safety**: Request is automatically typed based on your Zod schema
- **Runtime Validation**: Invalid requests are rejected with 400 status code
- **Optional**: Validation is opt-in - omit `requestSchema` for untyped requests

## Handler Function

Your handler receives two parameters:

### Request

The JSON payload from AgentCore Runtime (typed as `unknown` for maximum flexibility).

### Context

An object containing:

- `sessionId` (string): Unique identifier for the session
- `headers` (Record<string, string>): Filtered HTTP headers (Authorization and Custom-\* headers only)
- `workloadAccessToken` (string | undefined): Workload access token for Identity SDK
- `requestId` (string | undefined): Request ID for tracing and logging (auto-generated if not provided)
- `oauth2CallbackUrl` (string | undefined): OAuth2 callback URL for authentication flows

## Streaming Responses

Handlers can return async generators to stream responses using Server-Sent Events:

```typescript
const streamingHandler = async function* (request, context) {
  // Yield multiple chunks
  yield { event: 'start', sessionId: context.sessionId }

  // Simulate processing
  for (let i = 0; i < 5; i++) {
    yield {
      event: 'progress',
      step: i + 1,
      data: `Processing step ${i + 1}`,
    }
  }

  yield { event: 'complete', result: 'done' }
}

const app = new BedrockAgentCoreApp({
  invocationHandler: { process: streamingHandler },
})
app.run()
```

The server automatically:

- Sets appropriate SSE headers (`Content-Type: text/event-stream`)
- Streams data chunks as `data:` events
- Sends `event: done` when complete
- Sends `event: error` if the stream throws an error
- Stops streaming if the client disconnects

## Configuration

Optional configuration can be passed in the config parameter:

```typescript
const app = new BedrockAgentCoreApp({
  invocationHandler: { process: handler },
  config: {
    logging: {
      enabled: true,
      level: 'debug', // 'debug' | 'info' | 'warn' | 'error'
    },
  },
})
```

### Configuration Options

- `logging`: Logging configuration (Note: logging is not yet implemented, but the configuration is reserved for future use)

## Protocol Details

### Health Check Endpoint

`GET /ping`

Returns:

```json
{
  "status": "Healthy",
  "time_of_last_update": 1734382800
}
```

### Invocation Endpoint

`POST /invocations`

Headers:

- `X-Amzn-Bedrock-AgentCore-Runtime-Session-Id`: Session identifier (required)

Request body:

- Any JSON payload (passed to your handler)

Response:

- JSON response from your handler, OR
- Server-Sent Events stream if handler returns async generator

## Error Handling

The server handles errors gracefully:

- **400 Bad Request**: Missing `sessionId`
- **500 Internal Server Error**: Handler throws an error

For streaming responses, errors are sent as SSE error events:

```
event: error
data: {"error":"Error message"}
```

## TypeScript Support

The package includes full TypeScript definitions:

```typescript
import {
  BedrockAgentCoreApp,
  Handler,
  WebSocketHandler,
  RequestContext,
  BedrockAgentCoreAppConfig,
} from 'bedrock-agentcore/runtime'
import { z } from 'zod'

// Handler with full typing
const requestSchema = z.object({
  message: z.string(),
  userId: z.number(),
})

const handler: Handler<z.infer<typeof requestSchema>> = async (
  request, // Typed as { message: string; userId: number }
  context: RequestContext
): Promise<unknown> => {
  // Your logic here
  return { result: 'success', message: request.message }
}

const websocketHandler: WebSocketHandler = async (socket, context) => {
  socket.send(JSON.stringify({ connected: true, sessionId: context.sessionId }))
}

const config: BedrockAgentCoreAppConfig = {
  logging: { enabled: true, level: 'info' },
}

const app = new BedrockAgentCoreApp({
  invocationHandler: { process: handler, requestSchema },
  websocketHandler,
  config,
})
app.run()
```

## Dynamic Health Check

The `/ping` endpoint returns dynamic health status based on your application's workload:

### Health Status Types

- `Healthy` - No active operations, ready for new work
- `HealthyBusy` - Currently processing operations

### Automatic Task Tracking

Track async operations automatically with the `asyncTask` decorator:

```typescript
const app = new BedrockAgentCoreApp({
  invocationHandler: { process: handler },
})

// Wrap your async function
const processData = app.asyncTask(async (data: string) => {
  // Status automatically becomes HealthyBusy during execution
  await heavyProcessing(data)
  // Status reverts to Healthy when complete
  return result
})

await processData('input')
```

### Manual Task Tracking

For more control, manually register and complete tasks:

```typescript
const app = new BedrockAgentCoreApp({
  invocationHandler: { process: handler },
})

// Register a task
const taskId = app.addAsyncTask('background-job', { priority: 'high' })

// Do work...
await doBackgroundWork()

// Mark as complete
app.completeAsyncTask(taskId)
```

### Custom Health Logic

Implement custom health check logic based on your application's needs:

```typescript
const app = new BedrockAgentCoreApp({
  invocationHandler: { process: handler },
  pingHandler: () => {
    // Check database connection, external dependencies, etc.
    return databaseConnected ? 'Healthy' : 'HealthyBusy'
  },
})

app.run()
```

### Task Introspection

Query active tasks for monitoring and debugging:

```typescript
const status = app.getAsyncTaskInfo()
console.log(`Active tasks: ${status.activeCount}`)

status.runningJobs.forEach((job) => {
  console.log(`  ${job.name}: ${job.duration.toFixed(2)}s`)
})
```

## Client Disconnect Handling

The server automatically detects when clients disconnect and stops processing:

```typescript
const longRunningHandler = async function* (request, context) {
  for (let i = 0; i < 1000; i++) {
    // If client disconnects, iteration stops automatically
    yield { progress: i }
  }
}
```

This prevents wasted resources on disconnected clients.

## Observability

The SDK integrates with OpenTelemetry without owning the tracing pipeline. On construction (and on each request, to catch a provider swap), `BedrockAgentCoreApp` auto-registers a `BaggageSpanProcessor` on the **ambient** OpenTelemetry `TracerProvider`. The SDK never creates a `TracerProvider` or exporter itself — it only stamps spans created by whatever provider is already active.

The processor stamps every span with two routing-experiment attributes (preview, gateway-specific) when present in the request:

- `aws.agentcore.gateway.routing_experiment_arn`
- `aws.agentcore.gateway.routing_experiment_variant_name`

Values come from the W3C `baggage` header of the request (parsed into the request context), with a fallback to OTel baggage on the span's parent context for root spans created before the request context is set. No request or response payload is ever read or written to a span.

### Enabling traces on AgentCore Runtime

To actually export traces, run Node with the AWS Distro for OpenTelemetry (ADOT) Node auto-instrumentation, which sets up the `TracerProvider`, the OTLP exporter, and framework auto-instrumentation:

```bash
node --require @aws/aws-distro-opentelemetry-node-autoinstrumentation/register your-app.js
```

`@opentelemetry/api` must be installed (it is declared as an optional peer dependency). When `@opentelemetry/api` is not installed, the processor registration silently no-ops and the rest of the SDK behaves normally.

> Note: the routing-experiment attributes are in preview and may change in future releases.

## WebSocket Support

The server supports WebSocket connections for real-time bidirectional communication:

```typescript
import { BedrockAgentCoreApp } from 'bedrock-agentcore/runtime'

const app = new BedrockAgentCoreApp({
  invocationHandler: {
    process: async (request, context) => {
      return { message: 'HTTP response', sessionId: context.sessionId }
    },
  },
  websocketHandler: async (socket, context) => {
    // Send welcome message
    socket.send(
      JSON.stringify({
        type: 'connected',
        sessionId: context.sessionId,
      })
    )

    // Handle incoming messages
    socket.on('message', (message) => {
      const data = JSON.parse(message)
      socket.send(
        JSON.stringify({
          type: 'echo',
          received: data,
          sessionId: context.sessionId,
        })
      )
    })
  },
})

app.run()
```

### WebSocket Endpoint

`GET /ws`

The WebSocket endpoint is only available when a `websocketHandler` is provided. The handler receives:

- `socket`: Fastify WebSocket connection object
- `context`: Same RequestContext as HTTP handlers (sessionId, headers, etc.)

### Session Context

WebSocket connections receive the same session context as HTTP requests:

- Session ID from `x-amzn-bedrock-agentcore-runtime-session-id` header
- Access to request headers
- Workload access token (if present)

### Error Handling

WebSocket errors are automatically handled:

- Connection errors close the socket with code 1011
- Handler errors are logged and the connection is terminated
- Client disconnections are handled gracefully

## AG-UI Protocol

`AGUIApp` is a separate serving primitive for the [AG-UI protocol](https://docs.ag-ui.com).
It serves a **single** agent handler over the two transports the AG-UI contract defines
for the same event stream:

- `POST /invocations` — Server-Sent Events (unidirectional server→client streaming)
- `GET /ws` — WebSocket (the same AG-UI events as text frames)
- `GET /ping` — health check

It lives at its own entry point and is **not** exported from `bedrock-agentcore/runtime`,
so the base runtime never loads the AG-UI packages. Import it from the
`bedrock-agentcore/runtime/ag-ui` subpath.

### Installation

`@ag-ui/core` and `@ag-ui/encoder` are optional peer dependencies — install them only when
you use `AGUIApp`:

```bash
npm install @ag-ui/core @ag-ui/encoder
```

If they are missing, `AGUIApp` throws an actionable error explaining how to install them.

### Usage

```typescript
import { AGUIApp } from 'bedrock-agentcore/runtime/ag-ui'
import { EventType } from '@ag-ui/core'

const app = new AGUIApp({
  handler: async function* (input, context) {
    // input is a validated RunAgentInput; context is the AgentCore RequestContext
    yield { type: EventType.RUN_STARTED, threadId: input.threadId, runId: input.runId }
    yield {
      type: EventType.TEXT_MESSAGE_CHUNK,
      messageId: 'msg-1',
      delta: `Hello from session ${context.sessionId ?? 'unknown'}`,
    }
    yield { type: EventType.RUN_FINISHED, threadId: input.threadId, runId: input.runId }
  },
})

app.run({ port: 8080 })
```

The handler is an async generator that receives `(input, context)` and yields AG-UI events.
The **same** handler is served over both SSE and WebSocket. When the body is malformed JSON
or fails `RunAgentInput` validation, the SSE endpoint returns HTTP 400 (the stream has not
started). An error thrown _after_ streaming has begun is emitted as a `RUN_ERROR` event on
the open stream. Over WebSocket, a bad/invalid first message closes the socket with code
1003, and a mid-stream error sends a `RUN_ERROR` frame before closing.

`run({ port, host })` auto-detects the host when omitted: `0.0.0.0` inside a container,
`127.0.0.1` otherwise. For tests or embedding, use `buildAgUiApp(handler, options?)` to get
the configured Fastify instance, or `serveAgUi(handler, options?)` to build and start in one call.

### LangGraph agents

To produce the AG-UI event stream for a [LangGraph](https://langchain-ai.github.io/langgraphjs/)
agent, use [`@ag-ui/langgraph`](https://www.npmjs.com/package/@ag-ui/langgraph) to generate the
events and yield them from your `AGUIApp` handler. This SDK intentionally does not ship a
separate LangGraph adapter.

## A2A Protocol

The A2A serving primitive exposes any [A2A protocol](https://a2a-protocol.org) agent over a
Bedrock-compatible HTTP server. Like the Python SDK, it is **framework-agnostic**: it works with
**any** [`@a2a-js/sdk`](https://www.npmjs.com/package/@a2a-js/sdk) `AgentExecutor` — the SDK does
not bundle a framework adapter. It builds an [Express](https://expressjs.com) app that serves:

- `POST /` — A2A JSON-RPC (`message/send`, `message/stream`, `tasks/*`, …)
- `GET /.well-known/agent-card.json` — the agent card
- `GET /ping` — Bedrock-style health check (`{ status, time_of_last_update }`)

It lives at its own entry point and is **not** exported from `bedrock-agentcore/runtime`, so the
base runtime never loads `@a2a-js/sdk` or `express`. Import it from the
`bedrock-agentcore/runtime/a2a` subpath.

### Installation

`@a2a-js/sdk` and `express` are optional peer dependencies — install them only when you use the
A2A serving primitive:

```bash
npm install @a2a-js/sdk express
```

If they are missing, `buildA2AApp`/`serveA2A` throw an actionable error explaining how to install
them.

### Usage

```typescript
import { serveA2A } from 'bedrock-agentcore/runtime/a2a'
import type { AgentExecutor } from '@a2a-js/sdk/server'

const executor: AgentExecutor = {
  async execute(requestContext, eventBus) {
    // The AgentCore RequestContext (session id, forwardable headers, OAuth2
    // callback URL, workload token, routing-experiment baggage) is available
    // here and inside any identity/tool calls via getContext().
    eventBus.publish({
      kind: 'message',
      role: 'agent',
      messageId: crypto.randomUUID(),
      parts: [{ kind: 'text', text: 'Hello from A2A' }],
      contextId: requestContext.contextId,
    })
    eventBus.finished()
  },
  async cancelTask() {
    // Handle cancellation.
  },
}

// Auto-detects the host (0.0.0.0 inside a container, else 127.0.0.1) and
// listens on port 9000 by default.
serveA2A(executor, { port: 9000 })
```

The agent card is built automatically by introspecting the executor (`executor.agent.name` /
`executor.agent.description`, with generic fallbacks). Pass `agentCard` to override it. The card's
`url` is taken from the `AGENTCORE_RUNTIME_URL` environment variable when set (defaulting to
`http://localhost:9000/`); a provided card's `url` is overridden by that env var when present.

Build a `runtime/invocations` URL for a deployed agent from its ARN with `buildRuntimeUrl`:

```typescript
import { buildRuntimeUrl } from 'bedrock-agentcore/runtime/a2a'

buildRuntimeUrl('arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/my-agent-abc')
// 'https://bedrock-agentcore.us-east-1.amazonaws.com/runtimes/arn%3A...%2Fmy-agent-abc/invocations'
```

The region is taken from the optional second argument or extracted from the ARN; it is validated
(guarding against SSRF via a crafted region) and the ARN is URL-encoded into the path.

For tests or embedding, use `buildA2AApp(executor, options?)` to get the configured Express app
(for example, to drive it with [supertest](https://www.npmjs.com/package/supertest)); `serveA2A`
is `buildA2AApp` followed by `app.listen(...)`.

### Bedrock context

Every request runs inside a `runWithContext(...)` scope established by an Express middleware (the
TypeScript equivalent of the Python SDK's `BedrockCallContextBuilder`), so `getContext()` returns
the per-request `RequestContext` throughout the executor and any identity/tool calls it makes.
`@a2a-js/sdk`'s own context hook is a narrow `UserBuilder` (`req -> User`), so the Bedrock context
is injected via this middleware rather than that hook.

### LangGraph agents

There is no official `@a2a-js/sdk` LangGraph executor. To serve a
[LangGraph](https://langchain-ai.github.io/langgraphjs/) agent over A2A, wrap it in your own
`AgentExecutor` — sketch:

```typescript
import type { AgentExecutor } from '@a2a-js/sdk/server'

const langGraphExecutor: AgentExecutor = {
  async execute(requestContext, eventBus) {
    // 1. Pull the user's text from requestContext.userMessage.parts.
    // 2. Invoke / stream your compiled LangGraph graph.
    // 3. For each chunk, eventBus.publish({ kind: 'message', role: 'agent', ... })
    //    (or publish Task / TaskStatusUpdateEvent objects for task semantics).
    // 4. eventBus.finished() when the run completes.
  },
  async cancelTask(taskId, eventBus) {
    // Stop the run and publish a final 'canceled' status event.
  },
}
```

This SDK intentionally does not ship a full LangGraph adapter.

## AWS Bedrock AgentCore Runtime Integration

When deploying to AWS Bedrock AgentCore Runtime:

1. Your application must listen on port 8080
2. The runtime calls `GET /ping` to check health
3. The runtime calls `POST /invocations` to invoke your agent
4. Session IDs are provided via the `X-Amzn-Bedrock-AgentCore-Runtime-Session-Id` header

This package handles all these requirements automatically.

## Examples

### Simple Echo Handler

```typescript
import { BedrockAgentCoreApp } from 'bedrock-agentcore/runtime'

const app = new BedrockAgentCoreApp({
  invocationHandler: {
    process: async (request, context) => {
      return {
        echo: request,
        sessionId: context.sessionId,
        timestamp: new Date().toISOString(),
      }
    },
  },
})

app.run()
```

### Data Processing Handler

```typescript
import { BedrockAgentCoreApp } from 'bedrock-agentcore/runtime'
import { z } from 'zod'

const requestSchema = z.object({
  data: z.array(z.number()),
})

const app = new BedrockAgentCoreApp({
  invocationHandler: {
    requestSchema,
    process: async (request, context) => {
      // request.data is typed as number[]
      const processed = request.data.map((x) => x * 2)

      return {
        result: processed,
        sessionId: context.sessionId,
      }
    },
  },
})

app.run()
```

### Streaming Analytics Handler

```typescript
import { BedrockAgentCoreApp } from 'bedrock-agentcore/runtime'

const app = new BedrockAgentCoreApp({
  invocationHandler: {
    process: async function* (request: any, context) {
      yield { status: 'started', sessionId: context.sessionId }

      // Perform analysis in steps
      const steps = ['load', 'analyze', 'summarize', 'complete']

      for (const step of steps) {
        const result = await performStep(step, request)
        yield {
          step,
          result,
          timestamp: new Date().toISOString(),
        }
      }
    },
  },
})

app.run()
```

## License

Apache-2.0
