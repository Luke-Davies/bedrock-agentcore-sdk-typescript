import { Buffer } from 'node:buffer'
import {
  BedrockAgentCoreClient,
  StartCodeInterpreterSessionCommand,
  StopCodeInterpreterSessionCommand,
  InvokeCodeInterpreterCommand,
  GetCodeInterpreterSessionCommand,
  ListCodeInterpreterSessionsCommand,
} from '@aws-sdk/client-bedrock-agentcore'
import type { AwsCredentialIdentityProvider } from '@aws-sdk/types'
import type {
  CodeInterpreterConfig,
  StartSessionParams,
  SessionInfo,
  ExecuteCodeParams,
  ExecuteCommandParams,
  ReadFilesParams,
  WriteFilesParams,
  ListFilesParams,
  RemoveFilesParams,
  GetSessionParams,
  GetSessionResponse,
  ListSessionsParams,
  ListSessionsResponse,
  SessionSummary,
  InstallPackagesOptions,
  UploadFileOptions,
  UploadFileSpec,
} from './types.js'
import {
  DEFAULT_IDENTIFIER,
  DEFAULT_SESSION_NAME,
  DEFAULT_TIMEOUT,
  VALID_PACKAGE_NAME,
  FileNotFoundError,
} from './types.js'
import { DEFAULT_REGION, getDataPlaneEndpoint } from '../../_utils/endpoints.js'
import { buildUserAgentSuffix } from '../../_utils/user-agent.js'

/**
 * Client for AWS Bedrock Code Interpreter.
 *
 * Provides functionality to execute Python, JavaScript, and TypeScript code
 * in isolated sandbox environments with file system access and shell commands.
 *
 * Each CodeInterpreter instance manages a single session. Sessions are automatically
 * created on first use and can be explicitly managed with startSession/stopSession.
 *
 * @example
 * ```typescript
 * const interpreter = new CodeInterpreter({ region: 'us-east-1' })
 *
 * // Execute code (auto-creates session)
 * await interpreter.executeCode({ code: 'print("Hello")' })
 *
 * // Explicitly manage session lifecycle
 * await interpreter.startSession({ sessionName: 'my-session' })
 * await interpreter.executeCode({ code: 'x = 1' })
 * await interpreter.stopSession()
 * ```
 */
export class CodeInterpreter {
  readonly region: string
  readonly identifier: string

  private _client: BedrockAgentCoreClient
  private _session: SessionInfo | null = null
  private _credentialsProvider: AwsCredentialIdentityProvider | undefined = undefined
  private _fileDescriptions: Map<string, string> = new Map()

  /**
   * Creates a new CodeInterpreter instance.
   *
   * @param config - Configuration options
   */
  constructor(config: CodeInterpreterConfig) {
    this.region = config.region ?? process.env.AWS_REGION ?? DEFAULT_REGION
    this.identifier = config.identifier ?? DEFAULT_IDENTIFIER
    this._credentialsProvider = config.credentialsProvider

    this._client = new BedrockAgentCoreClient({
      region: this.region,
      endpoint: getDataPlaneEndpoint(this.region),
      customUserAgent: buildUserAgentSuffix(config.integrationSource),
      ...(this._credentialsProvider && { credentials: this._credentialsProvider }),
      ...config.clientConfig,
    })
  }

  // ===========================
  // Session Management
  // ===========================

  /**
   * Start a new code interpreter session.
   *
   * @param params - Session configuration
   * @returns Session information including AWS-assigned session ID
   *
   * @example
   * ```typescript
   * const session = await interpreter.startSession({
   *   sessionName: 'data-analysis',
   *   description: 'Processing customer data',
   *   timeout: 1800
   * })
   * ```
   */
  async startSession(params?: StartSessionParams): Promise<SessionInfo> {
    if (this._session) {
      throw new Error('Session already active. Call stopSession() first.')
    }

    const sessionName = params?.sessionName ?? DEFAULT_SESSION_NAME

    // Call AWS SDK to start the session
    const command = new StartCodeInterpreterSessionCommand({
      codeInterpreterIdentifier: this.identifier,
      name: sessionName,
      sessionTimeoutSeconds: params?.timeout ?? DEFAULT_TIMEOUT,
    })

    const response = await this._client.send(command)

    const sessionInfo: SessionInfo = {
      sessionName,
      sessionId: response.sessionId!,
      createdAt: response.createdAt!,
      ...(params?.description !== undefined && { description: params.description }),
    }

    this._session = sessionInfo
    return sessionInfo
  }

