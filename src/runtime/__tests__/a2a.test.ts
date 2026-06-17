import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import request from 'supertest'
import type { AgentExecutor, RequestContext as A2ARequestContext, ExecutionEventBus } from '@a2a-js/sdk/server'
import type { Message } from '@a2a-js/sdk'
import { buildA2AApp, buildAgentCard, buildRuntimeUrl, serveA2A } from '../a2a.js'
import { getContext } from '../context.js'
import type { RequestContext } from '../types.js'

/**
 * A minimal fake AgentExecutor that echoes the incoming user message back as an
 * agent message and finishes. Optionally records the AgentCore RequestContext
 * observable via getContext() at execution time.
 */
function makeEchoExecutor(onContext?: (ctx: RequestContext | undefined) => void): AgentExecutor & { agent?: unknown } {
  return {
    async execute(requestContext: A2ARequestContext, eventBus: ExecutionEventBus): Promise<void> {
      onContext?.(getContext())
      const reply: Message = {
        kind: 'message',
        role: 'agent',
        messageId: 'reply-1',
        parts: [{ kind: 'text', text: 'pong' }],
        contextId: requestContext.contextId,
      }
      eventBus.publish(reply)
      eventBus.finished()
    },
    async cancelTask(): Promise<void> {
      // No-op for the fake executor.
    },
  }
}

/** A JSON-RPC message/send body carrying a single text part. */
function messageSendBody(id: string | number = 1): Record<string, unknown> {
  return {
    jsonrpc: '2.0',
    id,
    method: 'message/send',
    params: {
      message: {
        kind: 'message',
        role: 'user',
        messageId: 'msg-1',
        parts: [{ kind: 'text', text: 'ping' }],
      },
    },
  }
}

describe('buildRuntimeUrl', () => {
  const ARN = 'arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/my-agent-abc123'

  it('extracts the region from the ARN', () => {
    const url = buildRuntimeUrl(ARN)
    expect(url).toBe(
      `https://bedrock-agentcore.us-east-1.amazonaws.com/runtimes/${encodeURIComponent(ARN)}/invocations`
    )
  })

  it('uses an explicit region override over the ARN region', () => {
    const url = buildRuntimeUrl(ARN, 'eu-west-2')
    expect(url).toContain('https://bedrock-agentcore.eu-west-2.amazonaws.com/runtimes/')
  })

  it('URL-encodes the ARN into the path', () => {
    const url = buildRuntimeUrl(ARN)
    // The raw ARN colons/slashes must not appear unencoded in the path segment.
    expect(url).toContain(encodeURIComponent(ARN))
    expect(url).not.toContain(`runtimes/${ARN}/`)
  })

  it('throws when the region cannot be extracted from the ARN', () => {
    expect(() => buildRuntimeUrl('not-an-arn')).toThrow(/Cannot extract region/)
  })

  it('throws for a malformed region', () => {
    expect(() => buildRuntimeUrl(ARN, 'us_east_1')).toThrow(/Invalid AWS region/)
  })
})

describe('buildAgentCard', () => {
  it('uses generic defaults when the executor has no agent', () => {
    const card = buildAgentCard(makeEchoExecutor(), 'http://localhost:9000/')
    expect(card.name).toBe('agent')
    expect(card.description).toBe('A Bedrock AgentCore agent')
    expect(card.url).toBe('http://localhost:9000/')
    expect(card.version).toBe('0.1.0')
    expect(card.capabilities.streaming).toBe(true)
    expect(card.defaultInputModes).toEqual(['text'])
    expect(card.defaultOutputModes).toEqual(['text'])
    expect(card.skills).toHaveLength(1)
    expect(card.skills[0]).toMatchObject({ id: 'main', name: 'agent', tags: ['main'] })
  })

  it('introspects name/description from executor.agent', () => {
    const executor = makeEchoExecutor()
    executor.agent = { name: 'WeatherBot', description: 'Tells the weather' }
    const card = buildAgentCard(executor, 'http://localhost:9000/')
    expect(card.name).toBe('WeatherBot')
    expect(card.description).toBe('Tells the weather')
    expect(card.skills[0]?.name).toBe('WeatherBot')
  })
})

