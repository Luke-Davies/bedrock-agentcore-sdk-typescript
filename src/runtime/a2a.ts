/**
 * A2A (Agent2Agent) protocol serving for the Bedrock AgentCore runtime.
 *
 * Provides Bedrock-specific glue around the official `@a2a-js/sdk` server: it
 * builds an Express app that serves any `@a2a-js/sdk` `AgentExecutor` over the
 * A2A JSON-RPC transport, injects the AgentCore per-request context (session id,
 * forwardable headers, OAuth2/workload-token, routing-experiment baggage) via an
 * Express middleware, and adds a Bedrock-style `GET /ping` health check.
 *
 * This is a net-new serving primitive that lives alongside
 * {@link BedrockAgentCoreApp} and {@link AGUIApp}. It is intentionally a separate
 * entry point: it is NOT re-exported from `runtime/index.ts`, so the base runtime
 * never loads `@a2a-js/sdk` or `express`. Import it via the
 * `bedrock-agentcore/runtime/a2a` subpath.
 *
 * `@a2a-js/sdk` and `express` are optional peer dependencies. They are loaded
 * lazily (see {@link loadA2A}); if absent, an actionable error explains how to
 * install them. Mirrors the Python SDK's `bedrock_agentcore.runtime.a2a`.
 *
 * The framework-agnostic contract matches the Python SDK: this works with ANY
 * `@a2a-js/sdk` `AgentExecutor`. The SDK does not ship a framework adapter (e.g.
 * for LangGraph) — wrap your agent in an `AgentExecutor` yourself.
 *
 * @packageDocumentation
 */

import { createRequire } from 'module'
import type { Express, Request, RequestHandler, Response, NextFunction } from 'express'
import type { FastifyBaseLogger } from 'fastify'
import type { AgentCard } from '@a2a-js/sdk'
import type { AgentExecutor, TaskStore, A2ARequestHandler } from '@a2a-js/sdk/server'
import type { Server } from 'http'
import { validateRegion } from '../_utils/endpoints.js'
import { runWithContext } from './context.js'
import { buildRequestContextFromHeaders, type IncomingHeaders } from './request-context.js'
import { ensureBaggageProcessorRegistered } from './tracing.js'
import type { HealthStatus, HealthCheckResponse } from './types.js'
import { isRunningInContainer } from '../identity/local-dev.js'

const require = createRequire(import.meta.url)

/**
 * Environment variable carrying the public runtime invocation URL.
 *
 * When set, the agent card's `url` field is populated from it (parity with the
 * Python SDK's `AGENTCORE_RUNTIME_URL` env var).
 */
const AGENTCORE_RUNTIME_URL_ENV = 'AGENTCORE_RUNTIME_URL'

/** Default agent-card URL used when {@link AGENTCORE_RUNTIME_URL_ENV} is unset. */
const DEFAULT_RUNTIME_URL = 'http://localhost:9000/'

/**
 * The slice of `@a2a-js/sdk/server`, `@a2a-js/sdk/server/express`, and `express`
 * this module uses at runtime. Typed structurally so the lazy loader stays typed
 * without a runtime import.
 */
interface A2AModules {
  /** `@a2a-js/sdk/server`'s default JSON-RPC request handler constructor. */
  DefaultRequestHandler: new (
    agentCard: AgentCard,
    taskStore: TaskStore,
    agentExecutor: AgentExecutor
  ) => A2ARequestHandler
  /** `@a2a-js/sdk/server`'s in-memory task store constructor. */
  InMemoryTaskStore: new () => TaskStore
  /** `@a2a-js/sdk/server/express`'s JSON-RPC Express middleware factory. */
  jsonRpcHandler: (options: {
    requestHandler: A2ARequestHandler
    userBuilder: () => Promise<unknown>
  }) => RequestHandler
  /** `@a2a-js/sdk/server/express`'s agent-card Express middleware factory. */
  agentCardHandler: (options: { agentCardProvider: { getAgentCard(): Promise<AgentCard> } }) => RequestHandler
  /** `@a2a-js/sdk/server/express`'s no-authentication `UserBuilder`. */
  noAuthentication: () => Promise<unknown>
  /** `express`'s app factory. */
  express: () => Express
}

/** Cached resolution of the optional A2A + Express modules. */
let _a2aModules: A2AModules | undefined

/**
 * Lazily resolve `@a2a-js/sdk` + `express`, throwing an actionable error when
 * they are not installed.
 *
 * Mirrors the Python SDK's `_check_a2a_sdk`: the A2A packages are optional peers,
 * so this is the seam that turns a missing dependency into a clear install
 * instruction instead of an opaque module-resolution failure.
 *
 * @returns The runtime members of `@a2a-js/sdk` and `express`.
 * @throws Error if `@a2a-js/sdk` or `express` cannot be loaded.
 */
