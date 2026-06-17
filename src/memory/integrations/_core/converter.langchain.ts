/**
 * LangChain `BaseMessage` mapping to and from {@link MemoryMessage}.
 *
 * Kept separate from the framework-neutral converter so the core carries no
 * hard dependency on `@langchain/core` (an optional peer). Importing this
 * module requires `@langchain/core` to be installed.
 *
 * Role mapping mirrors the Python integrations: `HumanMessage` becomes `USER`,
 * `AIMessage` becomes `ASSISTANT`, `ToolMessage` becomes `TOOL`, and everything
 * else becomes `OTHER`.
 */
import { isAIMessage, isHumanMessage, isToolMessage } from '@langchain/core/messages'
import type { BaseMessage } from '@langchain/core/messages'
import type { MessageRole } from '../../types.js'
import type { MemoryMessage } from './converter.js'

/**
 * Maps a LangChain {@link BaseMessage} type to an AgentCore {@link MessageRole}.
 *
 * @param message - The LangChain message.
 * @returns `USER` for human messages, `ASSISTANT` for AI messages, `TOOL` for
 *   tool messages, and `OTHER` for any other message type (e.g. system).
 */
export function langChainMessageRole(message: BaseMessage): MessageRole {
  if (isHumanMessage(message)) {
    return 'USER'
  }
  if (isAIMessage(message)) {
    return 'ASSISTANT'
  }
  if (isToolMessage(message)) {
    return 'TOOL'
  }
  return 'OTHER'
}

/**
 * Converts a LangChain {@link BaseMessage} into a framework-neutral
 * {@link MemoryMessage}, using the message's `.text` accessor for the content.
 *
 * @param message - The LangChain message.
 * @returns The corresponding {@link MemoryMessage}.
 */
export function fromLangChainMessage(message: BaseMessage): MemoryMessage {
  return {
    role: langChainMessageRole(message),
    text: message.text,
  }
}
