/// <reference types="node" />

import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import type { CodeInterpreter } from '../../client.js'

/**
 * Creates a LangChain/LangGraph tool for file operations in CodeInterpreter.
 *
 * @param interpreter - CodeInterpreter instance
 * @returns LangChain tool for file operations
 *
 * @example
 * ```typescript
 * import { createFileOperationsTool } from 'bedrock-agentcore/code-interpreter/langgraph'
 * import { CodeInterpreter } from 'bedrock-agentcore/code-interpreter'
 * import { createReactAgent } from '@langchain/langgraph/prebuilt'
 *
 * const interpreter = new CodeInterpreter({ region: 'us-west-2' })
 * const fileOpsTool = createFileOperationsTool(interpreter)
 *
 * const agent = createReactAgent({ llm, tools: [fileOpsTool] })
 * ```
 */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type, @typescript-eslint/explicit-module-boundary-types
export function createFileOperationsTool(interpreter: CodeInterpreter) {
  return tool(
    async ({ operation, files, paths, path }) => {
      switch (operation) {
        case 'write': {
          if (!files || files.length === 0) {
            return 'status: error\nerror: No files specified for write operation'
          }
          return interpreter.writeFiles({ files })
        }

        case 'read': {
          if (!paths || paths.length === 0) {
            return 'status: error\nerror: No paths specified for read operation'
          }
          return interpreter.readFiles({ paths })
        }

        case 'list': {
          return interpreter.listFiles({ path })
        }

        case 'remove': {
          if (!paths || paths.length === 0) {
            return 'status: error\nerror: No paths specified for remove operation'
          }
          return interpreter.removeFiles({ paths })
        }

        default:
          return 'status: error\nerror: Invalid operation'
      }
    },
    {
      name: 'fileOperations',
      description: `Manage files in the code execution sandbox.
Use this to create notebooks/scripts, store intermediate results, and inspect outputs.
Operations: write (create/update files), read (get file contents), list (show directory contents), remove (delete files).`,
      schema: z.object({
        operation: z.enum(['write', 'read', 'list', 'remove']).describe('File operation to perform'),
        files: z
          .array(
            z.object({
              path: z.string().describe('File path'),
              content: z.string().describe('File content (for write operation)'),
            })
          )
          .optional()
          .describe('Files to write (for write operation)'),
        paths: z.array(z.string()).optional().describe('File paths to read or remove (for read/remove operations)'),
        path: z.string().optional().default('.').describe('Directory path to list (for list operation)'),
      }),
    }
  )
}