export function loadA2A(): A2AModules {
  if (_a2aModules !== undefined) {
    return _a2aModules
  }
  let server: {
    DefaultRequestHandler: A2AModules['DefaultRequestHandler']
    InMemoryTaskStore: A2AModules['InMemoryTaskStore']
  }
  let serverExpress: {
    jsonRpcHandler: A2AModules['jsonRpcHandler']
    agentCardHandler: A2AModules['agentCardHandler']
    UserBuilder: { noAuthentication: A2AModules['noAuthentication'] }
  }
  let expressModule: { default: A2AModules['express'] } | A2AModules['express']
  try {
    server = require('@a2a-js/sdk/server')
    serverExpress = require('@a2a-js/sdk/server/express')
    expressModule = require('express')
  } catch {
    throw new Error(
      'A2A protocol support requires the @a2a-js/sdk and express packages. ' +
        'Install them with: npm install @a2a-js/sdk express'
    )
  }
  // express is published as CommonJS; interop may surface it under `.default`.
  const express =
    typeof expressModule === 'function' ? expressModule : (expressModule as { default: A2AModules['express'] }).default

  _a2aModules = {
    DefaultRequestHandler: server.DefaultRequestHandler,
    InMemoryTaskStore: server.InMemoryTaskStore,
    jsonRpcHandler: serverExpress.jsonRpcHandler,
    agentCardHandler: serverExpress.agentCardHandler,
    noAuthentication: serverExpress.UserBuilder.noAuthentication,
    express,
  }
  return _a2aModules
}

/**
 * Build the Bedrock AgentCore runtime invocation URL from an agent runtime ARN.
 *
 * Parity with the Python SDK's `build_runtime_url`: the region is taken from the
 * `region` argument when provided, otherwise extracted from the ARN's region
 * field (segment index 3). The region is validated (guarding against SSRF via a
 * crafted region), and the ARN is URL-encoded into the path.
 *
 * @param agentArn - The agent runtime ARN, e.g.
 *   `arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/my-agent-abc123`.
 * @param region - AWS region override. When omitted, extracted from the ARN.
 * @returns The full invocation URL with the ARN properly URL-encoded.
 * @throws Error if the region cannot be extracted from the ARN.
 * @throws {@link InvalidRegionError} if the resolved region is malformed.
 *
 * @example
 * ```typescript
 * buildRuntimeUrl('arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/my-agent-abc')
 * // 'https://bedrock-agentcore.us-east-1.amazonaws.com/runtimes/arn%3Aaws%3A.../invocations'
 * ```
 */
export function buildRuntimeUrl(agentArn: string, region?: string): string {
  let resolvedRegion = region
  if (resolvedRegion === undefined) {
    // ARN format: arn:aws:bedrock-agentcore:<region>:<account>:runtime/<id>
    const parts = agentArn.split(':')
    if (parts.length >= 4 && parts[3]) {
      resolvedRegion = parts[3]
    } else {
      throw new Error(`Cannot extract region from ARN: ${agentArn}`)
    }
  }

  validateRegion(resolvedRegion)
  const encodedArn = encodeURIComponent(agentArn)
  return `https://bedrock-agentcore.${resolvedRegion}.amazonaws.com/runtimes/${encodedArn}/invocations`
}

/**
 * Build an {@link AgentCard} by introspecting an `AgentExecutor`.
 *
 * Best-effort: reads `name`/`description` from `executor.agent` when present,
 * falling back to generic defaults (`'agent'` / `'A Bedrock AgentCore agent'`).
 * Mirrors the Python SDK's `_build_agent_card`: streaming capability, a single
 * `'main'` skill, version `'0.1.0'`, and `['text']` input/output modes.
 *
 * @param executor - The `AgentExecutor` to introspect.
 * @param url - The agent's public invocation URL.
 * @returns The constructed agent card.
 */
export function buildAgentCard(executor: AgentExecutor, url: string): AgentCard {
  let name = 'agent'
  let description = 'A Bedrock AgentCore agent'

  const agent = (executor as { agent?: { name?: unknown; description?: unknown } }).agent
  if (agent !== undefined && agent !== null) {
    if (typeof agent.name === 'string' && agent.name) {
      name = agent.name
    }
    if (typeof agent.description === 'string' && agent.description) {
      description = agent.description
    }
  }

  return {
    name,
    description,
    url,
    version: '0.1.0',
    // The A2A protocol version this card targets. The TS AgentCard type requires
    // it (the Python a2a-sdk supplies a default); pin to the 0.3.x line.
    protocolVersion: '0.3.0',
    capabilities: { streaming: true },
    skills: [{ id: 'main', name, description, tags: ['main'] }],
    defaultInputModes: ['text'],
    defaultOutputModes: ['text'],
  }
}

