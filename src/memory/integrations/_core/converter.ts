/**
 * Framework-agnostic message / event-payload conversion shared by the
 * AgentCore Memory integrations.
 *
 * Mirrors the concepts in the Python SDK's
 * `memory/integrations/strands/{bedrock_converter,converters/protocol}.py`:
 * a conversational payload is used while its serialized text stays under
 * {@link CONVERSATIONAL_MAX_SIZE}; otherwise the message falls back to a JSON
 * blob payload. The reverse direction (events to messages) ignores non-message
 * blobs.
 *
 * The core operates on the framework-neutral {@link MemoryMessage}. LangChain
 * `BaseMessage` mapping lives in `converter.langchain.ts` so the core carries
 * no hard dependency on `@langchain/core`.
 */
import type { Event, InputMessage, MessageRole } from '../../types.js'

/**
 * Maximum size (in characters) of a conversational event payload's text. Beyond
 * this, the converter falls back to a JSON blob payload.
 *
 * Mirrors the Python SDK's `CONVERSATIONAL_MAX_SIZE`. Ref:
 * https://docs.aws.amazon.com/cli/latest/reference/bedrock-agentcore/create-event.html
 */
export const CONVERSATIONAL_MAX_SIZE = 100_000

/**
 * A framework-neutral conversational message: a normalized role plus text.
 *
 * Adapters (e.g. LangChain) convert their native message types into this shape
 * before handing them to a {@link MemoryConverter}.
 */
export interface MemoryMessage {
  /** The normalized role of the message sender. */
  role: MessageRole
  /** The message text. */
  text: string
}

/**
 * Normalizes an arbitrary role string to one of the AgentCore
 * {@link MessageRole} values, upper-casing and mapping common synonyms.
 *
 * - `user` / `human` becomes `USER`
 * - `assistant` / `ai` becomes `ASSISTANT`
 * - `tool` / `function` becomes `TOOL`
 * - anything else becomes `OTHER`
 *
 * @param role - The raw role string (any casing).
 * @returns The normalized {@link MessageRole}.
 */
export function normalizeRole(role: string): MessageRole {
  switch (role.trim().toUpperCase()) {
    case 'USER':
    case 'HUMAN':
      return 'USER'
    case 'ASSISTANT':
    case 'AI':
      return 'ASSISTANT'
    case 'TOOL':
    case 'FUNCTION':
      return 'TOOL'
    default:
      return 'OTHER'
  }
}

/**
 * Determines whether a message's text exceeds the conversational payload size
 * limit and must therefore use a blob payload.
 *
 * @param message - The message to test.
 * @returns `true` if the message's text length is at or above
 *   {@link CONVERSATIONAL_MAX_SIZE}.
 */
export function exceedsConversationalLimit(message: MemoryMessage): boolean {
  return message.text.length >= CONVERSATIONAL_MAX_SIZE
}

/**
 * Converts framework-neutral {@link MemoryMessage}s to and from AgentCore event
 * payloads.
 *
 * Mirrors the Python SDK's `MemoryConverter` protocol. Implementations decide
 * how a message becomes one or more {@link InputMessage} payload entries and how
 * stored {@link Event}s are turned back into messages.
 */
export interface MemoryConverter {
  /**
   * Converts a single message to the {@link InputMessage} payload entries used
   * by `MemorySessionManager.addTurns`.
   */
  messageToPayload(message: MemoryMessage): InputMessage[]
  /**
   * Converts stored events back into messages, ignoring non-message blobs.
   */
  eventsToMessages(events: Event[]): MemoryMessage[]
  /**
   * Reports whether a message exceeds the conversational payload size limit.
   */
  exceedsConversationalLimit(message: MemoryMessage): boolean
}

/**
 * Shape of the JSON blob a message falls back to when its conversational text
 * exceeds {@link CONVERSATIONAL_MAX_SIZE}. Tagged so the reverse conversion can
 * recognize converter-produced blobs and ignore unrelated ones.
 *
 * @internal
 */
interface MessageBlob {
  /** Discriminant identifying a converter-produced message blob. */
  __agentCoreMessage: true
  /** The normalized role of the message sender. */
  role: MessageRole
  /** The (large) message text. */
  text: string
}

/** Narrows an unknown value to a {@link MessageBlob}. */
function _isMessageBlob(value: unknown): value is MessageBlob {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<string, unknown>)['__agentCoreMessage'] === true &&
    typeof (value as Record<string, unknown>)['role'] === 'string' &&
    typeof (value as Record<string, unknown>)['text'] === 'string'
  )
}

/**
 * Default {@link MemoryConverter} implementation.
 *
 * A message becomes a single conversational payload entry unless its text
 * reaches {@link CONVERSATIONAL_MAX_SIZE}, in which case it becomes a tagged
 * JSON blob entry. The reverse direction reads conversational entries directly
 * and parses only converter-produced blobs (other blobs are ignored).
 */
export class DefaultMemoryConverter implements MemoryConverter {
  /** {@inheritDoc MemoryConverter.exceedsConversationalLimit} */
  exceedsConversationalLimit(message: MemoryMessage): boolean {
    return exceedsConversationalLimit(message)
  }

  /** {@inheritDoc MemoryConverter.messageToPayload} */
  messageToPayload(message: MemoryMessage): InputMessage[] {
    if (this.exceedsConversationalLimit(message)) {
      const blob: MessageBlob = {
        __agentCoreMessage: true,
        role: message.role,
        text: message.text,
      }
      return [{ type: 'blob', data: JSON.stringify(blob) }]
    }
    return [{ type: 'conversational', text: message.text, role: message.role }]
  }

  /** {@inheritDoc MemoryConverter.eventsToMessages} */
  eventsToMessages(events: Event[]): MemoryMessage[] {
    const messages: MemoryMessage[] = []
    for (const event of events) {
      for (const payloadItem of event.payload ?? []) {
        if (payloadItem.conversational) {
          const text = payloadItem.conversational.content?.text
          const role = payloadItem.conversational.role
          if (text !== undefined && role !== undefined) {
            messages.push({ role, text })
          }
        } else if (payloadItem.blob !== undefined) {
          const parsed = this._parseBlob(payloadItem.blob)
          if (parsed) {
            messages.push(parsed)
          }
        }
      }
    }
    return messages
  }

  /**
   * Parses a blob payload back into a {@link MemoryMessage}, returning
   * `undefined` for blobs this converter did not produce.
   *
   * @internal
   */
  private _parseBlob(blob: unknown): MemoryMessage | undefined {
    let value: unknown = blob
    if (typeof blob === 'string') {
      try {
        value = JSON.parse(blob)
      } catch {
        return undefined
      }
    }
    if (_isMessageBlob(value)) {
      return { role: value.role, text: value.text }
    }
    return undefined
  }
}
