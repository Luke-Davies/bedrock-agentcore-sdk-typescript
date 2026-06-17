/**
 * Metadata filter builders for querying events and long-term-memory records.
 *
 * These helpers produce the exact AWS SDK filter input shapes consumed by
 * `ListEvents` (event metadata filters) and `RetrieveMemoryRecords` /
 * `ListMemoryRecords` (memory-record metadata filters), while enforcing the
 * operator/right-operand pairing rules the service expects.
 *
 * Indexed-key declaration (`IndexedKey` / `MetadataValueType`) is a
 * control-plane concern and is intentionally not ported here.
 */
import { OperatorType, MemoryRecordOperatorType } from '@aws-sdk/client-bedrock-agentcore'
import type {
  EventMetadataFilterExpression,
  LeftExpression,
  MemoryMetadataFilterExpression,
  MemoryRecordLeftExpression,
  MemoryRecordRightExpression,
  RightExpression,
} from '@aws-sdk/client-bedrock-agentcore'

// ============================================================================
// Event metadata filters
// ============================================================================

/**
 * Operator applied to an event metadata filter expression.
 *
 * Re-exported from the AWS SDK `OperatorType` enum (both value and type).
 * Supports `EQUALS_TO`, `EXISTS`, and `NOT_EXISTS`. Also exported under the
 * descriptive alias {@link EventOperatorType} (type only).
 */
export { OperatorType }

/**
 * Type alias for the supported event metadata filter operator string values
 * (`EQUALS_TO` | `EXISTS` | `NOT_EXISTS`).
 */
export type EventOperatorType = OperatorType

/**
 * Builds the left operand (`metadataKey`) of an event metadata filter.
 *
 * @param key - The metadata key to filter on.
 * @returns The SDK `LeftExpression` member.
 */
export function buildEventLeftExpression(key: string): LeftExpression {
  return { metadataKey: key }
}

/**
 * Builds the right operand of an event metadata filter from a string value.
 *
 * @param value - The string value to compare against.
 * @returns The SDK `RightExpression` member.
 */
export function buildEventRightExpression(value: string): RightExpression {
  return { metadataValue: { stringValue: value } }
}

/**
 * Builds an event metadata filter expression for use with `listEvents`.
 *
 * @param left - Left operand built with {@link buildEventLeftExpression}.
 * @param operator - Operator applied to the expression.
 * @param right - Optional right operand built with
 *   {@link buildEventRightExpression}. Omit for `EXISTS` / `NOT_EXISTS`.
 * @returns The SDK `EventMetadataFilterExpression` shape.
 *
 * @example
 * ```typescript
 * buildEventMetadataFilter(
 *   buildEventLeftExpression('location'),
 *   EventOperatorType.EQUALS_TO,
 *   buildEventRightExpression('NYC'),
 * )
 * // { left: { metadataKey: 'location' }, operator: 'EQUALS_TO',
 * //   right: { metadataValue: { stringValue: 'NYC' } } }
 * ```
 */
export function buildEventMetadataFilter(
  left: LeftExpression,
  operator: EventOperatorType,
  right?: RightExpression
): EventMetadataFilterExpression {
  const filter: EventMetadataFilterExpression = { left, operator }
  if (right !== undefined) {
    filter.right = right
  }
  return filter
}

// ============================================================================
// Memory record (LTM) metadata filters
// ============================================================================

/**
 * Operator applied to a memory-record metadata filter expression.
 *
 * Re-exported from the AWS SDK `MemoryRecordOperatorType` enum. Each operator
 * is paired with a specific right-operand value type:
 *
 * - `EQUALS_TO` - string ({@link buildMemoryRecordStringValue})
 * - `EXISTS` / `NOT_EXISTS` - no right operand
 * - `BEFORE` / `AFTER` - datetime ({@link buildMemoryRecordDateTimeValue})
 * - `CONTAINS` - string list ({@link buildMemoryRecordStringListValue})
 * - `GREATER_THAN` / `GREATER_THAN_OR_EQUALS` / `LESS_THAN` /
 *   `LESS_THAN_OR_EQUALS` - number ({@link buildMemoryRecordNumberValue})
 */
