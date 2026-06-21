/**
 * Shared request-context extraction for the AgentCore runtime transports.
 *
 * The standard HTTP/SSE/WebSocket server ({@link BedrockAgentCoreApp}), the
 * AG-UI app ({@link AGUIApp}), and the A2A server all build their per-request
 * {@link RequestContext} from the same set of AgentCore headers and W3C baggage.
 * This module is the single source of truth for that extraction so the
 * transports stay in parity (mirrors the Python SDK's shared
 * `_build_request_context`).
 *
 * Two entry points are provided:
 *
 * - {@link buildRequestContext} — for the Fastify transports (HTTP/SSE/WebSocket
 *   and AG-UI). Reads the request log off the {@link FastifyRequest} and supports
 *   the JSON-body `sessionId` fallback.
 * - {@link buildRequestContextFromHeaders} — for transports that only expose a
 *   plain headers object (e.g. the Express-based A2A server). Takes the headers
 *   and a logger directly.
 */

import { randomUUID } from 'crypto'
import type { FastifyBaseLogger, FastifyRequest } from 'fastify'
import type { RequestContext } from './types.js'
import { isForwardableHeader } from './headers.js'
import { parseBaggageHeader } from './baggage.js'
import {
  BAGGAGE_KEY_EXPERIMENT_ARN,
  BAGGAGE_KEY_EXPERIMENT_VARIANT,
  ensureBaggageProcessorRegistered,
} from './tracing.js'

/**
 * A plain incoming-headers map, matching the shape of both Fastify's
 * `request.headers` and Node's `IncomingHttpHeaders` (and therefore Express's
 * `req.headers`). Each value is a string, an array of strings, or `undefined`.
 */
export type IncomingHeaders = Record<string, string | string[] | undefined>

/**
 * Extract the AgentCore request context from a plain incoming-headers map.
 *
 * Reads the session id, request id, OAuth2 callback URL, and workload access
 * token from AgentCore headers; forwards every header that passes the runtime
 * header allowlist ({@link isForwardableHeader}); and parses the W3C `baggage`
 * header into routing-experiment fields. Re-checks span-processor registration
 * per request so a `TracerProvider` swap after construction is picked up (cheap;
 * early-returns when already registered). Mirrors the Python SDK's
 * `_build_request_context` / `BedrockCallContextBuilder`.
 *
 * Authorization is normalised to the canonical lowercase `authorization` key
 * regardless of wire casing (HTTP/2 always lowercases headers; HTTP/1.1 may
 * preserve mixed case), matching the Python SDK.
 *
 * This is the transport-agnostic core. Fastify transports should call
 * {@link buildRequestContext}, which additionally supplies the request log and a
 * JSON-body `sessionId` fallback.
 *
 * @param headers - The incoming request headers (any casing).
 * @param log - A logger to attach to the context (e.g. the Fastify request log,
 *   or a standalone logger for non-Fastify transports).
 * @param options - Optional extraction tweaks. `bodySessionId` supplies a
 *   session id parsed from a JSON request body, used as a fallback when the
 *   AgentCore session header is absent. `canonicalizeAuthorization`, when
 *   `true`, keys the forwarded `Authorization` header under the canonical
 *   lowercase `authorization` regardless of its wire casing (parity with the
 *   Python SDK's `BedrockCallContextBuilder`, used by the A2A transport); when
 *   `false` (the default, used by the Fastify transports for backwards
 *   compatibility) the original header casing is preserved.
 * @returns The populated {@link RequestContext} for this request.
 */
export function buildRequestContextFromHeaders(
  headers: IncomingHeaders,
  log: FastifyBaseLogger,
  options?: { bodySessionId?: string; canonicalizeAuthorization?: boolean }
): RequestContext {
  const bodySessionId = options?.bodySessionId
  const canonicalizeAuthorization = options?.canonicalizeAuthorization ?? false
  // Re-check span-processor registration per request to catch a TracerProvider
  // swap by a framework after construction. Cheap: early-returns when already
  // registered on the current provider (mirrors Python _build_request_context).
  ensureBaggageProcessorRegistered()

  /** First string value for a header (collapses arrays to their first entry). */
  // Normalise a possibly multi-valued header to a single string. Multi-value
  // headers are comma-joined (HTTP convention) — the same handling used for the
  // forwarded headers below, so both paths are consistent.
  const single = (name: string): string | undefined => {
    const value = headers[name]
    if (typeof value === 'string') {
      return value
    }
    if (Array.isArray(value)) {
      return value.join(', ')
    }
    return undefined
  }

  // Extract sessionId from AWS header or body. Optional: undefined when absent
  // (parity with the Python SDK, which uses an optional session id).
  const sessionId = single('x-amzn-bedrock-agentcore-runtime-session-id') || bodySessionId || undefined

  // Extract request ID or generate if missing.
  const requestId = single('x-amzn-bedrock-agentcore-runtime-request-id') || randomUUID()

  // Extract OAuth2 callback URL.
  const oauth2CallbackUrl = single('oauth2callbackurl')

  // Forward every header that passes the runtime header allowlist. Restricted
  // headers, x-amz-* signing headers, and x-amzn-* headers (other than the
  // custom-* prefix) are dropped. When canonicalizeAuthorization is set, the
  // Authorization header is normalised to the canonical lowercase key.
  const filteredHeaders: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    const stringValue = typeof value === 'string' ? value : Array.isArray(value) ? value.join(', ') : undefined

    if (stringValue && isForwardableHeader(key)) {
      const outKey = canonicalizeAuthorization && key.toLowerCase() === 'authorization' ? 'authorization' : key
      filteredHeaders[outKey] = stringValue
    }
  }

  // Extract workload token from header (if present).
  const workloadAccessToken = single('workloadaccesstoken')

  // Parse W3C baggage header into routing-experiment context fields. These are
  // the primary source read by BaggageSpanProcessor (registered above) to stamp
  // routing-experiment attributes on handler/agent/tool spans.
  const baggage = parseBaggageHeader(headers['baggage'])
  const routingExperimentArn = baggage.get(BAGGAGE_KEY_EXPERIMENT_ARN)
  const routingExperimentVariant = baggage.get(BAGGAGE_KEY_EXPERIMENT_VARIANT)

  return {
    sessionId,
    headers: filteredHeaders,
    workloadAccessToken,
    requestId,
    oauth2CallbackUrl,
    routingExperimentArn,
    routingExperimentVariant,
    log,
  }
}

/**
 * Extract the AgentCore request context from an incoming Fastify request.
 *
 * Thin wrapper over {@link buildRequestContextFromHeaders} that supplies the
 * Fastify request log and the JSON-body `sessionId` fallback. Used by the
 * HTTP/SSE/WebSocket server and the AG-UI app.
 *
 * Session id is read from the AgentCore header first, then from a `sessionId`
 * field on the parsed request body when present, then left `undefined` (parity
 * with the Python SDK, where the session id is optional). Transports that do not
 * parse a JSON body (WebSocket, AG-UI) simply have no body fallback.
 *
 * @param request - The Fastify request (HTTP or upgraded WebSocket request).
 * @returns The populated {@link RequestContext} for this request.
 */
export function buildRequestContext(request: FastifyRequest): RequestContext {
  const bodySessionId = (request.body as Record<string, unknown> | undefined)?.sessionId
  return buildRequestContextFromHeaders(request.headers, request.log, {
    ...(typeof bodySessionId === 'string' ? { bodySessionId } : {}),
  })
}
