import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import type { PlaywrightBrowser } from '../playwright/client.js'

/**
 * Creates a LangChain/LangGraph tool for getting HTML content.
 * Thin wrapper around PlaywrightBrowser.getHtml()
 *
 * @param client - PlaywrightBrowser instance
 * @returns LangChain tool for getting HTML content
 */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type, @typescript-eslint/explicit-module-boundary-types
export function createGetHtmlTool(client: PlaywrightBrowser) {
  return tool(
    async ({ selector }) => {
      try {
        const params: { selector?: string } = {}
        if (selector !== undefined) params.selector = selector
        const html = await client.getHtml(params)
        return { success: true, html }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        return { success: false, error: message }
      }
    },
    {
      name: 'getHtml',
      description: 'Get HTML content from an element or the entire page',
      schema: z.object({
        selector: z.string().optional().describe('CSS selector for the element (omit for full page HTML)'),
      }),
    }
  )
}
