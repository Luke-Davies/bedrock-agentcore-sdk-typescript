/**
 * AG-UI protocol serving for the Bedrock AgentCore runtime.
 *
 * Exposes a single agent handler over the two alternative transports the AG-UI
 * contract defines for the same event stream:
 *
 * - `POST /invocations` — Server-Sent Events (unidirectional server→client).
 * - `GET /ws` — WebSocket (the same AG-UI events as text frames).
 * - `GET /ping` — health check.
 *
 * This is a net-new serving primitive that lives alongside
 * {@link BedrockAgentCoreApp}. It reuses the runtime substrate (Fastify +
 * `@fastify/websocket`, the shared request-context extraction, the baggage span
 * processor) but is intentionally a separate entry point: it is NOT re-exported
 * from `runtime/index.ts`, so the base runtime never loads `@ag-ui/*`. Import it
 * via the `bedrock-agentcore/runtime/ag-ui` subpath.
 *
 * `@ag-ui/core` and `@ag-ui/encoder` are optional peer dependencies. They are
 * loaded lazily (see {@link loadAgUi}); if absent, an actionable error explains
 * how to install them. Mirrors the Python SDK's `bedrock_agentcore.runtime.ag_ui`.
 *
 * @packageDocumentation
 */

import { createRequire } from 'module'
import Fastify from 'fastify'
import type { FastifyInstance, FastifyLoggerOptions, FastifyRequest, FastifyReply } from 'fastify'
import type { WebSocket } from '@fastify/websocket'
import type { BaseEvent, RunAgentInput, RunErrorEvent } from '@ag-ui/core'
import type { EventEncoder } from '@ag-ui/encoder'
import type { RequestContext, HealthStatus, HealthCheckResponse, BedrockAgentCoreAppConfig } from './types.js'
import { runWithContext } from './context.js'
import { buildRequestContext } from './request-context.js'
import { ensureBaggageProcessorRegistered } from './tracing.js'
import { isRunningInContainer } from '../identity/local-dev.js'

const require = createRequire(import.meta.url)

/**
 * Handler for an AG-UI agent.
 *
 * Receives the validated {@link RunAgentInput} and the per-request
 * {@link RequestContext}, and yields AG-UI events. The same handler is served
 * over both SSE (`POST /invocations`) and WebSocket (`GET /ws`).
 *
 * Unlike the Python SDK — which inspects the handler signature to decide whether
 * to pass a context — TypeScript always passes both arguments. Implement the
 * handler as an async generator.
 *
 * @param input - The validated AG-UI run input.
 * @param context - The per-request AgentCore context (session id, headers, etc.).
 * @returns An async generator yielding AG-UI events.
 *
 * @example
 * ```typescript
 * import { EventType } from '@ag-ui/core'
 * import type { AGUIHandler } from 'bedrock-agentcore/runtime/ag-ui'
 *
 * const handler: AGUIHandler = async function* (input, context) {
 *   yield { type: EventType.RUN_STARTED, threadId: input.threadId, runId: input.runId }
 *   yield { type: EventType.RUN_FINISHED, threadId: input.threadId, runId: input.runId }
 * }
 * ```
 */
export type AGUIHandler = (input: RunAgentInput, context: RequestContext) => AsyncGenerator<BaseEvent, void, unknown>

/**
 * The slice of `@ag-ui/core` and `@ag-ui/encoder` this module uses at runtime.
 * Typed structurally so the lazy loader stays typed without a runtime import.
 */
interface AgUiModules {
  /** `@ag-ui/core`'s zod schema for validating `RunAgentInput`. */
  RunAgentInputSchema: {
    safeParse(value: unknown): { success: true; data: RunAgentInput } | { success: false; error: { issues: unknown[] } }
  }
  /** `@ag-ui/core`'s `EventType` enum (only `RUN_ERROR` is referenced here). */
  EventType: { RUN_ERROR: RunErrorEvent['type'] }
  /** `@ag-ui/encoder`'s `EventEncoder` constructor. */
  EventEncoder: new (params?: { accept?: string }) => EventEncoder
}

/** Cached resolution of the optional AG-UI modules. */
let _agUiModules: AgUiModules | undefined