export { MemoryRecordOperatorType }

/**
 * Builds the left operand (`metadataKey`) of a memory-record metadata filter.
 *
 * @param key - The metadata key to filter on.
 * @returns The SDK `MemoryRecordLeftExpression` member.
 */
export function buildMemoryRecordLeftExpression(key: string): MemoryRecordLeftExpression {
  return { metadataKey: key }
}

/**
 * Builds a memory-record filter right operand with a string value.
 *
 * @param value - The string value to compare against.
 * @returns The SDK `MemoryRecordRightExpression` member.
 */
export function buildMemoryRecordStringValue(value: string): MemoryRecordRightExpression {
  return { metadataValue: { stringValue: value } }
}

/**
 * Builds a memory-record filter right operand with a numeric value.
 *
 * @param value - The numeric value to compare against.
 * @returns The SDK `MemoryRecordRightExpression` member.
 */
export function buildMemoryRecordNumberValue(value: number): MemoryRecordRightExpression {
  return { metadataValue: { numberValue: value } }
}

/**
 * Builds a memory-record filter right operand with a datetime value.
 *
 * @param value - The `Date` to compare against (serialized as ISO 8601 UTC).
 * @returns The SDK `MemoryRecordRightExpression` member.
 */
export function buildMemoryRecordDateTimeValue(value: Date): MemoryRecordRightExpression {
  return { metadataValue: { dateTimeValue: value } }
}

/**
 * Builds a memory-record filter right operand with a string-list value.
 *
 * @param value - The list of string values to compare against.
 * @returns The SDK `MemoryRecordRightExpression` member.
 */
export function buildMemoryRecordStringListValue(value: string[]): MemoryRecordRightExpression {
  return { metadataValue: { stringListValue: value } }
}

/**
 * Builds a memory-record metadata filter expression for use with
 * `searchLongTermMemories` / `listLongTermMemoryRecords`.
 *
 * Enforces the service's operator/right-operand pairing rule: the existence
 * operators (`EXISTS` / `NOT_EXISTS`) must NOT receive a right operand, while
 * every other operator requires one.
 *
 * @param left - Left operand built with {@link buildMemoryRecordLeftExpression}.
 * @param operator - Comparison operator.
 * @param right - Right operand built with one of the `buildMemoryRecord*Value`
 *   helpers. Required for all operators except `EXISTS` / `NOT_EXISTS`.
 * @returns The SDK `MemoryMetadataFilterExpression` shape.
 * @throws Error if a right operand is supplied with `EXISTS` / `NOT_EXISTS`,
 *   or if it is missing for any other operator.
 *
 * @example
 * ```typescript
 * buildMemoryMetadataFilter(
 *   buildMemoryRecordLeftExpression('priority'),
 *   MemoryRecordOperatorType.GREATER_THAN,
 *   buildMemoryRecordNumberValue(3),
 * )
 * // { left: { metadataKey: 'priority' }, operator: 'GREATER_THAN',
 * //   right: { metadataValue: { numberValue: 3 } } }
 * ```
 */
export function buildMemoryMetadataFilter(
  left: MemoryRecordLeftExpression,
  operator: MemoryRecordOperatorType,
  right?: MemoryRecordRightExpression
): MemoryMetadataFilterExpression {
  const isExistenceOp = operator === MemoryRecordOperatorType.EXISTS || operator === MemoryRecordOperatorType.NOT_EXISTS

  if (isExistenceOp && right !== undefined) {
    throw new Error(`${operator} does not accept a right operand; the service rejects this combination.`)
  }
  if (!isExistenceOp && right === undefined) {
    throw new Error(`${operator} requires a right operand.`)
  }

  const filter: MemoryMetadataFilterExpression = { left, operator }
  if (right !== undefined) {
    filter.right = right
  }
  return filter
}
