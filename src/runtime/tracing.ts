/**
 * OpenTelemetry span processor for Bedrock AgentCore routing experiment attributes.
 *
 * Provides {@link BaggageSpanProcessor}, which stamps every span with the routing
 * experiment ARN and variant name extracted from the request's W3C baggage
 * header. Values are read from two sources in priority order:
 *
 * 1. The active {@link RequestContext} (via {@link getContext}) — set by
 *    `_extractContext` after the baggage header is parsed. Covers handler, agent,
 *    and tool spans created during handler execution.
 * 2. OTel baggage in the span's `parentContext` — covers the root server span
 *    created by ADOT auto-instrumentation *before* the request context is set
 *    (e.g. `POST /invocations`), where the propagator has already extracted the
 *    W3C baggage header into the OTel context.
 *
 * Auto-registration is handled by {@link ensureBaggageProcessorRegistered}, which
 * registers the processor on the ambient `TracerProvider` once per provider
 * instance and re-registers when the global provider is replaced.
 *
 * This module is the optional-dependency seam for OpenTelemetry: it never imports
 * `@opentelemetry/api` at the top level (only type-only imports, which are erased
 * at runtime), so it loads cleanly even when OTel is not installed. The SDK never
 * creates a `TracerProvider` or exporter — it only registers a processor on the
 * ambient provider that the ADOT auto-instrumentation sets up.
 *
 * @remarks This feature is in preview and may change in future releases.
 */

import { createRequire } from 'module'
import { getContext } from './context.js'

// Type-only imports — erased at runtime, so there is NO runtime dependency on
// the OpenTelemetry SDK or API from this module.
import type { Context } from '@opentelemetry/api'
import type { SpanProcessor, Span, ReadableSpan } from '@opentelemetry/sdk-trace-base'

/**
 * W3C baggage key carrying the routing experiment ARN. Single source of truth
 * for this key across the runtime.
 *
 * @remarks This feature is in preview and may change in future releases.
 */
export const BAGGAGE_KEY_EXPERIMENT_ARN = 'aws.agentcore.gateway.routing_experiment_arn'

/**
 * W3C baggage key carrying the routing experiment variant name. Single source of
 * truth for this key across the runtime.
 *
 * @remarks This feature is in preview and may change in future releases.
 */
export const BAGGAGE_KEY_EXPERIMENT_VARIANT = 'aws.agentcore.gateway.routing_experiment_variant_name'

const require = createRequire(import.meta.url)

/**
 * Minimal structural type for the parts of `@opentelemetry/api` this module uses.
 * Avoids a runtime dependency on the package while keeping the lazy loader typed.
 */
interface OtelApi {
  trace: {
    getTracerProvider(): unknown
  }
  propagation: {
    getBaggage(context: Context): { getEntry(key: string): { value: string } | undefined } | undefined
  }
}

/**
 * Cached `@opentelemetry/api` module. `undefined` = not yet attempted,
 * `null` = attempted and absent (do not retry).
 */
let _otelApi: OtelApi | null | undefined

/**
 * The `TracerProvider` (or its resolved delegate) the processor was last
 * registered on. Tracked so a provider swap triggers re-registration and so
 * repeat calls are idempotent.
 */
let _registeredOn: unknown

/**
 * Lazily and synchronously load `@opentelemetry/api`, caching the result.
 *
 * Mirrors the Python SDK's `try/except ImportError` seam: when
 * `@opentelemetry/api` is not installed, this returns `undefined` and the whole
 * module no-ops. `@opentelemetry/api` ships CommonJS, so it can be required
 * synchronously.
 *
 * @returns The OpenTelemetry API module, or `undefined` when it is not installed.
 */
export function getOtelApi(): OtelApi | undefined {
  if (_otelApi === undefined) {
    try {
      _otelApi = require('@opentelemetry/api') as OtelApi
    } catch {
      // @opentelemetry/api not installed — everything downstream no-ops.
      _otelApi = null
    }
  }
  return _otelApi ?? undefined
}

