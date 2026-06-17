import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import type { PlaywrightBrowser } from '../playwright/client.js'

/**
 * Creates a LangChain/LangGraph tool for clicking elements.
 * Thin wrapper around PlaywrightBrowser.click()
 *
 * @param client - PlaywrightBrowser instance
 * @returns LangChain tool for clicking
 */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type, @typescript-eslint/explicit-module-boundary-types
export function createClickTool(client: PlaywrightBrowser) {
  return tool(
    async ({ selector, timeout }) => {
      try {
        const params: { selector: string; timeout?: number } = { selector }
        if (timeout !== undefined) params.timeout = timeout
        await client.click(params)
        return { success: true, message: `Clicked element: ${selector}` }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        return { success: false, error: message }
      }
    },
    {
      name: 'click',
      description: 'Click an element on the page',
      schema: z.object({
        selector: z.string().describe('CSS selector for the element to click'),
        timeout: z.number().positive().optional().describe('Maximum time in milliseconds'),
      }),
    }
  )
}