/**
 * Lazily resolve `@ag-ui/core` + `@ag-ui/encoder`, throwing an actionable error
 * when they are not installed.
 *
 * Mirrors the Python SDK's `_check_ag_ui_sdk`: the AG-UI packages are optional
 * peers, so this is the seam that turns a missing dependency into a clear
 * install instruction instead of an opaque module-resolution failure.
 *
 * @returns The runtime members of `@ag-ui/core` and `@ag-ui/encoder`.
 * @throws Error if `@ag-ui/core` or `@ag-ui/encoder` cannot be loaded.
 */
export function loadAgUi(): AgUiModules {
  if (_agUiModules !== undefined) {
    return _agUiModules
  }
  let core: { RunAgentInputSchema: AgUiModules['RunAgentInputSchema']; EventType: AgUiModules['EventType'] }
  let encoder: { EventEncoder: AgUiModules['EventEncoder'] }
  try {
    core = require('@ag-ui/core')
    encoder = require('@ag-ui/encoder')
  } catch {
    throw new Error(
      'AG-UI protocol support requires the @ag-ui/core and @ag-ui/encoder packages. ' +
        'Install them with: npm install @ag-ui/core @ag-ui/encoder'
    )
  }
  _agUiModules = {
    RunAgentInputSchema: core.RunAgentInputSchema,
    EventType: core.EventType,
    EventEncoder: encoder.EventEncoder,
  }
  return _agUiModules
}

/**
 * Build a {@link RunErrorEvent} for a mid-stream failure.
 *
 * `@ag-ui/core` exposes events as zod-inferred object types (not classes), so an
 * error event is a plain object literal — the parity equivalent of Python's
 * `RunErrorEvent(message=..., code="INTERNAL_ERROR")`.
 *
 * @param error - The thrown value.
 * @param runErrorType - The `EventType.RUN_ERROR` literal from `@ag-ui/core`.
 * @returns A `RunErrorEvent` describing the failure.
 */
function toRunErrorEvent(error: unknown, runErrorType: RunErrorEvent['type']): RunErrorEvent {
  return { type: runErrorType, message: String(error), code: 'INTERNAL_ERROR' }
}

/**
 * Options for {@link AGUIApp}, {@link buildAgUiApp}, and {@link serveAgUi}.
 */
export interface AGUIAppOptions {
  /**
   * Optional health-status handler for `GET /ping`. May be sync or async; when
   * omitted (or when it throws) the endpoint reports `Healthy`.
   */
  pingHandler?: () => HealthStatus | Promise<HealthStatus>
  /**
   * Optional logging configuration for the underlying Fastify instance, reusing
   * the same shape as {@link BedrockAgentCoreAppConfig.logging}.
   */
  logging?: BedrockAgentCoreAppConfig['logging']
}

/**
 * Parameters for the {@link AGUIApp} constructor.
 */
export interface AGUIAppParams extends AGUIAppOptions {
  /**
   * The agent handler served on both `POST /invocations` (SSE) and `GET /ws`
   * (WebSocket).
   */
  handler: AGUIHandler
}

/**
 * Options accepted by {@link AGUIApp.run}.
 */
export interface AGUIRunOptions {
  /** Port to listen on (default 8080). */
  port?: number
  /**
   * Host to bind to. Auto-detected when omitted: `0.0.0.0` inside a container
   * (so the port is reachable), otherwise `127.0.0.1`. Parity with the Python
   * SDK's `serve_ag_ui`.
   */
  host?: string
}

/**
 * Bedrock AgentCore AG-UI application.
 *
 * Serves one {@link AGUIHandler} over SSE (`POST /invocations`) and WebSocket
 * (`GET /ws`), plus a `GET /ping` health check, on a Fastify instance. Build the
 * underlying instance with {@link buildAgUiApp} (for tests/embedding) or start a
 * server directly with {@link serveAgUi}.
 *
 * @example
 * ```typescript
 * import { AGUIApp } from 'bedrock-agentcore/runtime/ag-ui'
 * import { EventType } from '@ag-ui/core'
 *
 * const app = new AGUIApp({
 *   handler: async function* (input, context) {
 *     yield { type: EventType.RUN_STARTED, threadId: input.threadId, runId: input.runId }
 *     yield { type: EventType.RUN_FINISHED, threadId: input.threadId, runId: input.runId }
 *   },
 * })
 *
 * app.run({ port: 8080 })
 * ```
 */
