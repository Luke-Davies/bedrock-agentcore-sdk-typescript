/**
 * LangChain / LangGraph Browser Tool Integration
 *
 * This module provides LangChain/LangGraph integration for the AWS Bedrock AgentCore
 * Browser service. It exposes a unified BrowserTools class plus individual tool
 * factories built on `tool()` from `@langchain/core/tools`, ready to use with
 * LangGraph agents such as `createReactAgent`.
 *
 * This is the LangGraph equivalent of the sibling `../strands` integration
 * (which directly mirrors the Python SDK's Strands tool wrappers). Both expose
 * the same surface over the shared PlaywrightBrowser client; LangGraph is the
 * stable, preferred integration here, whereas the Strands variant is
 * `@experimental` (the Strands TypeScript SDK is still experimental).
 *
 * It follows the three-layer architecture:
 * - User Application Layer (LangGraph)
 * - Integration Layer (this module - thin wrappers)
 * - Base Client Layer (PlaywrightBrowser - all browser logic)
 * - AWS SDK Layer (\@aws-sdk/client-bedrock-agentcore)
 *
 * @example
 * ```typescript
 * import { createReactAgent } from '@langchain/langgraph/prebuilt'
 * import { BrowserTools } from 'bedrock-agentcore/browser/langgraph'
 *
 * const browser = new BrowserTools({ region: 'us-west-2' })
 *
 * const agent = createReactAgent({
 *   llm,
 *   tools: browser.tools,
 * })
 *
 * // Clean up when done
 * await browser.stopSession()
 * ```
 */

export { BrowserTools } from './tools.js'
export { createNavigateTool } from './navigate-tool.js'
export { createClickTool } from './click-tool.js'
export { createTypeTool } from './type-tool.js'
export { createGetTextTool } from './get-text-tool.js'
export { createGetHtmlTool } from './get-html-tool.js'
export { createScreenshotTool } from './screenshot-tool.js'
export { createEvaluateTool } from './evaluate-tool.js'