  /**
   * Stop the active code interpreter session.
   * Gracefully handles non-existent sessions without throwing errors.
   *
   * @example
   * ```typescript
   * await interpreter.stopSession()
   * ```
   */
  async stopSession(): Promise<void> {
    // Gracefully return if session doesn't exist
    if (!this._session) {
      return
    }

    // Call AWS SDK to stop the session
    const command = new StopCodeInterpreterSessionCommand({
      codeInterpreterIdentifier: this.identifier,
      sessionId: this._session.sessionId,
    })

    await this._client.send(command)

    this._session = null
  }

  /**
   * Get detailed information about a code interpreter session.
   *
   * @param params - Optional parameters specifying which session to query
   * @returns Detailed session information
   *
   * @example
   * ```typescript
   * // Get current active session details
   * const sessionInfo = await interpreter.getSession()
   * console.log(`Session status: ${sessionInfo.status}`)
   *
   * // Get details for a specific session
   * const sessionInfo = await interpreter.getSession({
   *   sessionId: 'specific-session-id'
   * })
   * ```
   */
  async getSession(params?: GetSessionParams): Promise<GetSessionResponse> {
    const interpreterId = params?.interpreterId ?? this.identifier
    const sessionId = params?.sessionId ?? this._session?.sessionId

    if (!interpreterId || !sessionId) {
      throw new Error(
        'Interpreter ID and Session ID must be provided or available from current session. ' +
          'Start a session first or provide explicit IDs.'
      )
    }

    const command = new GetCodeInterpreterSessionCommand({
      codeInterpreterIdentifier: interpreterId,
      sessionId,
    })

    const response = await this._client.send(command)

    // Using type extension for fields not in SDK types yet
    const responseWithExtras = response as typeof response & { lastUpdatedAt?: Date }

    return {
      sessionId: response.sessionId!,
      codeInterpreterIdentifier: response.codeInterpreterIdentifier!,
      name: response.name!,
      status: response.status ?? 'UNKNOWN',
      createdAt: response.createdAt!,
      lastUpdatedAt: responseWithExtras.lastUpdatedAt ?? response.createdAt!,
      sessionTimeoutSeconds: response.sessionTimeoutSeconds!,
    }
  }

  /**
   * List code interpreter sessions for this interpreter.
   *
   * @param params - Optional filtering and pagination parameters
   * @returns List of session summaries with optional pagination token
   *
   * @example
   * ```typescript
   * // List all active sessions
   * const response = await interpreter.listSessions({ status: 'READY' })
   * for (const session of response.items) {
   *   console.log(`Session ${session.sessionId}: ${session.status}`)
   * }
   *
   * // Paginate through results
   * let response = await interpreter.listSessions({ maxResults: 10 })
   * while (response.nextToken) {
   *   response = await interpreter.listSessions({
   *     maxResults: 10,
   *     nextToken: response.nextToken
   *   })
   * }
   * ```
   */
  async listSessions(params?: ListSessionsParams): Promise<ListSessionsResponse> {
    const interpreterId = params?.interpreterId ?? this.identifier

    if (!interpreterId) {
      throw new Error('Interpreter ID must be provided or available from configuration')
    }

    const command = new ListCodeInterpreterSessionsCommand({
      codeInterpreterIdentifier: interpreterId,
      ...(params?.status && {
        status: params.status as unknown as import('@aws-sdk/client-bedrock-agentcore').CodeInterpreterSessionStatus,
      }),
      ...(params?.maxResults && { maxResults: params.maxResults }),
      ...(params?.nextToken && { nextToken: params.nextToken }),
    })

    const response = await this._client.send(command)

    const items: SessionSummary[] =
      response.items?.map((item) => ({
        sessionId: item.sessionId!,
        name: item.name!,
        status: item.status ?? 'UNKNOWN',
        createdAt: item.createdAt!,
        lastUpdatedAt: item.lastUpdatedAt!,
      })) ?? []

    return {
      items,
      ...(response.nextToken && { nextToken: response.nextToken }),
    }
  }

  // ===========================
  // Code Execution
  // ===========================