/**
 * A minimal {@link FastifyBaseLogger}-compatible logger backed by `console`.
 *
 * The A2A transport is Express-based and has no Fastify request log, but
 * {@link RequestContext} (shared across all transports) types its `log` field as
 * `FastifyBaseLogger`. This shim satisfies that contract without changing the
 * `RequestContext` type. The Bedrock context middleware honours user-content
 * rules by never logging request/response payloads through it.
 */
const a2aLogger: FastifyBaseLogger = ((): FastifyBaseLogger => {
  const noop = (): void => {}
  // Pino's LogFn is variadic; console methods are compatible enough for a shim.
  const logger = {
    level: 'info',
    fatal: console.error.bind(console),
    error: console.error.bind(console),
    warn: console.warn.bind(console),
    info: console.info.bind(console),
    debug: noop,
    trace: noop,
    silent: noop,
    child(): FastifyBaseLogger {
      return logger
    },
  }
  return logger as unknown as FastifyBaseLogger
})()

/**
 * Extract the AgentCore request context from an Express request's headers.
 *
 * @param req - The Express request.
 * @returns The populated {@link RequestContext}.
 */
function buildExpressRequestContext(req: Request): ReturnType<typeof buildRequestContextFromHeaders> {
  // `canonicalizeAuthorization` forwards the Authorization header under the
  // lowercase `authorization` key (Node/Express convention). The Python SDK's
  // BedrockCallContextBuilder uses the capital-A `Authorization` key; the value
  // is forwarded identically — only the key casing differs.
  return buildRequestContextFromHeaders(req.headers as IncomingHeaders, a2aLogger, {
    canonicalizeAuthorization: true,
  })
}

/**
 * Create the Bedrock context Express middleware.
 *
 * This is the TypeScript equivalent of the Python SDK's
 * `BedrockCallContextBuilder`: it extracts the AgentCore runtime headers
 * (session/request id, OAuth2 callback URL, workload access token, forwardable
 * headers with the Authorization header normalised to the lowercase
 * `authorization` key, and routing-experiment baggage)
 * into a {@link RequestContext}, then runs the rest of the request inside
 * {@link runWithContext} so the executor — and any identity/tools it calls —
 * observe it via `getContext()`.
 *
 * `@a2a-js/sdk`'s own context hook is a narrow `UserBuilder` (`req -> User`), not
 * Python's full `CallContextBuilder`, so the Bedrock context is injected here, as
 * an Express middleware mounted ahead of the A2A routes, instead.
 *
 * The baggage span processor is (re-)registered per request so a `TracerProvider`
 * swap after construction is picked up (parity with `BedrockCallContextBuilder`).
 *
 * @returns The Express middleware.
 */
export function bedrockContextMiddleware(): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    // Parity with BedrockCallContextBuilder: ensure the processor is registered
    // (buildExpressRequestContext also re-checks, but mirror the Python flow).
    ensureBaggageProcessorRegistered()
    const context = buildExpressRequestContext(req)
    runWithContext(context, () => next())
  }
}

/**
 * Options for {@link buildA2AApp} and {@link serveA2A}.
 */
export interface A2AAppOptions {
  /**
   * Optional {@link AgentCard} describing the agent. When omitted, one is built
   * by introspecting the executor via {@link buildAgentCard}. When provided and
   * {@link AGENTCORE_RUNTIME_URL_ENV} is set, its `url` is overridden with the
   * env value (parity with the Python SDK).
   */
  agentCard?: AgentCard
  /** Optional `TaskStore`; defaults to an `InMemoryTaskStore`. */
  taskStore?: TaskStore
  /**
   * Optional health-status handler for `GET /ping`. May be sync or async; when
   * omitted (or when it throws) the endpoint reports `Healthy`.
   */
  pingHandler?: () => HealthStatus | Promise<HealthStatus>
  /**
   * AWS region. Currently unused for serving (the agent-card URL comes from the
   * environment), accepted for parity with the Python SDK and forward
   * compatibility.
   */
  region?: string
}

/**
 * Options accepted by {@link serveA2A}.
 */
export interface A2AServeOptions extends A2AAppOptions {
  /** Port to listen on (default 9000). */
  port?: number
  /**
   * Host to bind to. Auto-detected when omitted: `0.0.0.0` inside a container
   * (so the port is reachable), otherwise `127.0.0.1`. Parity with the Python
   * SDK's `serve_a2a`.
   */
  host?: string
}

