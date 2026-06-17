import { describe, it, expect, vi, beforeEach } from 'vitest'
import { BrowserTools } from '../tools.js'

// Mock PlaywrightBrowser
const mockPlaywrightBrowser = {
  startSession: vi.fn(),
  stopSession: vi.fn(),
  navigate: vi.fn(),
  click: vi.fn(),
  type: vi.fn(),
  getText: vi.fn(),
  getHtml: vi.fn(),
  screenshot: vi.fn(),
  evaluate: vi.fn(),
}

vi.mock('../../playwright/client.js', () => ({
  PlaywrightBrowser: vi.fn(function (this: any) {
    return mockPlaywrightBrowser
  }),
}))

// Mock @langchain/core/tools. `tool(func, fields)` returns an object exposing
// the func as `execute` plus the descriptive metadata, mirroring how the
// vercel-ai tests inspect the created tool.
vi.mock('@langchain/core/tools', () => ({
  tool: vi.fn((func, fields) => ({
    name: fields.name,
    description: fields.description,
    schema: fields.schema,
    execute: func,
  })),
}))

describe('BrowserTools (LangGraph)', () => {
  let browserTools: BrowserTools

  beforeEach(() => {
    vi.clearAllMocks()
    browserTools = new BrowserTools({ region: 'us-west-2' })
  })

  describe('constructor', () => {
    it('creates BrowserTools instance', () => {
      expect(browserTools).toBeDefined()
    })

    it('initializes all tools', () => {
      expect(browserTools.navigate).toBeDefined()
      expect(browserTools.click).toBeDefined()
      expect(browserTools.type).toBeDefined()
      expect(browserTools.getText).toBeDefined()
      expect(browserTools.getHtml).toBeDefined()
      expect(browserTools.screenshot).toBeDefined()
      expect(browserTools.evaluate).toBeDefined()
    })

    it('provides tools array for agent config', () => {
      expect(browserTools.tools).toBeDefined()
      expect(browserTools.tools).toHaveLength(7)
      expect(browserTools.tools[0]).toBe(browserTools.navigate)
      expect(browserTools.tools[1]).toBe(browserTools.click)
      expect(browserTools.tools[2]).toBe(browserTools.type)
      expect(browserTools.tools[3]).toBe(browserTools.getText)
      expect(browserTools.tools[4]).toBe(browserTools.getHtml)
      expect(browserTools.tools[5]).toBe(browserTools.screenshot)
      expect(browserTools.tools[6]).toBe(browserTools.evaluate)
    })

    it('names each tool', () => {
      expect((browserTools.navigate as any).name).toBe('navigate')
      expect((browserTools.click as any).name).toBe('click')
      expect((browserTools.type as any).name).toBe('type')
      expect((browserTools.getText as any).name).toBe('getText')
      expect((browserTools.getHtml as any).name).toBe('getHtml')
      expect((browserTools.screenshot as any).name).toBe('screenshot')
      expect((browserTools.evaluate as any).name).toBe('evaluate')
    })
  })

  describe('session management', () => {
    it('starts session', async () => {
      const mockSession = {
        sessionId: 'test-id',
        sessionName: 'test-session',
        createdAt: new Date(),
      }
      mockPlaywrightBrowser.startSession.mockResolvedValue(mockSession)

      const result = await browserTools.startSession('test-session')

      expect(mockPlaywrightBrowser.startSession).toHaveBeenCalledWith({
        sessionName: 'test-session',
      })
      expect(result).toEqual(mockSession)
    })

    it('starts session without name', async () => {
      await browserTools.startSession()

      expect(mockPlaywrightBrowser.startSession).toHaveBeenCalledWith(undefined)
    })

    it('stops session', async () => {
      await browserTools.stopSession()

      expect(mockPlaywrightBrowser.stopSession).toHaveBeenCalled()
    })
  })

  describe('getClient', () => {
    it('returns underlying PlaywrightBrowser client', () => {
      const client = browserTools.getClient()
      expect(client).toBe(mockPlaywrightBrowser)
    })
  })

  describe('tool execution', () => {
    it('navigate tool executes successfully', async () => {
      mockPlaywrightBrowser.navigate.mockResolvedValue(undefined)

      const result = (await (browserTools.navigate as any).execute({
        url: 'https://example.com',
      })) as { success: boolean; message: string }

      expect(result.success).toBe(true)
      expect(mockPlaywrightBrowser.navigate).toHaveBeenCalledWith({
        url: 'https://example.com',
      })
    })

    it('navigate tool handles errors', async () => {
      mockPlaywrightBrowser.navigate.mockRejectedValue(new Error('Navigation failed'))

      const result = (await (browserTools.navigate as any).execute({
        url: 'https://example.com',
      })) as { success: boolean; error: string }

      expect(result.success).toBe(false)
      expect(result.error).toBe('Navigation failed')
    })

    it('click tool executes successfully', async () => {
      mockPlaywrightBrowser.click.mockResolvedValue(undefined)

      const result = (await (browserTools.click as any).execute({
        selector: 'button',
      })) as { success: boolean; message: string }

      expect(result.success).toBe(true)
      expect(mockPlaywrightBrowser.click).toHaveBeenCalledWith({
        selector: 'button',
      })
    })

    it('type tool executes with all parameters', async () => {
      mockPlaywrightBrowser.type.mockResolvedValue(undefined)

      const result = (await (browserTools.type as any).execute({
        selector: 'input',
        text: 'hello',
        delay: 100,
        timeout: 5000,
      })) as { success: boolean; message: string }

      expect(result.success).toBe(true)
      expect(mockPlaywrightBrowser.type).toHaveBeenCalledWith({
        selector: 'input',
        text: 'hello',
        delay: 100,
        timeout: 5000,
      })
    })

    it('getText tool executes successfully', async () => {
      mockPlaywrightBrowser.getText.mockResolvedValue('Hello World')

      const result = (await (browserTools.getText as any).execute({
        selector: 'h1',
      })) as { success: boolean; text: string }

      expect(result.success).toBe(true)
      expect(result.text).toBe('Hello World')
    })

    it('getHtml tool executes successfully', async () => {
      mockPlaywrightBrowser.getHtml.mockResolvedValue('<div>content</div>')

      const result = (await (browserTools.getHtml as any).execute({
        selector: '#main',
      })) as { success: boolean; html: string }

      expect(result.success).toBe(true)
      expect(result.html).toBe('<div>content</div>')
    })

    it('screenshot tool returns base64', async () => {
      mockPlaywrightBrowser.screenshot.mockResolvedValue('base64string')

      const result = (await (browserTools.screenshot as any).execute({
        encoding: 'base64',
        type: 'png',
      })) as { success: boolean; screenshot: string }

      expect(result.success).toBe(true)
      expect(result.screenshot).toBe('base64string')
    })

    it('evaluate tool executes JavaScript', async () => {
      mockPlaywrightBrowser.evaluate.mockResolvedValue({ title: 'Test' })

      const result = (await (browserTools.evaluate as any).execute({
        script: 'document.title',
      })) as { success: boolean; result: any }

      expect(result.success).toBe(true)
      expect(result.result).toEqual({ title: 'Test' })
    })
  })

  describe('tool error handling', () => {
    // One error case per tool exercises each wrapper's catch branch.
    const errorCases: Array<{
      name: string
      method: keyof typeof mockPlaywrightBrowser
      input: Record<string, unknown>
    }> = [
      { name: 'click', method: 'click', input: { selector: 'button' } },
      { name: 'type', method: 'type', input: { selector: 'input', text: 'hi' } },
      { name: 'getText', method: 'getText', input: { selector: 'h1' } },
      { name: 'getHtml', method: 'getHtml', input: { selector: '#main' } },
      { name: 'screenshot', method: 'screenshot', input: {} },
      { name: 'evaluate', method: 'evaluate', input: { script: '1+1' } },
    ]

    for (const { name, method, input } of errorCases) {
      it(`${name} tool returns the error message on failure`, async () => {
        mockPlaywrightBrowser[method].mockRejectedValue(new Error(`${name} failed`))

        const result = (await (browserTools as any)[name].execute(input)) as { success: boolean; error: string }

        expect(result.success).toBe(false)
        expect(result.error).toBe(`${name} failed`)
      })
    }

    it('returns "Unknown error" when a non-Error value is thrown', async () => {
      mockPlaywrightBrowser.click.mockRejectedValue('boom')

      const result = (await (browserTools.click as any).execute({ selector: 'button' })) as {
        success: boolean
        error: string
      }

      expect(result.success).toBe(false)
      expect(result.error).toBe('Unknown error')
    })
  })

  describe('tool optional parameters', () => {
    it('click includes an optional timeout', async () => {
      mockPlaywrightBrowser.click.mockResolvedValue(undefined)

      await (browserTools.click as any).execute({ selector: 'button', timeout: 1000 })

      expect(mockPlaywrightBrowser.click).toHaveBeenCalledWith({ selector: 'button', timeout: 1000 })
    })

    it('getText supports full-page extraction (no selector)', async () => {
      mockPlaywrightBrowser.getText.mockResolvedValue('all text')

      await (browserTools.getText as any).execute({})

      expect(mockPlaywrightBrowser.getText).toHaveBeenCalledWith({})
    })

    it('getHtml supports full-page extraction (no selector)', async () => {
      mockPlaywrightBrowser.getHtml.mockResolvedValue('<html></html>')

      await (browserTools.getHtml as any).execute({})

      expect(mockPlaywrightBrowser.getHtml).toHaveBeenCalled()
    })

    it('screenshot includes optional parameters', async () => {
      mockPlaywrightBrowser.screenshot.mockResolvedValue('base64')

      await (browserTools.screenshot as any).execute({
        selector: '#el',
        fullPage: true,
        type: 'png',
        encoding: 'base64',
      })

      expect(mockPlaywrightBrowser.screenshot).toHaveBeenCalled()
    })
  })

  describe('tool parameter filtering', () => {
    it('filters undefined parameters in navigate', async () => {
      await (browserTools.navigate as any).execute({
        url: 'https://example.com',
        waitUntil: undefined,
        timeout: undefined,
      })

      expect(mockPlaywrightBrowser.navigate).toHaveBeenCalledWith({
        url: 'https://example.com',
      })
    })

    it('includes defined optional parameters', async () => {
      await (browserTools.navigate as any).execute({
        url: 'https://example.com',
        waitUntil: 'load',
        timeout: 30000,
      })

      expect(mockPlaywrightBrowser.navigate).toHaveBeenCalledWith({
        url: 'https://example.com',
        waitUntil: 'load',
        timeout: 30000,
      })
    })
  })
})