  /**
   * Execute code in a code interpreter session.
   * Automatically creates a session if one doesn't exist.
   *
   * @param params - Execution parameters
   * @returns Execution result with output or error
   *
   * @example
   * ```typescript
   * // Auto-creates default session
   * const result = await interpreter.executeCode({
   *   code: 'print("Hello")',
   *   language: 'python'
   * })
   * ```
   */
  async executeCode(params: ExecuteCodeParams): Promise<string> {
    if (!this._session) {
      await this.startSession()
    }

    try {
      const command = new InvokeCodeInterpreterCommand({
        codeInterpreterIdentifier: this.identifier,
        sessionId: this._session!.sessionId,
        name: 'executeCode',
        arguments: {
          code: params.code,
          language: params.language ?? 'python',
          ...(params.clearContext !== undefined && { clearContext: params.clearContext }),
        },
      })

      const response = await this._client.send(command)

      // Returns raw content string from AWS
      return await this._parseInvokeResponse(response)
    } catch (error) {
      return `Error: ${error instanceof Error ? error.message : 'Unknown execution error'}`
    }
  }

  // ===========================
  // Command Execution
  // ===========================

  /**
   * Execute a shell command in a code interpreter session.
   * Automatically creates a session if one doesn't exist.
   *
   * @param params - Command parameters
   * @returns Command result with output or error
   *
   * @example
   * ```typescript
   * const result = await interpreter.executeCommand({
   *   command: 'ls -la'
   * })
   * ```
   */
  async executeCommand(params: ExecuteCommandParams): Promise<string> {
    if (!this._session) {
      await this.startSession()
    }

    try {
      const command = new InvokeCodeInterpreterCommand({
        codeInterpreterIdentifier: this.identifier,
        sessionId: this._session!.sessionId,
        name: 'executeCommand',
        arguments: {
          command: params.command,
        },
      })

      const response = await this._client.send(command)

      // Returns raw content string from AWS
      return await this._parseInvokeResponse(response)
    } catch (error) {
      return `Error: ${error instanceof Error ? error.message : 'Command execution failed'}`
    }
  }

  // ===========================
  // File Operations
  // ===========================

  /**
   * Read files from the code interpreter sandbox.
   * Automatically creates a session if one doesn't exist.
   *
   * @param params - Read parameters
   * @returns Read result with file contents or errors
   *
   * @example
   * ```typescript
   * const result = await interpreter.readFiles({
   *   paths: ['data.txt', 'output.json']
   * })
   * ```
   */
  async readFiles(params: ReadFilesParams): Promise<string> {
    if (!this._session) {
      await this.startSession()
    }

    try {
      const command = new InvokeCodeInterpreterCommand({
        codeInterpreterIdentifier: this.identifier,
        sessionId: this._session!.sessionId,
        name: 'readFiles',
        arguments: {
          paths: params.paths,
        },
      })

      const response = await this._client.send(command)

      // Returns raw content string from AWS
      return await this._parseInvokeResponse(response)
    } catch (error) {
      return `Error: ${error instanceof Error ? error.message : 'Read failed'}`
    }
  }

  /**
   * Write files to the code interpreter sandbox.
   * Automatically creates a session if one doesn't exist.
   *
   * @param params - Write parameters
   * @returns Write result with written file paths or errors
   *
   * @example
   * ```typescript
   * await interpreter.writeFiles({
   *   files: [
   *     { path: 'script.py', content: 'print("Hello")' },
   *     { path: 'data.json', content: '{"key": "value"}' }
   *   ]
   * })
   * ```
   */
  async writeFiles(params: WriteFilesParams): Promise<string> {
    if (!this._session) {
      await this.startSession()
    }

    try {
      const command = new InvokeCodeInterpreterCommand({
        codeInterpreterIdentifier: this.identifier,
        sessionId: this._session!.sessionId,
        name: 'writeFiles',
        arguments: {
          content: params.files.map((f) => ({
            path: f.path,
            text: f.content,
          })),
        },
      })

      const response = await this._client.send(command)

      // Returns raw content string from AWS
      return await this._parseInvokeResponse(response)
    } catch (error) {
      return `Error: ${error instanceof Error ? error.message : 'Write failed'}`
    }
  }