export class AGUIApp {
  private readonly _handler: AGUIHandler
  private readonly _pingHandler: (() => HealthStatus | Promise<HealthStatus>) | undefined
  private readonly _app: FastifyInstance
  private _lastStatusUpdateTime: number = Date.now()

  /**
   * Create a new AG-UI application.
   *
   * Validates that `@ag-ui/core` and `@ag-ui/encoder` are installed (throwing an
   * actionable error otherwise), registers the baggage span processor, and
   * configures the Fastify instance. Routes and the WebSocket plugin are wired
   * lazily in {@link buildAgUiApp}/{@link run}.
   *
   * @param params - The handler plus optional ping/logging configuration.
   */
  constructor(params: AGUIAppParams) {
    if (!params || typeof params !== 'object' || typeof params.handler !== 'function') {
      throw new Error(
        'AGUIApp constructor requires an object with a handler property. ' +
          'Usage: new AGUIApp({ handler: async function* (input, context) { ... } })'
      )
    }

    // Fail fast with an actionable message if the optional peers are missing.
    loadAgUi()

    this._handler = params.handler
    this._pingHandler = params.pingHandler ?? undefined

    // Register the BaggageSpanProcessor on the ambient OpenTelemetry
    // TracerProvider so routing-experiment attributes are stamped on spans.
    // No-ops when @opentelemetry/api is not installed (mirrors BedrockAgentCoreApp).
    ensureBaggageProcessorRegistered()

    this._app = Fastify({
      logger: this._getLoggerConfig(params.logging),
      disableRequestLogging: params.logging?.disableRequestLogging ?? ((req): boolean => req.url === '/ping'),
    })
  }

  /**
   * The configured Fastify instance.
   *
   * Exposed for tests and embedding (mount/inject); call {@link buildAgUiApp}
   * first to register routes, or {@link run} to register and start listening.
   *
   * @returns The underlying Fastify instance.
   */
  public get fastify(): FastifyInstance {
    return this._app
  }

  /**
   * Register the WebSocket plugin and the AG-UI routes on the Fastify instance,
   * then wait for it to be ready.
   *
   * Idempotent for the caller's purposes: invoked once by {@link buildAgUiApp}
   * and {@link run}.
   *
   * @returns A promise that resolves once the instance is ready.
   */
  public async register(): Promise<void> {
    const fastifyWebsocket = require('@fastify/websocket')
    await this._app.register(fastifyWebsocket)

    // Custom JSON parser so malformed bodies surface as the AG-UI 400 shape
    // ({ error: 'Invalid JSON', details }) rather than Fastify's default error
    // body — parity with the Python SDK's explicit "Invalid JSON" response.
    this._app.addContentTypeParser(
      'application/json',
      { parseAs: 'string' },
      (_request, body: string, done: (err: Error | null, value?: unknown) => void) => {
        try {
          done(null, JSON.parse(body))
        } catch (error) {
          const parseError = new Error(String(error)) as Error & { statusCode?: number; agUiInvalidJson?: boolean }
          parseError.statusCode = 400
          parseError.agUiInvalidJson = true
          done(parseError)
        }
      }
    )

    this._app.setErrorHandler((error, _request, reply) => {
      const tagged = error as Error & { statusCode?: number; agUiInvalidJson?: boolean }
      if (tagged.agUiInvalidJson) {
        return reply.status(400).send({ error: 'Invalid JSON', details: tagged.message })
      }
      const statusCode = typeof tagged.statusCode === 'number' ? tagged.statusCode : 500
      return reply.status(statusCode).send({ error: tagged.message })
    })

    this._app.get('/ping', this._handlePing.bind(this))
    this._app.post('/invocations', this._handleInvocation.bind(this))
    this._app.get('/ws', { websocket: true }, this._handleWebSocket.bind(this))

    await this._app.ready()
  }

  /**
   * Register routes and start the AG-UI server.
   *
   * @param options - Optional `port` (default 8080) and `host` (auto-detected
   *   when omitted: `0.0.0.0` in a container, else `127.0.0.1`).
   */
  run(options?: AGUIRunOptions): void {
    const port = options?.port ?? 8080
    const host = options?.host ?? (isRunningInContainer() ? '0.0.0.0' : '127.0.0.1')

    this.register()
      .then(() => this._app.listen({ port, host }))
      .then(() => {
        this._app.log.info(`AG-UI server listening on ${host}:${port}`)
      })
      .catch((error: Error) => {
        this._app.log.error(error)
        process.exit(1)
      })
  }