/**
 * SpanProcessor that stamps every span with routing experiment attributes.
 *
 * Reads the routing experiment ARN and variant from the active
 * {@link RequestContext} on `onStart`, so each concurrent request gets its own
 * values with no cross-talk. Falls back to OTel baggage in the span's
 * `parentContext` for spans started before the request context is set.
 *
 * Span attributes set (when the corresponding value is present):
 * - `aws.agentcore.gateway.routing_experiment_arn`
 * - `aws.agentcore.gateway.routing_experiment_variant_name`
 *
 * Only these two routing-experiment string attributes are ever read or set;
 * nothing derived from the request or response payload is touched (no
 * user-content rule).
 *
 * @remarks This feature is in preview and may change in future releases.
 */
export class BaggageSpanProcessor implements SpanProcessor {
  /**
   * Set routing experiment attributes on every new span.
   *
   * Primary source: the active {@link RequestContext} — covers all spans created
   * after request parsing (handler spans, agent spans, tool spans, etc.).
   *
   * Fallback: OTel baggage in `parentContext` — covers spans created by ADOT
   * auto-instrumentation before the request context is set (e.g. the
   * `POST /invocations` root server span), where the propagator has already
   * extracted the W3C baggage header into the context.
   *
   * @param span - The span being started.
   * @param parentContext - The parent OTel context for the span.
   */
  onStart(span: Span, parentContext: Context): void {
    const context = getContext()
    let arn = context?.routingExperimentArn
    let variant = context?.routingExperimentVariant

    if ((arn === undefined || variant === undefined) && parentContext !== undefined) {
      const baggage = getOtelApi()?.propagation.getBaggage(parentContext)
      if (baggage !== undefined) {
        if (arn === undefined) {
          arn = baggage.getEntry(BAGGAGE_KEY_EXPERIMENT_ARN)?.value
        }
        if (variant === undefined) {
          variant = baggage.getEntry(BAGGAGE_KEY_EXPERIMENT_VARIANT)?.value
        }
      }
    }

    if (arn !== undefined) {
      span.setAttribute(BAGGAGE_KEY_EXPERIMENT_ARN, arn)
    }
    if (variant !== undefined) {
      span.setAttribute(BAGGAGE_KEY_EXPERIMENT_VARIANT, variant)
    }
  }

  /**
   * No-op.
   *
   * @param _span - The span that ended (unused).
   */
  onEnd(_span: ReadableSpan): void {
    // Intentionally empty.
  }

  /**
   * No-op.
   *
   * @returns A resolved promise.
   */
  shutdown(): Promise<void> {
    return Promise.resolve()
  }

  /**
   * No-op.
   *
   * @returns A resolved promise.
   */
  forceFlush(): Promise<void> {
    return Promise.resolve()
  }
}

/**
 * Structural shape of a `TracerProvider` that supports adding span processors and
 * resolving a proxied delegate. All members are optional and guarded with
 * `typeof` checks before use.
 */
interface ProviderShape {
  getDelegate?(): unknown
  addSpanProcessor?(processor: SpanProcessor): void
}

/**
 * Register {@link BaggageSpanProcessor} on the ambient `TracerProvider` if needed.
 *
 * No-ops when `@opentelemetry/api` is not installed. Resolves a `ProxyTracerProvider`
 * to its real delegate, then registers once per delegate instance — so a provider
 * swap (e.g. a framework calling `setGlobalTracerProvider` at startup) is detected
 * and triggers re-registration. Guards every step with `typeof` checks so it no-ops
 * cleanly against Noop providers, a proxy without a delegate, and SDK 2.x providers
 * that lack `addSpanProcessor`.
 *
 * Node is single-threaded for this synchronous path, so no locking is needed. Any
 * unexpected error is swallowed (defensive — observability must never break the app).
 *
 * @remarks This feature is in preview and may change in future releases.
 */
export function ensureBaggageProcessorRegistered(): void {
  try {
    const api = getOtelApi()
    if (api === undefined) {
      return
    }

    let provider = api.trace.getTracerProvider() as ProviderShape
    if (typeof provider.getDelegate === 'function') {
      provider = provider.getDelegate() as ProviderShape
    }

    if (provider === _registeredOn) {
      return
    }
    if (typeof provider.addSpanProcessor !== 'function') {
      // Noop/Proxy-without-delegate or SDK 2.x — nothing to register on.
      return
    }

    provider.addSpanProcessor(new BaggageSpanProcessor())
    _registeredOn = provider
  } catch {
    // Defensive: never let observability registration break the app.
  }
}