  /**
   * List files in the code interpreter sandbox.
   * Automatically creates a session if one doesn't exist.
   *
   * @param params - List parameters
   * @returns List result with file information or error
   *
   * @example
   * ```typescript
   * const result = await interpreter.listFiles({ path: '/tmp' })
   * ```
   */
  async listFiles(params?: ListFilesParams): Promise<string> {
    if (!this._session) {
      await this.startSession()
    }

    try {
      const command = new InvokeCodeInterpreterCommand({
        codeInterpreterIdentifier: this.identifier,
        sessionId: this._session!.sessionId,
        name: 'listFiles',
        arguments: {
          directoryPath: params?.path ?? '.',
        },
      })

      const response = await this._client.send(command)

      // Returns raw content string from AWS
      return await this._parseInvokeResponse(response)
    } catch (error) {
      return `Error: ${error instanceof Error ? error.message : 'List failed'}`
    }
  }

  /**
   * Remove files from the code interpreter sandbox.
   * Automatically creates a session if one doesn't exist.
   *
   * @param params - Remove parameters
   * @returns Remove result with removed file paths or errors
   *
   * @example
   * ```typescript
   * await interpreter.removeFiles({
   *   paths: ['temp.txt', 'cache.json']
   * })
   * ```
   */
  async removeFiles(params: RemoveFilesParams): Promise<string> {
    if (!this._session) {
      await this.startSession()
    }

    try {
      const command = new InvokeCodeInterpreterCommand({
        codeInterpreterIdentifier: this.identifier,
        sessionId: this._session!.sessionId,
        name: 'removeFiles',
        arguments: {
          paths: params.paths,
        },
      })

      const response = await this._client.send(command)

      // Returns raw content string from AWS
      return await this._parseInvokeResponse(response)
    } catch (error) {
      return `Error: ${error instanceof Error ? error.message : 'Remove failed'}`
    }
  }

  // ===========================
  // Convenience Methods
  // ===========================

  /**
   * Install Python packages in the sandbox via `pip install`.
   *
   * Convenience wrapper around {@link executeCommand}. Each package specifier is
   * validated against an allowlist pattern (ported from the Python SDK) before
   * being passed to pip, rejecting names that could inject extra shell tokens.
   * Automatically creates a session if one doesn't exist.
   *
   * @param packages - Package specifiers to install. May include version
   *   constraints (e.g. `['pandas>=2.0', 'numpy', 'scikit-learn==1.3.0']`).
   * @param options - Optional install options (e.g. `upgrade`).
   * @returns The raw command output.
   * @throws Error if `packages` is empty or any package name is invalid.
   *
   * @example
   * ```typescript
   * await interpreter.installPackages(['pandas', 'matplotlib'])
   * await interpreter.installPackages(['pandas'], { upgrade: true })
   * ```
   */
  async installPackages(packages: string[], options?: InstallPackagesOptions): Promise<string> {
    if (!packages || packages.length === 0) {
      throw new Error('At least one package name must be provided')
    }

    for (const pkg of packages) {
      if (!VALID_PACKAGE_NAME.test(pkg)) {
        throw new Error(`Invalid package name: ${pkg}`)
      }
    }

    const upgradeFlag = options?.upgrade ? '--upgrade ' : ''
    const command = `pip install ${upgradeFlag}${packages.join(' ')}`

    return this.executeCommand({ command })
  }

  /**
   * Upload a single file to the sandbox.
   *
   * Convenience wrapper around the underlying `writeFiles` operation that
   * accepts text (`string`) or binary (`Uint8Array`/`Buffer`) content and an
   * optional semantic description (stored as local metadata). Automatically
   * creates a session if one doesn't exist.
   *
   * @param path - Relative file path (e.g. `'data.csv'`). Absolute paths
   *   starting with `/` are rejected.
   * @param content - File content as text or binary.
   * @param options - Optional metadata (e.g. `description`).
   * @returns The raw write result.
   * @throws Error if `path` is absolute.
   *
   * @example
   * ```typescript
   * await interpreter.uploadFile('data.csv', 'a,b\n1,2', {
   *   description: 'CSV with columns a, b',
   * })
   * await interpreter.uploadFile('image.png', pngBytes)
   * ```
   */
  async uploadFile(path: string, content: string | Uint8Array, options?: UploadFileOptions): Promise<string> {
    return this.uploadFiles([
      {
        path,
        content,
        ...(options?.description !== undefined && { description: options.description }),
      },
    ])
  }