  // -- SSE transport (POST /invocations) ------------------------------------

  /**
   * Handle `POST /invocations` — parse {@link RunAgentInput}, then stream AG-UI
   * events via Server-Sent Events.
   *
   * Returns HTTP 400 for malformed JSON or an invalid `RunAgentInput` (the
   * stream has not started, so a proper HTTP error is appropriate). Errors that
   * occur *during* streaming are emitted as a `RunErrorEvent` on the open SSE
   * connection — the status line cannot change once bytes have been written.
   *
   * The response is streamed manually (rather than via `@fastify/sse`) because
   * `EventEncoder.encode` already returns wire-format SSE frames, and the
   * encoder also dictates the `Content-Type` (which may be a protobuf media type
   * when the client's `Accept` requests it).
   *
   * @param request - The Fastify request.
   * @param reply - The Fastify reply.
   * @returns A promise that resolves when the response is complete.
   */
  private async _handleInvocation(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { RunAgentInputSchema, EventType, EventEncoder } = loadAgUi()

    const context = buildRequestContext(request)

    // Fastify parses application/json bodies; a parser failure surfaces before
    // the handler runs. Guard against a non-object body (e.g. empty/text body).
    const body = request.body
    if (body === undefined || body === null || typeof body !== 'object') {
      await reply.status(400).send({ error: 'Invalid JSON', details: 'Request body must be a JSON object' })
      return
    }

    const parsed = RunAgentInputSchema.safeParse(body)
    if (!parsed.success) {
      await reply.status(400).send({ error: 'Invalid RunAgentInput', details: parsed.error.issues })
      return
    }
    const runInput = parsed.data

    const acceptHeader = request.headers.accept
    const encoder = new EventEncoder(acceptHeader !== undefined ? { accept: acceptHeader } : {})

    // Take over the socket and stream the encoder output verbatim. encode()
    // already produces fully-formed SSE frames (`data: {...}\n\n`).
    reply.hijack()
    const raw = reply.raw
    raw.writeHead(200, {
      'Content-Type': encoder.getContentType(),
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    })

    try {
      await runWithContext(context, async () => {
        for await (const event of this._handler(runInput, context)) {
          if (raw.writableEnded || raw.destroyed) {
            break
          }
          raw.write(encoder.encode(event))
        }
      })
    } catch (error) {
      this._app.log.error(error, 'Error during AG-UI SSE streaming')
      if (!raw.writableEnded && !raw.destroyed) {
        try {
          raw.write(encoder.encode(toRunErrorEvent(error, EventType.RUN_ERROR)))
        } catch {
          // The socket may already be gone; nothing more we can do.
        }
      }
    } finally {
      if (!raw.writableEnded) {
        raw.end()
      }
    }
  }

  // -- WebSocket transport (/ws) --------------------------------------------

  /**
   * Handle `GET /ws` — the same agent handler over a WebSocket.
   *
   * Protocol: the client connects, sends a single JSON message
   * ({@link RunAgentInput}), the server streams AG-UI events as text frames, then
   * closes. A bad-JSON or invalid-`RunAgentInput` message closes with code 1003.
   * An early disconnect simply returns. A mid-stream error sends a `RunErrorEvent`
   * text frame before closing.
   *
   * Close codes: 1003 (unacceptable data — bad JSON / invalid input). 1011 is
   * reserved for an internal/setup failure; since the handler is required by the
   * constructor, it cannot arise from a missing handler here.
   *
   * @param socket - The WebSocket connection.
   * @param request - The upgraded Fastify request.
   * @returns A promise that resolves when the connection has been handled.
   */
  private async _handleWebSocket(socket: WebSocket, request: FastifyRequest): Promise<void> {
    const { RunAgentInputSchema, EventType, EventEncoder } = loadAgUi()

    const context = buildRequestContext(request)

    // Receive exactly one message (the RunAgentInput) or observe a disconnect.
    const firstMessage = await new Promise<{ data: string } | { closed: true }>((resolve) => {
      const onMessage = (data: unknown): void => {
        cleanup()
        resolve({ data: String(data) })
      }
      const onClose = (): void => {
        cleanup()
        resolve({ closed: true })
      }
      const cleanup = (): void => {
        socket.off('message', onMessage)
        socket.off('close', onClose)
        socket.off('error', onClose)
      }
      socket.once('message', onMessage)
      socket.once('close', onClose)
      socket.once('error', onClose)
    })

    if ('closed' in firstMessage) {
      // Disconnected before sending input — nothing to do.
      return
    }

    let payload: unknown
    try {
      payload = JSON.parse(firstMessage.data)
    } catch {
      socket.close(1003, 'Invalid JSON')
      return
    }

    const parsed = RunAgentInputSchema.safeParse(payload)
    if (!parsed.success) {
      socket.close(1003, 'Invalid RunAgentInput')
      return
    }
    const runInput = parsed.data

    // No Accept negotiation over WebSocket: frames are encoded as SSE text.
    const encoder = new EventEncoder()

    try {
      await runWithContext(context, async () => {
        for await (const event of this._handler(runInput, context)) {
          if (socket.readyState !== socket.OPEN) {
            break
          }
          socket.send(encoder.encode(event))
        }
      })
    } catch (error) {
      this._app.log.error(error, 'Error during AG-UI WebSocket streaming')
      if (socket.readyState === socket.OPEN) {
        try {
          socket.send(encoder.encode(toRunErrorEvent(error, EventType.RUN_ERROR)))
        } catch {
          // The socket may already be gone; fall through to close.
        }
      }
    } finally {
      if (socket.readyState === socket.OPEN || socket.readyState === socket.CONNECTING) {
        try {
          socket.close()
        } catch {
          // Already closing/closed.
        }
      }
    }
  }

