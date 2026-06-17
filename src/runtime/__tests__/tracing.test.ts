import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node'
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base'
import type { ReadableSpan } from '@opentelemetry/sdk-trace-base'
import * as api from '@opentelemetry/api'
import { context as otelContext, propagation } from '@opentelemetry/api'
import type { FastifyBaseLogger } from 'fastify'
import { runWithContext } from '../context.js'
import type { RequestContext } from '../types.js'
import {
  BaggageSpanProcessor,
  ensureBaggageProcessorRegistered,
  BAGGAGE_KEY_EXPERIMENT_ARN,
  BAGGAGE_KEY_EXPERIMENT_VARIANT,
} from '../tracing.js'

// Minimal stub satisfying the FastifyBaseLogger shape for RequestContext fixtures.
const mockLog = {
  info: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  debug: vi.fn(),
  fatal: vi.fn(),
  trace: vi.fn(),
  child: vi.fn(),
} as unknown as FastifyBaseLogger

function makeContext(overrides: Partial<RequestContext> = {}): RequestContext {
  return {
    sessionId: 'test-session',
    headers: {},
    log: mockLog,
    ...overrides,
  }
}

function attrOf(span: ReadableSpan, key: string): unknown {
  return span.attributes[key]
}

/**
 * Build a fresh provider + in-memory exporter and install it as the global
 * tracer provider. Each test uses a brand-new provider instance, so
 * {@link ensureBaggageProcessorRegistered} sees a provider swap and re-registers
 * — keeping the module-level registration cache deterministic across tests.
 */
function installProvider(): { provider: NodeTracerProvider; exporter: InMemorySpanExporter } {
  const exporter = new InMemorySpanExporter()
  const provider = new NodeTracerProvider()
  provider.addSpanProcessor(new SimpleSpanProcessor(exporter))
  api.trace.setGlobalTracerProvider(provider)
  return { provider, exporter }
}

describe('tracing — BaggageSpanProcessor', () => {
  let exporter: InMemorySpanExporter
  let provider: NodeTracerProvider

  beforeEach(() => {
    ;({ provider, exporter } = installProvider())
    ensureBaggageProcessorRegistered()
  })

  afterEach(async () => {
    await provider.shutdown()
    api.trace.disable()
    exporter.reset()
  })

  it('stamps BOTH attributes from the active RequestContext', () => {
    const tracer = api.trace.getTracer('test')

    runWithContext(makeContext({ routingExperimentArn: 'arn:x', routingExperimentVariant: 'v1' }), () => {
      tracer.startSpan('handler-span').end()
    })

    const spans = exporter.getFinishedSpans()
    expect(spans).toHaveLength(1)
    expect(attrOf(spans[0]!, BAGGAGE_KEY_EXPERIMENT_ARN)).toBe('arn:x')
    expect(attrOf(spans[0]!, BAGGAGE_KEY_EXPERIMENT_VARIANT)).toBe('v1')
  })

  it('stamps NEITHER attribute when there is no routing context', () => {
    const tracer = api.trace.getTracer('test')

    runWithContext(makeContext(), () => {
      tracer.startSpan('handler-span').end()
    })

    const spans = exporter.getFinishedSpans()
    expect(spans).toHaveLength(1)
    expect(attrOf(spans[0]!, BAGGAGE_KEY_EXPERIMENT_ARN)).toBeUndefined()
    expect(attrOf(spans[0]!, BAGGAGE_KEY_EXPERIMENT_VARIANT)).toBeUndefined()
  })

  it('stamps only the arn attribute when only arn is present', () => {
    const tracer = api.trace.getTracer('test')

    runWithContext(makeContext({ routingExperimentArn: 'arn:only' }), () => {
      tracer.startSpan('handler-span').end()
    })

    const spans = exporter.getFinishedSpans()
    expect(spans).toHaveLength(1)
    expect(attrOf(spans[0]!, BAGGAGE_KEY_EXPERIMENT_ARN)).toBe('arn:only')
    expect(attrOf(spans[0]!, BAGGAGE_KEY_EXPERIMENT_VARIANT)).toBeUndefined()
  })

  it('falls back to OTel baggage in parentContext outside runWithContext', () => {
    const tracer = api.trace.getTracer('test')

    const baggage = propagation.createBaggage({
      [BAGGAGE_KEY_EXPERIMENT_ARN]: { value: 'arn:baggage' },
      [BAGGAGE_KEY_EXPERIMENT_VARIANT]: { value: 'variant-baggage' },
    })
    const ctxWithBaggage = propagation.setBaggage(otelContext.active(), baggage)

    // Started OUTSIDE runWithContext — only the parentContext baggage is available.
    tracer.startSpan('root-server-span', {}, ctxWithBaggage).end()

    const spans = exporter.getFinishedSpans()
    expect(spans).toHaveLength(1)
    expect(attrOf(spans[0]!, BAGGAGE_KEY_EXPERIMENT_ARN)).toBe('arn:baggage')
    expect(attrOf(spans[0]!, BAGGAGE_KEY_EXPERIMENT_VARIANT)).toBe('variant-baggage')
  })

  it('prefers RequestContext over parentContext baggage', () => {
    const tracer = api.trace.getTracer('test')

    const baggage = propagation.createBaggage({
      [BAGGAGE_KEY_EXPERIMENT_ARN]: { value: 'arn:baggage' },
    })
    const ctxWithBaggage = propagation.setBaggage(otelContext.active(), baggage)

    runWithContext(makeContext({ routingExperimentArn: 'arn:context' }), () => {
      tracer.startSpan('handler-span', {}, ctxWithBaggage).end()
    })

    const spans = exporter.getFinishedSpans()
    expect(spans).toHaveLength(1)
    expect(attrOf(spans[0]!, BAGGAGE_KEY_EXPERIMENT_ARN)).toBe('arn:context')
  })

  it('exposes no-op lifecycle methods that resolve', async () => {
    const processor = new BaggageSpanProcessor()
    // onEnd is a no-op; shutdown/forceFlush resolve (not booleans, unlike Python).
    expect(processor.onEnd({} as ReadableSpan)).toBeUndefined()
    await expect(processor.shutdown()).resolves.toBeUndefined()
    await expect(processor.forceFlush()).resolves.toBeUndefined()
  })
})

