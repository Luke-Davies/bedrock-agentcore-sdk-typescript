import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import WebSocket from 'ws'
import type { FastifyInstance } from 'fastify'
import { EventType } from '@ag-ui/core'
import type { RunAgentInput, BaseEvent } from '@ag-ui/core'
import { AGUIApp, buildAgUiApp, serveAgUi } from '../ag-ui.js'
import type { AGUIHandler } from '../ag-ui.js'

/** A minimal valid RunAgentInput accepted by RunAgentInputSchema. */
const VALID_INPUT: RunAgentInput = {
  threadId: 'thread-1',
  runId: 'run-1',
  state: {},
  messages: [],
  tools: [],
  context: [],
}

/** Parse a streamed SSE body into the JSON event objects it carried. */
function parseSseEvents(body: string): Array<Record<string, unknown>> {
  return body
    .split('\n\n')
    .map((frame) => frame.trim())
    .filter((frame) => frame.startsWith('data: '))
    .map((frame) => JSON.parse(frame.slice('data: '.length)) as Record<string, unknown>)
}

/** A two-event happy-path handler. */
const twoEventHandler: AGUIHandler = async function* (input) {
  yield { type: EventType.RUN_STARTED, threadId: input.threadId, runId: input.runId } as BaseEvent
  yield { type: EventType.RUN_FINISHED, threadId: input.threadId, runId: input.runId } as BaseEvent
}