  // -- ping -----------------------------------------------------------------

  /**
   * Handle `GET /ping` — health check.
   *
   * Reuses the {@link BedrockAgentCoreApp} response shape
   * (`{ status, time_of_last_update }`). When a custom ping handler is supplied
   * it is awaited; failures fall back to `Healthy`.
   *
   * @param _request - The Fastify request (unused).
   * @param reply - The Fastify reply.
   * @returns A promise that resolves once the response is sent.
   */
  private async _handlePing(_request: FastifyRequest, reply: FastifyReply): Promise<void> {
    let status: HealthStatus = 'Healthy'
    try {
      if (this._pingHandler !== undefined) {
        status = await this._pingHandler()
      }
    } catch {
      this._app.log.warn('Custom ping handler failed, falling back to Healthy')
      status = 'Healthy'
    }
    this._lastStatusUpdateTime = Date.now()
    const response: HealthCheckResponse = {
      status,
      time_of_last_update: Math.floor(this._lastStatusUpdateTime / 1000),
    }
    await reply.send(response)
  }

  /**
   * Resolve the Fastify logger configuration from the optional logging options,
   * mirroring {@link BedrockAgentCoreApp}.
   *
   * @param logging - The logging options, if any.
   * @returns A Fastify logger configuration.
   */
  private _getLoggerConfig(logging: BedrockAgentCoreAppConfig['logging']): boolean | FastifyLoggerOptions {
    if (!logging) {
      return true
    }
    if (logging.enabled === false) {
      return false
    }
    if (!logging.options) {
      return { level: 'info' }
    }
    return logging.options
  }
}

/**
 * Build a Fastify instance wired for AG-UI serving.
 *
 * Constructs an {@link AGUIApp}, registers the WebSocket plugin and routes, and
 * returns the ready Fastify instance — suitable for tests, `inject`, or mounting.
 *
 * @param handler - The AG-UI agent handler.
 * @param options - Optional ping/logging configuration.
 * @returns A promise resolving to the configured, ready Fastify instance.
 */
export async function buildAgUiApp(handler: AGUIHandler, options?: AGUIAppOptions): Promise<FastifyInstance> {
  const app = new AGUIApp({ handler, ...options })
  await app.register()
  return app.fastify
}

/**
 * Build an AG-UI app and start serving.
 *
 * @param handler - The AG-UI agent handler.
 * @param options - Optional ping/logging configuration plus `port`/`host`.
 */
export function serveAgUi(handler: AGUIHandler, options?: AGUIAppOptions & AGUIRunOptions): void {
  const { port, host, ...appOptions } = options ?? {}
  const app = new AGUIApp({ handler, ...appOptions })
  const runOptions: AGUIRunOptions = {}
  if (port !== undefined) {
    runOptions.port = port
  }
  if (host !== undefined) {
    runOptions.host = host
  }
  app.run(runOptions)
}
