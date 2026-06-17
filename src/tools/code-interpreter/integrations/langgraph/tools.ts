/**
 * Unified CodeInterpreter Tools for LangChain / LangGraph
 *
 * Provides all three CodeInterpreter tools and session management in one class.
 */

import { CodeInterpreter } from '../../client.js'
import type { CodeInterpreterConfig, SessionInfo, StartSessionParams } from '../../types.js'
import { createExecuteCodeTool } from './execute-code-tool.js'
import { createFileOperationsTool } from './file-operations-tool.js'
import { createExecuteCommandTool } from './execute-command-tool.js'

/**
 * CodeInterpreterTools - All-in-one CodeInterpreter integration for LangGraph
 *
 * Provides three ready-to-use LangChain tools and session management in a single
 * class. The {@link CodeInterpreterTools.tools} array can be passed directly to a
 * LangGraph agent (e.g. `createReactAgent`).
 *
 * @example
 * ```typescript
 * import { CodeInterpreterTools } from 'bedrock-agentcore/code-interpreter/langgraph'
 * import { createReactAgent } from '@langchain/langgraph/prebuilt'
 *
 * // Create tools instance
 * const codeInterpreter = new CodeInterpreterTools({ region: 'us-west-2' })
 *
 * // Start session (optional - automatically started on first use)
 * await codeInterpreter.startSession()
 *
 * // Create agent with all three tools
 * const agent = createReactAgent({
 *   llm,
 *   tools: codeInterpreter.tools,
 * })
 *
 * // Clean up when done
 * await codeInterpreter.stopSession()
 * ```
 */
export class CodeInterpreterTools {
  private interpreter: CodeInterpreter

  /**
   * Tool for executing Python, JavaScript, or TypeScript code
   */
  public readonly executeCode: ReturnType<typeof createExecuteCodeTool>

  /**
   * Tool for file operations (read, write, list, remove)
   */
  public readonly fileOperations: ReturnType<typeof createFileOperationsTool>

  /**
   * Tool for executing shell commands
   */
  public readonly executeCommand: ReturnType<typeof createExecuteCommandTool>

  /**
   * All three tools in an array for passing directly to a LangGraph agent
   *
   * @example
   * ```typescript
   * const agent = createReactAgent({
   *   llm,
   *   tools: codeInterpreter.tools, // all three tools
   * })
   *
   * // Or combine with other tools
   * const agent = createReactAgent({
   *   llm,
   *   tools: [...codeInterpreter.tools, ...otherTools],
   * })
   * ```
   */
  public readonly tools: [
    ReturnType<typeof createExecuteCodeTool>,
    ReturnType<typeof createFileOperationsTool>,
    ReturnType<typeof createExecuteCommandTool>,
  ]

  constructor(config: CodeInterpreterConfig = {}) {
    this.interpreter = new CodeInterpreter({ integrationSource: 'langgraph', ...config })

    // Create all three tools
    this.executeCode = createExecuteCodeTool(this.interpreter)
    this.fileOperations = createFileOperationsTool(this.interpreter)
    this.executeCommand = createExecuteCommandTool(this.interpreter)

    // Create tools array for LangGraph (agents accept arrays of tools)
    this.tools = [this.executeCode, this.fileOperations, this.executeCommand]
  }

  /**
   * Start a CodeInterpreter session
   *
   * Sessions are automatically started on first tool use, but you can
   * call this explicitly to start the session upfront.
   *
   * @param sessionName - Optional session name for AWS
   * @param timeout - Optional session timeout in seconds (default: 900, max: 28800)
   * @returns Session information
   */
  async startSession(sessionName?: string, timeout?: number): Promise<SessionInfo> {
    const params: StartSessionParams = {}
    if (sessionName !== undefined) params.sessionName = sessionName
    if (timeout !== undefined) params.timeout = timeout
    return this.interpreter.startSession(Object.keys(params).length > 0 ? params : undefined)
  }

  /**
   * Stop the current CodeInterpreter session
   *
   * Call this when you're done using the tools to clean up resources.
   */
  async stopSession(): Promise<void> {
    await this.interpreter.stopSession()
  }

  /**
   * Get the underlying CodeInterpreter client
   *
   * Provides direct access to the client for advanced use cases.
   *
   * @returns The CodeInterpreter client instance
   */
  getClient(): CodeInterpreter {
    return this.interpreter
  }
}