describe('AGUIApp', () => {
  describe('constructor', () => {
    it('creates an instance with a handler', () => {
      const app = new AGUIApp({ handler: twoEventHandler })
      expect(app).toBeDefined()
      expect(app.fastify).toBeDefined()
    })

    it('throws when no handler is provided', () => {
      // @ts-expect-error intentionally invalid params
      expect(() => new AGUIApp({})).toThrow(/requires an object with a handler/)
    })

    it('throws when params is not an object', () => {
      // @ts-expect-error intentionally invalid params
      expect(() => new AGUIApp(undefined)).toThrow(/requires an object with a handler/)
    })
  })

  describe('POST /invocations (SSE)', () => {
    let fastify: FastifyInstance

    afterEach(async () => {
      await fastify.close()
    })

    it('streams encoded events for a valid RunAgentInput', async () => {
      fastify = await buildAgUiApp(twoEventHandler, { logging: { enabled: false } })

      const response = await fastify.inject({
        method: 'POST',
        url: '/invocations',
        headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
        payload: JSON.stringify(VALID_INPUT),
      })

      expect(response.statusCode).toBe(200)
      expect(response.headers['content-type']).toBe('text/event-stream')
      const events = parseSseEvents(response.body)
      expect(events).toEqual([
        { type: 'RUN_STARTED', threadId: 'thread-1', runId: 'run-1' },
        { type: 'RUN_FINISHED', threadId: 'thread-1', runId: 'run-1' },
      ])
    })

    it('exposes the per-request context to the handler', async () => {
      let seenSessionId: string | undefined
      const handler: AGUIHandler = async function* (input, context) {
        seenSessionId = context.sessionId
        yield { type: EventType.RUN_FINISHED, threadId: input.threadId, runId: input.runId } as BaseEvent
      }
      fastify = await buildAgUiApp(handler, { logging: { enabled: false } })

      const response = await fastify.inject({
        method: 'POST',
        url: '/invocations',
        headers: {
          'content-type': 'application/json',
          accept: 'text/event-stream',
          'x-amzn-bedrock-agentcore-runtime-session-id': 'session-xyz',
        },
        payload: JSON.stringify(VALID_INPUT),
      })

      expect(response.statusCode).toBe(200)
      expect(seenSessionId).toBe('session-xyz')
    })

    it('returns 400 for malformed JSON', async () => {
      fastify = await buildAgUiApp(twoEventHandler, { logging: { enabled: false } })

      const response = await fastify.inject({
        method: 'POST',
        url: '/invocations',
        headers: { 'content-type': 'application/json' },
        payload: '{ not valid json',
      })

      expect(response.statusCode).toBe(400)
      const parsed = JSON.parse(response.body) as { error: string; details: string }
      expect(parsed.error).toBe('Invalid JSON')
      expect(parsed.details).toBeDefined()
    })

    it('returns 400 with details for an invalid RunAgentInput', async () => {
      fastify = await buildAgUiApp(twoEventHandler, { logging: { enabled: false } })

      const response = await fastify.inject({
        method: 'POST',
        url: '/invocations',
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({ threadId: 'only-thread' }),
      })

      expect(response.statusCode).toBe(400)
      const parsed = JSON.parse(response.body) as { error: string; details: unknown[] }
      expect(parsed.error).toBe('Invalid RunAgentInput')
      expect(Array.isArray(parsed.details)).toBe(true)
      expect(parsed.details.length).toBeGreaterThan(0)
    })

    it('returns 400 when the JSON body is valid JSON but not an object', async () => {
      fastify = await buildAgUiApp(twoEventHandler, { logging: { enabled: false } })

      const response = await fastify.inject({
        method: 'POST',
        url: '/invocations',
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify('a bare string'),
      })

      expect(response.statusCode).toBe(400)
      const parsed = JSON.parse(response.body) as { error: string; details: string }
      expect(parsed.error).toBe('Invalid JSON')
      expect(parsed.details).toContain('JSON object')
    })

    it('emits a RUN_ERROR event when the handler throws mid-stream', async () => {
      const handler: AGUIHandler = async function* (input) {
        yield { type: EventType.RUN_STARTED, threadId: input.threadId, runId: input.runId } as BaseEvent
        throw new Error('explode mid-stream')
      }
      fastify = await buildAgUiApp(handler, { logging: { enabled: false } })

      const response = await fastify.inject({
        method: 'POST',
        url: '/invocations',
        headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
        payload: JSON.stringify(VALID_INPUT),
      })

      // The stream already started: status stays 200, the error is an event.
      expect(response.statusCode).toBe(200)
      const events = parseSseEvents(response.body)
      expect(events[0]).toEqual({ type: 'RUN_STARTED', threadId: 'thread-1', runId: 'run-1' })
      expect(events[1]).toMatchObject({ type: 'RUN_ERROR', code: 'INTERNAL_ERROR' })
      expect(events[1]!.message).toContain('explode mid-stream')
    })
  })

  describe('GET /ws (WebSocket)', () => {
    let app: AGUIApp
    let fastify: FastifyInstance
    let port: number

    async function startServer(handler: AGUIHandler): Promise<void> {
      app = new AGUIApp({ handler, logging: { enabled: false } })
      await app.register()
      fastify = app.fastify
      await fastify.listen({ port: 0, host: '127.0.0.1' })
      port = (fastify.server.address() as { port: number }).port
    }

    afterEach(async () => {
      await fastify.close()
    })

    it('streams encoded event frames for a single valid input', async () => {
      await startServer(twoEventHandler)

      const frames = await new Promise<string[]>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
        const received: string[] = []
        ws.on('open', () => ws.send(JSON.stringify(VALID_INPUT)))
        ws.on('message', (data) => received.push(data.toString()))
        ws.on('close', () => resolve(received))
        ws.on('error', reject)
      })

      const events = frames.map((frame) => parseSseEvents(frame)[0])
      expect(events).toEqual([
        { type: 'RUN_STARTED', threadId: 'thread-1', runId: 'run-1' },
        { type: 'RUN_FINISHED', threadId: 'thread-1', runId: 'run-1' },
      ])
    })

    it('closes with 1003 on malformed JSON', async () => {
      await startServer(twoEventHandler)

      const close = await new Promise<{ code: number; reason: string }>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
        ws.on('open', () => ws.send('{ not json'))
        ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() }))
        ws.on('error', reject)
      })

      expect(close.code).toBe(1003)
      expect(close.reason).toBe('Invalid JSON')
    })

    it('closes with 1003 on an invalid RunAgentInput', async () => {
      await startServer(twoEventHandler)

      const close = await new Promise<{ code: number; reason: string }>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
        ws.on('open', () => ws.send(JSON.stringify({ threadId: 'only' })))
        ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() }))
        ws.on('error', reject)
      })

      expect(close.code).toBe(1003)
      expect(close.reason).toBe('Invalid RunAgentInput')
    })

    it('sends a RUN_ERROR frame then closes when the handler throws mid-stream', async () => {
      const handler: AGUIHandler = async function* (input) {
        yield { type: EventType.RUN_STARTED, threadId: input.threadId, runId: input.runId } as BaseEvent
        throw new Error('ws explode')
      }
      await startServer(handler)

      const frames = await new Promise<string[]>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
        const received: string[] = []
        ws.on('open', () => ws.send(JSON.stringify(VALID_INPUT)))
        ws.on('message', (data) => received.push(data.toString()))
        ws.on('close', () => resolve(received))
        ws.on('error', reject)
      })

      const events = frames.map((frame) => parseSseEvents(frame)[0])
      expect(events[0]).toEqual({ type: 'RUN_STARTED', threadId: 'thread-1', runId: 'run-1' })
      expect(events[1]).toMatchObject({ type: 'RUN_ERROR', code: 'INTERNAL_ERROR' })
    })

    it('returns without error when the client disconnects before sending input', async () => {
      await startServer(twoEventHandler)

      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
        ws.on('open', () => ws.close())
        ws.on('close', () => resolve())
        ws.on('error', reject)
      })

      // The server stays healthy after an empty connection.
      const ping = await fastify.inject({ method: 'GET', url: '/ping' })
      expect(ping.statusCode).toBe(200)
    })
  })

  describe('GET /ping', () => {
    let fastify: FastifyInstance

    afterEach(async () => {
      await fastify.close()
    })

    it('returns Healthy by default with a timestamp', async () => {
      fastify = await buildAgUiApp(twoEventHandler, { logging: { enabled: false } })

      const response = await fastify.inject({ method: 'GET', url: '/ping' })

      expect(response.statusCode).toBe(200)
      const parsed = JSON.parse(response.body) as { status: string; time_of_last_update: number }
      expect(parsed.status).toBe('Healthy')
      expect(typeof parsed.time_of_last_update).toBe('number')
    })

    it('uses a custom (async) ping handler', async () => {
      fastify = await buildAgUiApp(twoEventHandler, {
        logging: { enabled: false },
        pingHandler: async (): Promise<'HealthyBusy'> => 'HealthyBusy',
      })

      const response = await fastify.inject({ method: 'GET', url: '/ping' })

      expect(response.statusCode).toBe(200)
      expect((JSON.parse(response.body) as { status: string }).status).toBe('HealthyBusy')
    })

    it('falls back to Healthy when the custom ping handler throws', async () => {
      fastify = await buildAgUiApp(twoEventHandler, {
        logging: { enabled: false },
        pingHandler: () => {
          throw new Error('ping boom')
        },
      })

      const response = await fastify.inject({ method: 'GET', url: '/ping' })

      expect(response.statusCode).toBe(200)
      expect((JSON.parse(response.body) as { status: string }).status).toBe('Healthy')
    })
  })

  describe('run / serveAgUi host auto-detection', () => {
    let fastify: FastifyInstance | undefined

    afterEach(async () => {
      if (fastify) {
        await fastify.close()
        fastify = undefined
      }
    })

    it('run() binds to 127.0.0.1 when not in a container and no host is given', async () => {
      const app = new AGUIApp({ handler: twoEventHandler, logging: { enabled: false } })
      fastify = app.fastify
      const listenArgs = await new Promise<{ host: string }>((resolve) => {
        const listenSpy = vi.spyOn(fastify as FastifyInstance, 'listen')
        const fakeListen = async (opts: { port?: number; host?: string }): Promise<string> => {
          resolve({ host: opts.host ?? '' })
          listenSpy.mockRestore()
          return ''
        }
        listenSpy.mockImplementation(fakeListen as unknown as FastifyInstance['listen'])
        app.run()
      })
      expect(listenArgs.host).toBe('127.0.0.1')
    })

    it('serveAgUi() starts a server reachable on /ping', async () => {
      // Drive serveAgUi but capture the instance via a listen spy so we can
      // shut it down. serveAgUi constructs its own AGUIApp internally.
      const listenSpy = vi.spyOn(AGUIApp.prototype, 'run')
      const captured = new Promise<FastifyInstance>((resolve) => {
        listenSpy.mockImplementation(function (this: AGUIApp) {
          // Register routes + bind to an ephemeral port ourselves so we own the
          // lifecycle, then resolve with the instance for cleanup.
          this.register()
            .then(() => this.fastify.listen({ port: 0, host: '127.0.0.1' }))
            .then(() => resolve(this.fastify))
            .catch(() => resolve(this.fastify))
        })
        serveAgUi(twoEventHandler, { logging: { enabled: false } })
      })
      fastify = await captured
      listenSpy.mockRestore()

      const ping = await fastify.inject({ method: 'GET', url: '/ping' })
      expect(ping.statusCode).toBe(200)
    })
  })
})

describe('AGUIApp without @ag-ui packages installed', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    vi.resetModules()
    vi.restoreAllMocks()
  })

  it('throws an actionable error instructing how to install the AG-UI packages', async () => {
    // Make the module-level createRequire return a require that cannot resolve
    // the @ag-ui packages, simulating them being absent.
    vi.doMock('module', async () => {
      const actual = await vi.importActual<typeof import('module')>('module')
      return {
        ...actual,
        createRequire: (...args: Parameters<typeof actual.createRequire>) => {
          const realRequire = actual.createRequire(...args)
          const fakeRequire = ((id: string) => {
            if (id === '@ag-ui/core' || id === '@ag-ui/encoder') {
              throw new Error(`Cannot find module '${id}'`)
            }
            return realRequire(id)
          }) as typeof realRequire
          return fakeRequire
        },
      }
    })

    const { loadAgUi } = await import('../ag-ui.js')
    expect(() => loadAgUi()).toThrow(/npm install @ag-ui\/core @ag-ui\/encoder/)
  })
})
