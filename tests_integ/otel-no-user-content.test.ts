/**
 * Integration test: Assert user content (prompt, agent response) is NOT present in OTEL spans.
 *
 * COE Finding: User prompts and agent responses must never leak into exported
 * OTEL span attributes, events, or resource attributes.
 *
 * NOTE: The SDK now registers a BaggageSpanProcessor on the ambient
 * TracerProvider (it never owns the provider/exporter). That processor stamps
 * ONLY the two routing-experiment string attributes from the request baggage; it
 * must never copy any request/response payload onto a span. These tests assert
 * the processor is active (routing-experiment attributes are stamped on spans
 * created under the request context) while STILL asserting no user content leaks.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import request from 'supertest'
import WebSocket from 'ws'
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node'
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base'
import * as api from '@opentelemetry/api'
import { BedrockAgentCoreApp } from '../src/runtime/app.js'
import { runWithContext } from '../src/runtime/context.js'
import {
  ensureBaggageProcessorRegistered,
  BAGGAGE_KEY_EXPERIMENT_ARN,
  BAGGAGE_KEY_EXPERIMENT_VARIANT,
} from '../src/runtime/tracing.js'
import type { InvocationHandler, RequestContext } from '../src/runtime/types.js'

const SENTINEL_PROMPT = 'SENSITIVE_USER_PROMPT_a1b2c3d4e5'
const SENTINEL_RESPONSE = 'SENSITIVE_AGENT_RESPONSE_f6g7h8i9j0'
const EXPERIMENT_ARN = 'arn:aws:bedrock-agentcore:us-east-1:123456789012:gateway/g-routing-exp'
const EXPERIMENT_VARIANT = 'variant-b'

function assertNoSentinelInSpans(spans: ReadonlyArray<any>, sentinels: string[]): void {
  for (const span of spans) {
    for (const sentinel of sentinels) {
      expect(span.name).not.toContain(sentinel)

      for (const [key, value] of Object.entries(span.attributes || {})) {
        const serialized = typeof value === 'string' ? value : JSON.stringify(value)
        expect(key).not.toContain(sentinel)
        expect(serialized).not.toContain(sentinel)
      }

      for (const event of span.events || []) {
        expect((event as any).name).not.toContain(sentinel)
        for (const [key, value] of Object.entries((event as any).attributes || {})) {
          const serialized = typeof value === 'string' ? value : JSON.stringify(value)
          expect(key).not.toContain(sentinel)
          expect(serialized).not.toContain(sentinel)
        }
      }

      const resource = span.resource?.attributes || {}
      for (const [key, value] of Object.entries(resource)) {
        const serialized = typeof value === 'string' ? value : JSON.stringify(value)
        expect(key).not.toContain(sentinel)
        expect(serialized).not.toContain(sentinel)
      }
    }
  }
}

describe('OTEL spans must not contain user content', () => {
  let exporter: InMemorySpanExporter
  let provider: NodeTracerProvider

  beforeEach(() => {
    exporter = new InMemorySpanExporter()
    provider = new NodeTracerProvider()
    provider.addSpanProcessor(new SimpleSpanProcessor(exporter))
    api.trace.setGlobalTracerProvider(provider)
  })

  afterEach(async () => {
    await provider.shutdown()
    api.trace.disable()
    exporter.reset()
  })

  describe('sync invocation', () => {
    let app: BedrockAgentCoreApp
    let fastify: any

    beforeEach(async () => {
      const handler: InvocationHandler = async (req, _context) => {
        // Emit a (content-free) span so the no-leak assertion runs over real spans,
        // simulating what ADOT auto-instrumentation produces in the managed runtime.
        api.trace.getTracer('integ-test').startSpan('agent-span').end()
        return { response: SENTINEL_RESPONSE, echo: (req as any).prompt }
      }

      app = new BedrockAgentCoreApp({ invocationHandler: { process: handler } })
      fastify = (app as any)._app
      await (app as any)._registerPlugins()
      ;(app as any)._setupRoutes()
      await fastify.ready()
    })

    afterEach(async () => {
      await fastify.close()
    })

    it('does not leak user content into spans', async () => {
      await request(fastify.server)
        .post('/invocations')
        .set('x-amzn-bedrock-agentcore-runtime-session-id', 'test-session')
        .send({ prompt: SENTINEL_PROMPT })
        .expect(200)

      await provider.forceFlush()
      const spans = exporter.getFinishedSpans()
      expect(spans.length).toBeGreaterThan(0)
      assertNoSentinelInSpans(spans, [SENTINEL_PROMPT, SENTINEL_RESPONSE])
    })
  })

  describe('streaming invocation', () => {
    let app: BedrockAgentCoreApp
    let fastify: any

    beforeEach(async () => {
      const handler: InvocationHandler = async function* (req, _context) {
        api.trace.getTracer('integ-test').startSpan('agent-span').end()
        yield { data: `chunk: ${SENTINEL_RESPONSE}` }
        yield { data: `echo: ${(req as any).prompt}` }
      }

      app = new BedrockAgentCoreApp({ invocationHandler: { process: handler } })
      fastify = (app as any)._app
      await (app as any)._registerPlugins()
      ;(app as any)._setupRoutes()
      await fastify.ready()
    })

    afterEach(async () => {
      await fastify.close()
    })

    it('does not leak user content into spans', async () => {
      await request(fastify.server)
        .post('/invocations')
        .set('x-amzn-bedrock-agentcore-runtime-session-id', 'test-session')
        .set('accept', 'text/event-stream')
        .send({ prompt: SENTINEL_PROMPT })
        .expect(200)

      await provider.forceFlush()
      const spans = exporter.getFinishedSpans()
      expect(spans.length).toBeGreaterThan(0)
      assertNoSentinelInSpans(spans, [SENTINEL_PROMPT, SENTINEL_RESPONSE])
    })
  })

  describe('websocket invocation', () => {
    let app: BedrockAgentCoreApp
    let fastify: any

    beforeEach(async () => {
      const handler: InvocationHandler = async (req, _context) => {
        return { response: SENTINEL_RESPONSE, echo: (req as any).prompt }
      }

      app = new BedrockAgentCoreApp({
        invocationHandler: { process: handler },
        websocketHandler: async (connection: any, _context) => {
          api.trace.getTracer('integ-test').startSpan('agent-span').end()
          connection.send(JSON.stringify({ type: 'connected' }))
          connection.on('message', (data: Buffer) => {
            const parsed = JSON.parse(data.toString())
            connection.send(JSON.stringify({ response: SENTINEL_RESPONSE, echo: parsed.prompt }))
          })
        },
      })
      fastify = (app as any)._app
      await (app as any)._registerPlugins()
      ;(app as any)._setupRoutes()
      await fastify.listen({ port: 0, host: '127.0.0.1' })
    })

    afterEach(async () => {
      await fastify.close()
    })

    it('does not leak user content into spans', async () => {
      const port = fastify.server.address().port

      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
          headers: { 'x-amzn-bedrock-agentcore-runtime-session-id': 'test-session' },
        })

        ws.on('open', () => {
          ws.send(JSON.stringify({ prompt: SENTINEL_PROMPT }))
        })

        let messageCount = 0
        ws.on('message', () => {
          messageCount++
          if (messageCount >= 2) {
            ws.close()
          }
        })

        ws.on('close', () => resolve())
        ws.on('error', reject)
      })

      await provider.forceFlush()
      const spans = exporter.getFinishedSpans()
      expect(spans.length).toBeGreaterThan(0)
      assertNoSentinelInSpans(spans, [SENTINEL_PROMPT, SENTINEL_RESPONSE])
    })
  })

  describe('baggage span processor is active without leaking user content', () => {
    let app: BedrockAgentCoreApp
    let fastify: any

    beforeEach(async () => {
      const handler: InvocationHandler = async (req, _context) => {
        return { response: SENTINEL_RESPONSE, echo: (req as any).prompt }
      }

      app = new BedrockAgentCoreApp({ invocationHandler: { process: handler } })
      fastify = (app as any)._app
      await (app as any)._registerPlugins()
      ;(app as any)._setupRoutes()
      await fastify.ready()
    })

    afterEach(async () => {
      await fastify.close()
    })

    it('stamps routing-experiment attributes from the request context, not the payload', async () => {
      // Invoke with a W3C baggage header carrying the routing-experiment keys plus
      // a sentinel payload. The processor must stamp only the routing-experiment
      // attributes and never the prompt/response.
      await request(fastify.server)
        .post('/invocations')
        .set('x-amzn-bedrock-agentcore-runtime-session-id', 'test-session')
        .set(
          'baggage',
          `${BAGGAGE_KEY_EXPERIMENT_ARN}=${encodeURIComponent(EXPERIMENT_ARN)},` +
            `${BAGGAGE_KEY_EXPERIMENT_VARIANT}=${EXPERIMENT_VARIANT}`
        )
        .send({ prompt: SENTINEL_PROMPT })
        .expect(200)

      // Construction + the invocation above both call ensureBaggageProcessorRegistered;
      // re-assert here to be explicit that the processor is registered on the provider.
      ensureBaggageProcessorRegistered()

      // Simulate a handler/agent span created under the request context: the
      // processor reads routing-experiment values from the active RequestContext.
      const ctx: RequestContext = {
        sessionId: 'test-session',
        headers: {},
        routingExperimentArn: EXPERIMENT_ARN,
        routingExperimentVariant: EXPERIMENT_VARIANT,
        log: fastify.log,
      }
      const tracer = api.trace.getTracer('integ-test')
      runWithContext(ctx, () => {
        tracer.startSpan('agent-span').end()
      })

      await provider.forceFlush()
      const spans = exporter.getFinishedSpans()

      // The processor is active: the agent span carries the routing-experiment attributes.
      const agentSpan = spans.find((s) => s.name === 'agent-span')
      expect(agentSpan).toBeDefined()
      expect(agentSpan!.attributes[BAGGAGE_KEY_EXPERIMENT_ARN]).toBe(EXPERIMENT_ARN)
      expect(agentSpan!.attributes[BAGGAGE_KEY_EXPERIMENT_VARIANT]).toBe(EXPERIMENT_VARIANT)

      // STILL no user content anywhere in any span.
      assertNoSentinelInSpans(spans, [SENTINEL_PROMPT, SENTINEL_RESPONSE])
    })
  })
})
