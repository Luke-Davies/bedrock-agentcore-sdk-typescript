/// <reference types="node" />

import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import type { CodeInterpreter } from '../../client.js'

/**
 * Creates a LangChain/LangGraph tool for executing code in CodeInterpreter.
 *
 * @param interpreter - CodeInterpreter instance
 * @returns LangChain tool for code execution
 *
 * @example
 * ```typescript
 * import { createExecuteCodeTool } from 'bedrock-agentcore/code-interpreter/langgraph'
 * import { CodeInterpreter } from 'bedrock-agentcore/code-interpreter'
 * import { createReactAgent } from '@langchain/langgraph/prebuilt'
 *
 * const interpreter = new CodeInterpreter({ region: 'us-west-2' })
 * const executeCodeTool = createExecuteCodeTool(interpreter)
 *
 * const agent = createReactAgent({ llm, tools: [executeCodeTool] })
 * ```
 */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type, @typescript-eslint/explicit-module-boundary-types
export function createExecuteCodeTool(interpreter: CodeInterpreter) {
  return tool(
    async ({ code, language }) => {
      return interpreter.executeCode({ code, language })
    },
    {
      name: 'executeCode',
      description: `Execute code in a secure sandbox environment.
Use this to perform calculations, data analysis, create visualizations, or run any code.
The environment persists across executions within the same session.
Supports Python, JavaScript, and TypeScript.`,
      schema: z.object({
        code: z.string().describe('The code to execute. Can use imports and access files.'),
        language: z
          .enum(['python', 'javascript', 'typescript'])
          .default('python')
          .describe('Programming language to use (default: python)'),
      }),
    }
  )
}