  /**
   * Upload multiple files to the sandbox in a single atomic operation.
   *
   * Convenience wrapper around the underlying `writeFiles` operation supporting
   * mixed text and binary content with optional per-file descriptions.
   * Automatically creates a session if one doesn't exist.
   *
   * @param files - Files to upload. Each may use text or binary content and an
   *   optional `description`.
   * @returns The raw write result.
   * @throws Error if any `path` is absolute.
   *
   * @example
   * ```typescript
   * await interpreter.uploadFiles([
   *   { path: 'data.csv', content: csv, description: 'Sales data' },
   *   { path: 'logo.png', content: pngBytes },
   * ])
   * ```
   */
  async uploadFiles(files: UploadFileSpec[]): Promise<string> {
    for (const file of files) {
      if (file.path.startsWith('/')) {
        throw new Error(
          `Path must be relative, not absolute. Got: ${file.path}. ` +
            "Use paths like 'data.csv' or 'scripts/analysis.py'."
        )
      }
    }

    if (!this._session) {
      await this.startSession()
    }

    try {
      const command = new InvokeCodeInterpreterCommand({
        codeInterpreterIdentifier: this.identifier,
        sessionId: this._session!.sessionId,
        name: 'writeFiles',
        arguments: {
          content: files.map((f) =>
            typeof f.content === 'string'
              ? { path: f.path, text: f.content }
              : { path: f.path, blob: Buffer.isBuffer(f.content) ? new Uint8Array(f.content) : f.content }
          ),
        },
      })

      const response = await this._client.send(command)

      // Record descriptions as local metadata (parity with Python SDK).
      for (const f of files) {
        if (f.description !== undefined) {
          this._fileDescriptions.set(f.path, f.description)
        }
      }

      // Returns raw content string from AWS
      return await this._parseInvokeResponse(response)
    } catch (error) {
      return `Error: ${error instanceof Error ? error.message : 'Upload failed'}`
    }
  }

  /**
   * Download a single file from the sandbox with a typed return.
   *
   * Reads the file and returns its content as a `string` for text files or a
   * `Uint8Array` for binary files. Automatically creates a session if one
   * doesn't exist.
   *
   * @param path - Path of the file to download.
   * @returns The file content (`string` for text, `Uint8Array` for binary).
   * @throws {@link FileNotFoundError} If the file does not exist or cannot be read.
   *
   * @example
   * ```typescript
   * const csv = await interpreter.downloadFile('output/results.csv')
   * const bytes = await interpreter.downloadFile('chart.png') // Uint8Array
   * ```
   */
  async downloadFile(path: string): Promise<string | Uint8Array> {
    const files = await this.downloadFiles([path])
    const content = files.get(path)
    if (content === undefined) {
      throw new FileNotFoundError(`Could not read file: ${path}`)
    }
    return content
  }

  /**
   * Download multiple files from the sandbox with typed values.
   *
   * Reads the files and returns a map from path to content, where each value is
   * a `string` for text files or a `Uint8Array` for binary files. Automatically
   * creates a session if one doesn't exist.
   *
   * @param paths - Paths of the files to download.
   * @returns A map from file path to content.
   * @throws {@link FileNotFoundError} If none of the requested files could be read.
   *
   * @example
   * ```typescript
   * const files = await interpreter.downloadFiles(['data.csv', 'chart.png'])
   * const csv = files.get('data.csv') // string
   * ```
   */
  async downloadFiles(paths: string[]): Promise<Map<string, string | Uint8Array>> {
    if (!this._session) {
      await this.startSession()
    }

    const command = new InvokeCodeInterpreterCommand({
      codeInterpreterIdentifier: this.identifier,
      sessionId: this._session!.sessionId,
      name: 'readFiles',
      arguments: {
        paths,
      },
    })

    const response = await this._client.send(command)
    const files = await this._extractResourceFiles(response)

    if (files.size === 0) {
      throw new FileNotFoundError(`Could not read file(s): ${paths.join(', ')}`)
    }

    return files
  }

  /**
   * Clear the Python execution context, resetting all variable state.
   *
   * Convenience wrapper that runs a no-op snippet with the `clearContext` flag
   * set, removing previously defined variables, imports, and functions. Only
   * affects the Python context; JavaScript/TypeScript contexts are unchanged.
   *
   * @returns The raw execution output.
   *
   * @example
   * ```typescript
   * await interpreter.executeCode({ code: 'x = 10' })
   * await interpreter.clearContext()
   * await interpreter.executeCode({ code: 'print(x)' }) // NameError
   * ```
   */
  async clearContext(): Promise<string> {
    return this.executeCode({
      code: '# Context cleared',
      language: 'python',
      clearContext: true,
    })
  }

