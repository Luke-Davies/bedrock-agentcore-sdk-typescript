/**
 * LangChain / LangGraph integrations for AWS Bedrock AgentCore CodeInterpreter.
 *
 * This module provides a unified CodeInterpreterTools class plus individual tool
 * factories built on `tool()` from `@langchain/core/tools`, ready to use with
 * LangGraph agents such as `createReactAgent`.
 *
 * This is the LangGraph equivalent of the sibling `../strands` integration
 * (which directly mirrors the Python SDK's Strands tool wrappers). Both expose
 * the same surface over the shared CodeInterpreter client; LangGraph is the
 * stable, preferred integration here, whereas the Strands variant is
 * `@experimental` (the Strands TypeScript SDK is still experimental).
 *
 * @example
 * ```typescript
 * import { createReactAgent } from '@langchain/langgraph/prebuilt'
 * import { CodeInterpreterTools } from 'bedrock-agentcore/code-interpreter/langgraph'
 *
 * const codeInterpreter = new CodeInterpreterTools({ region: 'us-west-2' })
 *
 * const agent = createReactAgent({
 *   llm,
 *   tools: codeInterpreter.tools,
 * })
 *
 * // Clean up when done
 * await codeInterpreter.stopSession()
 * ```
 */

export { CodeInterpreterTools } from './tools.js'
export { createExecuteCodeTool } from './execute-code-tool.js'
export { createExecuteCommandTool } from './execute-command-tool.js'
export { createFileOperationsTool } from './file-operations-tool.js'