describe('buildA2AApp', () => {
  const ORIGINAL_ENV = process.env['AGENTCORE_RUNTIME_URL']

  beforeEach(() => {
    delete process.env['AGENTCORE_RUNTIME_URL']
  })

  afterEach(() => {
    if (ORIGINAL_ENV === undefined) {
      delete process.env['AGENTCORE_RUNTIME_URL']
    } else {
      process.env['AGENTCORE_RUNTIME_URL'] = ORIGINAL_ENV
    }
  })

  describe('GET /ping', () => {
    it('returns Healthy with a timestamp by default', async () => {
      const app = buildA2AApp(makeEchoExecutor())
      const res = await request(app).get('/ping')
      expect(res.status).toBe(200)
      expect(res.body.status).toBe('Healthy')
      expect(typeof res.body.time_of_last_update).toBe('number')
    })

    it('uses a custom ping handler', async () => {
      const app = buildA2AApp(makeEchoExecutor(), { pingHandler: () => 'HealthyBusy' })
      const res = await request(app).get('/ping')
      expect(res.status).toBe(200)
      expect(res.body.status).toBe('HealthyBusy')
    })

    it('falls back to Healthy when the custom ping handler throws', async () => {
      const app = buildA2AApp(makeEchoExecutor(), {
        pingHandler: () => {
          throw new Error('boom')
        },
      })
      const res = await request(app).get('/ping')
      expect(res.status).toBe(200)
      expect(res.body.status).toBe('Healthy')
    })
  })

  describe('agent card endpoint', () => {
    it('serves the agent card at /.well-known/agent-card.json', async () => {
      const app = buildA2AApp(makeEchoExecutor())
      const res = await request(app).get('/.well-known/agent-card.json')
      expect(res.status).toBe(200)
      expect(res.body.name).toBe('agent')
      expect(res.body.url).toBe('http://localhost:9000/')
      expect(res.body.capabilities.streaming).toBe(true)
    })

    it('overrides a provided card url from AGENTCORE_RUNTIME_URL', async () => {
      process.env['AGENTCORE_RUNTIME_URL'] = 'https://example.com/runtimes/abc/invocations'
      const provided = buildAgentCard(makeEchoExecutor(), 'http://should-be-overridden/')
      const app = buildA2AApp(makeEchoExecutor(), { agentCard: provided })
      const res = await request(app).get('/.well-known/agent-card.json')
      expect(res.status).toBe(200)
      expect(res.body.url).toBe('https://example.com/runtimes/abc/invocations')
    })
  })

  describe('message/send JSON-RPC', () => {
    it('returns the agent message result', async () => {
      const app = buildA2AApp(makeEchoExecutor())
      const res = await request(app).post('/').set('content-type', 'application/json').send(messageSendBody())

      expect(res.status).toBe(200)
      expect(res.body.jsonrpc).toBe('2.0')
      expect(res.body.id).toBe(1)
      expect(res.body.result).toBeDefined()
      expect(res.body.result.kind).toBe('message')
      expect(res.body.result.role).toBe('agent')
      expect(res.body.result.parts[0].text).toBe('pong')
    })

    it('exposes the AgentCore context to the executor via getContext()', async () => {
      let seen: RequestContext | undefined
      const executor = makeEchoExecutor((ctx) => {
        seen = ctx
      })
      const app = buildA2AApp(executor)

      const res = await request(app)
        .post('/')
        .set('content-type', 'application/json')
        .set('x-amzn-bedrock-agentcore-runtime-session-id', 'session-abc')
        .set('authorization', 'Bearer token-123')
        .set('x-tenant-id', 'tenant-9')
        .send(messageSendBody())

      expect(res.status).toBe(200)
      expect(seen).toBeDefined()
      expect(seen?.sessionId).toBe('session-abc')
      // Forwardable headers are visible; Authorization canonicalized to lowercase.
      expect(seen?.headers['authorization']).toBe('Bearer token-123')
      expect(seen?.headers['x-tenant-id']).toBe('tenant-9')
    })
  })
})

describe('serveA2A', () => {
  it('starts a listening server and serves /ping', async () => {
    // Quiet the listen log line.
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
    // Bind to an ephemeral port (0) on loopback to avoid clashing with 9000.
    const server = serveA2A(makeEchoExecutor(), { port: 0, host: '127.0.0.1' })
    try {
      await new Promise<void>((resolve) => server.once('listening', () => resolve()))
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      const res = await request(`http://127.0.0.1:${port}`).get('/ping')
      expect(res.status).toBe(200)
      expect(res.body.status).toBe('Healthy')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      infoSpy.mockRestore()
    }
  })
})

describe('A2A without @a2a-js/sdk or express installed', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    vi.resetModules()
    vi.restoreAllMocks()
  })

  it('throws an actionable error instructing how to install the packages', async () => {
    vi.doMock('module', async () => {
      const actual = await vi.importActual<typeof import('module')>('module')
      return {
        ...actual,
        createRequire: (...args: Parameters<typeof actual.createRequire>) => {
          const realRequire = actual.createRequire(...args)
          const fakeRequire = ((id: string) => {
            if (id === '@a2a-js/sdk/server' || id === '@a2a-js/sdk/server/express' || id === 'express') {
              throw new Error(`Cannot find module '${id}'`)
            }
            return realRequire(id)
          }) as typeof realRequire
          return fakeRequire
        },
      }
    })

    const { loadA2A } = await import('../a2a.js')
    expect(() => loadA2A()).toThrow(/npm install @a2a-js\/sdk express/)
  })
})
