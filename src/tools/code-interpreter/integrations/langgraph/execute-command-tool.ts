/// <reference types="node" />

import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import type { CodeInterpreter } from '../../client.js'

/**
 * Creates a LangChain/LangGraph tool for executing shell commands in CodeInterpreter.
 *
 * @param interpreter - CodeInterpreter instance
 * @returns LangChain tool for command execution
 *
 * @example
 * ```typescript
 * import { createExecuteCommandTool } from 'bedrock-agentcore/code-interpreter/langgraph'
 * import { CodeInterpreter } from 'bedrock-agentcore/code-interpreter'
 * import { createReactAgent } from '@langchain/langgraph/prebuilt'
 *
 * const interpreter = new CodeInterpreter({ region: 'us-west-2' })
 * const executeCommandTool = createExecuteCommandTool(interpreter)
 *
 * const agent = createReactAgent({ llm, tools: [executeCommandTool] })
 * ```
 */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type, @typescript-eslint/explicit-module-boundary-types
export function createExecuteCommandTool(interpreter: CodeInterpreter) {
  return tool(
    async ({ command }) => {
      return interpreter.executeCommand({ command })
    },
    {
      name: 'executeCommand',
      description: `Execute shell commands in the sandbox environment.
Use this to run system commands, install packages, manipulate files with Unix tools, etc.
The environment persists across executions within the same session.`,
      schema: z.object({
        command: z.string().describe('The shell command to execute'),
      }),
    }
  )
}