describe('tracing — ensureBaggageProcessorRegistered', () => {
  afterEach(() => {
    api.trace.disable()
  })

  it('is idempotent — calling repeatedly stamps the attribute exactly once', async () => {
    const { provider, exporter } = installProvider()

    ensureBaggageProcessorRegistered()
    ensureBaggageProcessorRegistered()
    ensureBaggageProcessorRegistered()

    const tracer = api.trace.getTracer('test')
    runWithContext(makeContext({ routingExperimentArn: 'arn:once' }), () => {
      tracer.startSpan('span').end()
    })

    const spans = exporter.getFinishedSpans()
    expect(spans).toHaveLength(1)
    // Single attribute value confirms the processor was added exactly once.
    expect(attrOf(spans[0]!, BAGGAGE_KEY_EXPERIMENT_ARN)).toBe('arn:once')

    await provider.shutdown()
  })

  it('re-registers after the global provider is swapped', async () => {
    const first = installProvider()
    ensureBaggageProcessorRegistered()

    // Swap the global provider for a fresh one. setGlobalTracerProvider is
    // one-shot, so disable() first to allow a genuine swap (as a framework
    // re-initialising telemetry would produce a new provider instance).
    api.trace.disable()
    const second = installProvider()
    ensureBaggageProcessorRegistered()

    const tracer = api.trace.getTracer('test')
    runWithContext(makeContext({ routingExperimentArn: 'arn:swapped' }), () => {
      tracer.startSpan('span').end()
    })

    // The new provider must have the processor registered (attribute stamped).
    const spans = second.exporter.getFinishedSpans()
    expect(spans).toHaveLength(1)
    expect(attrOf(spans[0]!, BAGGAGE_KEY_EXPERIMENT_ARN)).toBe('arn:swapped')

    await first.provider.shutdown()
    await second.provider.shutdown()
  })

  it('no-ops cleanly when no real provider supports addSpanProcessor', () => {
    // After disable(), getTracerProvider() returns a proxy whose delegate has no
    // addSpanProcessor — registration must not throw.
    api.trace.disable()
    expect(() => ensureBaggageProcessorRegistered()).not.toThrow()
  })
})