/**
 * Build an Express app wired for A2A protocol serving with Bedrock extras.
 *
 * Resolves the agent-card URL from {@link AGENTCORE_RUNTIME_URL_ENV} (defaulting
 * to `http://localhost:9000/`), builds or adopts the agent card, creates a
 * `DefaultRequestHandler` over the executor and task store, mounts the Bedrock
 * context middleware ahead of the A2A routes (JSON-RPC at `POST /` and the agent
 * card at `GET /.well-known/agent-card.json`), and adds a Bedrock-style
 * `GET /ping` health check.
 *
 * Uses the non-deprecated `jsonRpcHandler` / `agentCardHandler` middlewares
 * rather than the deprecated `A2AExpressApp`.
 *
 * @param executor - An `@a2a-js/sdk` `AgentExecutor` implementing the agent.
 * @param options - Optional agent card, task store, ping handler, and region.
 * @returns The configured Express app (call `app.listen(...)` to serve, or pass
 *   to a test client such as supertest).
 * @throws Error if `@a2a-js/sdk` or `express` are not installed.
 */
export function buildA2AApp(executor: AgentExecutor, options: A2AAppOptions = {}): Express {
  const { DefaultRequestHandler, InMemoryTaskStore, jsonRpcHandler, agentCardHandler, noAuthentication, express } =
    loadA2A()

  // Register the BaggageSpanProcessor on the ambient OpenTelemetry
  // TracerProvider so routing-experiment attributes are stamped on spans.
  // No-ops when @opentelemetry/api is not installed.
  ensureBaggageProcessorRegistered()

  const runtimeUrl = process.env[AGENTCORE_RUNTIME_URL_ENV] ?? DEFAULT_RUNTIME_URL

  let agentCard: AgentCard
  if (options.agentCard !== undefined) {
    agentCard = options.agentCard
    // Override the URL only when the env var is explicitly set (parity: a
    // provided card otherwise keeps its own url).
    if (process.env[AGENTCORE_RUNTIME_URL_ENV]) {
      agentCard = { ...agentCard, url: runtimeUrl }
    }
  } else {
    agentCard = buildAgentCard(executor, runtimeUrl)
  }

  const taskStore = options.taskStore ?? new InMemoryTaskStore()
  const requestHandler = new DefaultRequestHandler(agentCard, taskStore, executor)

  const app = express()

  // Inject the Bedrock context for every request before any A2A route runs.
  app.use(bedrockContextMiddleware())

  // Bedrock-style health check (parity with BedrockAgentCoreApp / AGUIApp).
  let lastStatusUpdateTime = Date.now()
  app.get('/ping', (_req: Request, res: Response): void => {
    void (async (): Promise<void> => {
      let status: HealthStatus = 'Healthy'
      try {
        if (options.pingHandler !== undefined) {
          status = await options.pingHandler()
        }
      } catch {
        // Custom ping handler failed — fall back to Healthy.
        status = 'Healthy'
      }
      lastStatusUpdateTime = Date.now()
      const body: HealthCheckResponse = {
        status,
        time_of_last_update: Math.floor(lastStatusUpdateTime / 1000),
      }
      res.json(body)
    })()
  })

  // Agent card at the well-known path, then the JSON-RPC handler at the root.
  // Order matters: the agent-card path is more specific, so mount it first.
  app.use('/.well-known/agent-card.json', agentCardHandler({ agentCardProvider: requestHandler }))
  app.use(jsonRpcHandler({ requestHandler, userBuilder: noAuthentication }))

  return app
}

/**
 * Build an A2A app and start serving.
 *
 * Parity with the Python SDK's `serve_a2a`: builds the app with
 * {@link buildA2AApp}, then listens on `port` (default 9000) and `host`
 * (auto-detected when omitted: `0.0.0.0` inside a container, else `127.0.0.1`).
 *
 * @param executor - An `@a2a-js/sdk` `AgentExecutor` implementing the agent.
 * @param options - Optional `port`/`host` plus the {@link A2AAppOptions}.
 * @returns The HTTP `Server` returned by `app.listen`.
 */
export function serveA2A(executor: AgentExecutor, options: A2AServeOptions = {}): Server {
  const { port, host, ...appOptions } = options
  const app = buildA2AApp(executor, appOptions)
  const resolvedPort = port ?? 9000
  const resolvedHost = host ?? (isRunningInContainer() ? '0.0.0.0' : '127.0.0.1')
  return app.listen(resolvedPort, resolvedHost, () => {
    a2aLogger.info(`A2A server listening on ${resolvedHost}:${resolvedPort}`)
  })
}