  /**
   * Disposes the interpreter by stopping any active session.
   *
   * Enables `await using` syntax for symmetric lifecycle management.
   *
   * @example
   * ```typescript
   * await using interpreter = new CodeInterpreter({ region: 'us-west-2' })
   * await interpreter.executeCode({ code: 'print("hi")' })
   * // session stopped automatically at end of scope
   * ```
   */
  async [Symbol.asyncDispose](): Promise<void> {
    await this.stopSession()
  }

  // ===========================
  // Private Helpers
  // ===========================

  /**
   * Extract and parse the streaming response from InvokeCodeInterpreterCommand.
   * Returns the raw content string from AWS without additional formatting.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async _parseInvokeResponse(response: any): Promise<string> {
    let contentStr = ''

    // Extract content string from stream
    if (response.stream) {
      for await (const event of response.stream) {
        if (event.result?.content) {
          const content = event.result.content

          // Handle AWS structured response format
          if (Array.isArray(content)) {
            contentStr = this._extractFromContentArray(content)
          } else if (typeof content === 'string') {
            contentStr = content
          } else {
            // Fallback for unknown formats
            contentStr = JSON.stringify(content)
          }
        }
        if (event.error) {
          contentStr = event.error.message || 'Unknown error'
        }
      }
    } else if (response.result?.content) {
      const content = response.result.content

      // Handle AWS structured response format (same logic as streaming)
      if (Array.isArray(content)) {
        contentStr = this._extractFromContentArray(content)
      } else if (typeof content === 'string') {
        contentStr = content
      } else {
        contentStr = JSON.stringify(content)
      }
    }

    // Return raw content string - let the AI SDK handle formatting
    return contentStr
  }

  /**
   * Extract text from AWS content array, handling multiple content types:
   * - type: "text" - Direct text output (code execution, commands)
   * - type: "resource" - File content with nested resource object
   * - type: "resource_link" - File metadata (listFiles)
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private _extractFromContentArray(content: any[]): string {
    return content.map((item) => this._extractContentItem(item)).join('\n')
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private _extractContentItem(item: any): string {
    switch (item.type) {
      case 'text':
        return item.text
      case 'resource':
        return item.resource ? this._extractResourceContent(item.resource) : JSON.stringify(item)
      case 'resource_link': {
        const { name, description, mimeType, uri } = item
        const meta = [name, description, mimeType].filter(Boolean).join(' - ')
        return `${meta} (${uri})`
      }
      default:
        return JSON.stringify(item)
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private _extractResourceContent(resource: any): string {
    if (resource.text) {
      return resource.text
    }

    if (resource.blob) {
      const blob = resource.blob
      const base64 =
        blob instanceof Uint8Array || Buffer.isBuffer(blob) ? Buffer.from(blob).toString('base64') : String(blob)
      return JSON.stringify({
        uri: resource.uri,
        mimeType: resource.mimeType,
        blob: base64,
      })
    }

    return JSON.stringify(resource)
  }

  /**
   * Extract file resources from a readFiles response into a typed path-to-content
   * map. Text resources map to `string`; binary resources map to `Uint8Array`.
   * Handles both the streaming and direct `result.content` response shapes.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async _extractResourceFiles(response: any): Promise<Map<string, string | Uint8Array>> {
    const files = new Map<string, string | Uint8Array>()

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const collect = (content: any): void => {
      if (!Array.isArray(content)) {
        return
      }
      for (const item of content) {
        if (item?.type !== 'resource' || !item.resource) {
          continue
        }
        const resource = item.resource
        const path = typeof resource.uri === 'string' ? resource.uri.replace(/^file:\/\//, '') : ''
        if (!path) {
          continue
        }
        if (resource.text !== undefined) {
          files.set(path, resource.text)
        } else if (resource.blob !== undefined) {
          const blob = resource.blob
          files.set(path, blob instanceof Uint8Array ? blob : new Uint8Array(Buffer.from(blob)))
        }
      }
    }

    if (response.stream) {
      for await (const event of response.stream) {
        if (event.result?.content) {
          collect(event.result.content)
        }
      }
    } else if (response.result?.content) {
      collect(response.result.content)
    }

    return files
  }
}
