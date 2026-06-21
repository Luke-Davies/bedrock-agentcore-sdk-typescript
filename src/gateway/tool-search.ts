import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type {
  DeriveIntentOptions,
  GatewayToolDefinition,
  IntentMessage,
  IntentMessageContentBlock,
  SearchToolsOptions,
} from './types.js'

/** The built-in AgentCore Gateway semantic tool-search tool name. */
export const GATEWAY_SEARCH_TOOL_NAME = 'x_amz_bedrock_agentcore_search'

/** Default empty input schema applied when a tool definition omits one. */
const DEFAULT_INPUT_SCHEMA: Record<string, unknown> = { type: 'object', properties: {} }

/** Default number of trailing user messages used to derive an intent query. */
const DEFAULT_WINDOW_SIZE = 5

/**
 * Narrows an unknown value to a non-null record.
 *
 * @param value - The value to test.
 * @returns `true` if `value` is a non-null, non-array object.
 *
 * @internal
 */
function _isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Converts a single raw tool definition into a {@link GatewayToolDefinition},
 * or returns `undefined` when it lacks a usable `name`.
 *
 * @param def - The raw tool definition from the search result.
 * @returns A normalized tool definition, or `undefined` to skip it.
 *
 * @internal
 */
function _toToolDefinition(def: unknown): GatewayToolDefinition | undefined {
  if (!_isRecord(def) || typeof def['name'] !== 'string') {
    return undefined
  }
  const description = typeof def['description'] === 'string' ? def['description'] : ''
  const inputSchema = _isRecord(def['inputSchema']) ? def['inputSchema'] : DEFAULT_INPUT_SCHEMA
  return { name: def['name'], description, inputSchema }
}

/**
 * Extracts the raw array of tool definitions from a gateway search result.
 *
 * Resolution order mirrors the Python SDK's gateway tool-search result parsing:
 * 1. Prefer `result.structuredContent.tools` when it is an array.
 * 2. Otherwise iterate `result.content` blocks, `JSON.parse` each block's
 *    `text`, and use the first parsed object that has a `tools` array.
 *
 * @param result - The raw `callTool` result (untyped).
 * @returns The raw tool-definition array, possibly empty.
 *
 * @internal
 */
function _extractToolDefs(result: unknown): unknown[] {
  if (!_isRecord(result)) {
    return []
  }

  const structured = result['structuredContent']
  if (_isRecord(structured) && Array.isArray(structured['tools'])) {
    return structured['tools']
  }

  const content = result['content']
  if (Array.isArray(content)) {
    for (const block of content) {
      if (!_isRecord(block) || typeof block['text'] !== 'string') {
        continue
      }
      try {
        const parsed: unknown = JSON.parse(block['text'])
        if (_isRecord(parsed) && Array.isArray(parsed['tools'])) {
          return parsed['tools']
        }
      } catch {
        continue
      }
    }
  }

  return []
}

/**
 * Performs a semantic tool search against an AgentCore Gateway via its built-in
 * `x_amz_bedrock_agentcore_search` MCP tool and returns the matching tool
 * definitions.
 *
 * Robust to missing or empty results: any absent/malformed response yields an
 * empty array rather than throwing.
 *
 * @param client - A connected MCP {@link Client} (see `createGatewayMcpClient`).
 * @param query - The natural-language search query (intent).
 * @param options - Optional search options.
 * @returns The matching gateway tool definitions, possibly empty.
 *
 * @example
 * ```typescript
 * const tools = await searchTools(client, 'send a payment to a vendor')
 * for (const tool of tools) {
 *   console.log(tool.name, tool.description)
 * }
 * ```
 */
export async function searchTools(
  client: Client,
  query: string,
  options?: SearchToolsOptions
): Promise<GatewayToolDefinition[]> {
  const result = await client.callTool(
    { name: GATEWAY_SEARCH_TOOL_NAME, arguments: { query } },
    undefined,
    options?.timeoutMs !== undefined ? { timeout: options.timeoutMs } : undefined
  )

  const defs = _extractToolDefs(result)
  const tools: GatewayToolDefinition[] = []
  for (const def of defs) {
    const tool = _toToolDefinition(def)
    if (tool) {
      tools.push(tool)
    }
  }
  return tools
}

/**
 * Extracts the textual content of a single message.
 *
 * Handles a plain string `content`, or an array of content blocks from which
 * `text` (or `type: 'text'`) blocks are concatenated. Other shapes yield an
 * empty string.
 *
 * @param content - The message content.
 * @returns The extracted text, trimmed of surrounding whitespace.
 *
 * @internal
 */
function _extractMessageText(content: IntentMessage['content']): string {
  if (typeof content === 'string') {
    return content.trim()
  }
  if (Array.isArray(content)) {
    return content
      .map((block: IntentMessageContentBlock) => (typeof block?.text === 'string' ? block.text : ''))
      .filter((text) => text.length > 0)
      .join(' ')
      .trim()
  }
  return ''
}

/**
 * Derives a search query (intent) from the trailing user messages of a
 * conversation, WITHOUT any LLM call.
 *
 * Only `role: 'user'` messages are considered, deliberately preserving the
 * PII-safe, user-only filtering used by the Python SDK's tool-search intent
 * derivation: assistant and system/tool messages are never included. The text of the last
 * {@link DeriveIntentOptions.windowSize | windowSize} user messages is
 * concatenated (oldest to newest) into a single query string.
 *
 * This is a lightweight default. LangGraph and other framework users typically
 * derive the search query in-graph (e.g. from a dedicated planning node) and
 * call {@link searchTools} directly with that query.
 *
 * @param messages - The conversation messages, in chronological order.
 * @param options - Optional derivation options.
 * @returns The derived query string, or an empty string when there are no
 *   user messages with text.
 *
 * @example
 * ```typescript
 * const query = deriveIntentFromMessages(messages, { windowSize: 3 })
 * if (query) {
 *   const tools = await searchTools(client, query)
 * }
 * ```
 */
export function deriveIntentFromMessages(messages: IntentMessage[], options?: DeriveIntentOptions): string {
  const windowSize = options?.windowSize ?? DEFAULT_WINDOW_SIZE
  if (!Array.isArray(messages) || messages.length === 0 || windowSize <= 0) {
    return ''
  }

  const userTexts: string[] = []
  for (const message of messages) {
    if (message?.role !== 'user') {
      continue
    }
    const text = _extractMessageText(message.content)
    if (text.length > 0) {
      userTexts.push(text)
    }
  }

  return userTexts.slice(-windowSize).join(' ').trim()
}
