/**
 * Shared request-context extraction for the AgentCore runtime transports.
 *
 * Both {@link BedrockAgentCoreApp} (the standard HTTP/SSE/WebSocket server) and
 * the AG-UI app ({@link AGUIApp}) build their per-request {@link RequestContext}
 * from the same set of AgentCore headers and W3C baggage. This module is the
 * single source of truth for that extraction so the two transports stay in
 * parity (mirrors the Python SDK's shared `_build_request_context`).
 */

import { randomUUID } from 'crypto'
import type { FastifyRequest } from 'fastify'
import type { RequestContext } from './types.js'
import { isForwardableHeader } from './headers.js'
import { parseBaggageHeader } from './baggage.js'
import {
  BAGGAGE_KEY_EXPERIMENT_ARN,
  BAGGAGE_KEY_EXPERIMENT_VARIANT,
  ensureBaggageProcessorRegistered,
} from './tracing.js'

/**
 * Extract the AgentCore request context from an incoming Fastify request.
 *
 * Reads the session id, request id, OAuth2 callback URL, and workload access
 * token from AgentCore headers; forwards every header that passes the runtime
 * header allowlist ({@link isForwardableHeader}); and parses the W3C `baggage`
 * header into routing-experiment fields. Re-checks span-processor registration
 * per request so a `TracerProvider` swap after construction is picked up (cheap;
 * early-returns when already registered). Mirrors the Python SDK's
 * `_build_request_context`.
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
  // Re-check span-processor registration per request to catch a TracerProvider
  // swap by a framework after construction. Cheap: early-returns when already
  // registered on the current provider (mirrors Python _build_request_context).
  ensureBaggageProcessorRegistered()

  // Extract sessionId from AWS header or body. Optional: undefined when absent
  // (parity with the Python SDK, which uses an optional session id).
  const sessionId =
    (request.headers['x-amzn-bedrock-agentcore-runtime-session-id'] as string | undefined) ||
    ((request.body as Record<string, unknown> | undefined)?.sessionId as string | undefined) ||
    undefined

  // Extract request ID or generate if missing
  const requestId = (request.headers['x-amzn-bedrock-agentcore-runtime-request-id'] as string) || randomUUID()

  // Extract OAuth2 callback URL
  const oauth2CallbackUrl = request.headers['oauth2callbackurl'] as string | undefined

  // Forward every header that passes the runtime header allowlist. Restricted
  // headers, x-amz-* signing headers, and x-amzn-* headers (other than the
  // custom-* prefix) are dropped. Authorization passes the allowlist.
  const filteredHeaders: Record<string, string> = {}
  for (const [key, value] of Object.entries(request.headers)) {
    const stringValue = typeof value === 'string' ? value : Array.isArray(value) ? value.join(', ') : undefined

    if (stringValue && isForwardableHeader(key)) {
      filteredHeaders[key] = stringValue
    }
  }

  // Extract workload token from header (if present)
  const workloadAccessToken = request.headers['workloadaccesstoken'] as string | undefined

  // Parse W3C baggage header into routing-experiment context fields. These are
  // the primary source read by BaggageSpanProcessor (registered above) to stamp
  // routing-experiment attributes on handler/agent/tool spans.
  const baggage = parseBaggageHeader(request.headers['baggage'])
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
    log: request.log,
  }
}
