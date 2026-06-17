import { describe, it, expect } from 'vitest'
import {
  OperatorType,
  buildEventLeftExpression,
  buildEventRightExpression,
  buildEventMetadataFilter,
  MemoryRecordOperatorType,
  buildMemoryRecordLeftExpression,
  buildMemoryRecordStringValue,
  buildMemoryRecordNumberValue,
  buildMemoryRecordDateTimeValue,
  buildMemoryRecordStringListValue,
  buildMemoryMetadataFilter,
} from '../filters.js'

describe('event metadata filters', () => {
  it('builds a left expression', () => {
    expect(buildEventLeftExpression('location')).toEqual({ metadataKey: 'location' })
  })

  it('builds a string right expression', () => {
    expect(buildEventRightExpression('NYC')).toEqual({ metadataValue: { stringValue: 'NYC' } })
  })

  it('builds an EQUALS_TO filter with left/operator/right', () => {
    const filter = buildEventMetadataFilter(
      buildEventLeftExpression('location'),
      OperatorType.EQUALS_TO,
      buildEventRightExpression('NYC')
    )
    expect(filter).toEqual({
      left: { metadataKey: 'location' },
      operator: 'EQUALS_TO',
      right: { metadataValue: { stringValue: 'NYC' } },
    })
  })

  it('builds an EXISTS filter without a right operand', () => {
    const filter = buildEventMetadataFilter(buildEventLeftExpression('location'), OperatorType.EXISTS)
    expect(filter).toEqual({ left: { metadataKey: 'location' }, operator: 'EXISTS' })
    expect('right' in filter).toBe(false)
  })

  it('builds a NOT_EXISTS filter without a right operand', () => {
    const filter = buildEventMetadataFilter(buildEventLeftExpression('location'), OperatorType.NOT_EXISTS)
    expect(filter).toEqual({ left: { metadataKey: 'location' }, operator: 'NOT_EXISTS' })
  })
})

describe('memory record left/right builders', () => {
  it('builds a left expression', () => {
    expect(buildMemoryRecordLeftExpression('priority')).toEqual({ metadataKey: 'priority' })
  })

  it('builds a string value', () => {
    expect(buildMemoryRecordStringValue('high')).toEqual({ metadataValue: { stringValue: 'high' } })
  })

  it('builds a number value', () => {
    expect(buildMemoryRecordNumberValue(3)).toEqual({ metadataValue: { numberValue: 3 } })
  })

  it('builds a datetime value', () => {
    const d = new Date('2024-01-01T00:00:00Z')
    expect(buildMemoryRecordDateTimeValue(d)).toEqual({ metadataValue: { dateTimeValue: d } })
  })

  it('builds a string list value', () => {
    expect(buildMemoryRecordStringListValue(['a', 'b'])).toEqual({
      metadataValue: { stringListValue: ['a', 'b'] },
    })
  })
})

describe('buildMemoryMetadataFilter', () => {
  it('builds EQUALS_TO with a string value', () => {
    const filter = buildMemoryMetadataFilter(
      buildMemoryRecordLeftExpression('priority'),
      MemoryRecordOperatorType.EQUALS_TO,
      buildMemoryRecordStringValue('high')
    )
    expect(filter).toEqual({
      left: { metadataKey: 'priority' },
      operator: 'EQUALS_TO',
      right: { metadataValue: { stringValue: 'high' } },
    })
  })

  it('builds GREATER_THAN with a number value', () => {
    const filter = buildMemoryMetadataFilter(
      buildMemoryRecordLeftExpression('priority'),
      MemoryRecordOperatorType.GREATER_THAN,
      buildMemoryRecordNumberValue(3)
    )
    expect(filter).toEqual({
      left: { metadataKey: 'priority' },
      operator: 'GREATER_THAN',
      right: { metadataValue: { numberValue: 3 } },
    })
  })

  it.each([
    MemoryRecordOperatorType.GREATER_THAN_OR_EQUALS,
    MemoryRecordOperatorType.LESS_THAN,
    MemoryRecordOperatorType.LESS_THAN_OR_EQUALS,
  ])('builds %s with a number value', (operator) => {
    const filter = buildMemoryMetadataFilter(
      buildMemoryRecordLeftExpression('priority'),
      operator,
      buildMemoryRecordNumberValue(5)
    )
    expect(filter.operator).toBe(operator)
    expect(filter.right).toEqual({ metadataValue: { numberValue: 5 } })
  })

  it.each([MemoryRecordOperatorType.BEFORE, MemoryRecordOperatorType.AFTER])(
    'builds %s with a datetime value',
    (operator) => {
      const d = new Date('2024-06-01T12:00:00Z')
      const filter = buildMemoryMetadataFilter(
        buildMemoryRecordLeftExpression('createdAt'),
        operator,
        buildMemoryRecordDateTimeValue(d)
      )
      expect(filter.operator).toBe(operator)
      expect(filter.right).toEqual({ metadataValue: { dateTimeValue: d } })
    }
  )

  it('builds CONTAINS with a string list value', () => {
    const filter = buildMemoryMetadataFilter(
      buildMemoryRecordLeftExpression('tags'),
      MemoryRecordOperatorType.CONTAINS,
      buildMemoryRecordStringListValue(['urgent', 'vip'])
    )
    expect(filter).toEqual({
      left: { metadataKey: 'tags' },
      operator: 'CONTAINS',
      right: { metadataValue: { stringListValue: ['urgent', 'vip'] } },
    })
  })

  it('builds EXISTS without a right operand', () => {
    const filter = buildMemoryMetadataFilter(
      buildMemoryRecordLeftExpression('priority'),
      MemoryRecordOperatorType.EXISTS
    )
    expect(filter).toEqual({ left: { metadataKey: 'priority' }, operator: 'EXISTS' })
    expect('right' in filter).toBe(false)
  })

  it('builds NOT_EXISTS without a right operand', () => {
    const filter = buildMemoryMetadataFilter(
      buildMemoryRecordLeftExpression('priority'),
      MemoryRecordOperatorType.NOT_EXISTS
    )
    expect(filter).toEqual({ left: { metadataKey: 'priority' }, operator: 'NOT_EXISTS' })
  })

  it.each([MemoryRecordOperatorType.EXISTS, MemoryRecordOperatorType.NOT_EXISTS])(
    'rejects a right operand for %s',
    (operator) => {
      expect(() =>
        buildMemoryMetadataFilter(
          buildMemoryRecordLeftExpression('priority'),
          operator,
          buildMemoryRecordStringValue('high')
        )
      ).toThrow(/does not accept a right operand/)
    }
  )

  it.each([
    MemoryRecordOperatorType.EQUALS_TO,
    MemoryRecordOperatorType.BEFORE,
    MemoryRecordOperatorType.AFTER,
    MemoryRecordOperatorType.CONTAINS,
    MemoryRecordOperatorType.GREATER_THAN,
    MemoryRecordOperatorType.GREATER_THAN_OR_EQUALS,
    MemoryRecordOperatorType.LESS_THAN,
    MemoryRecordOperatorType.LESS_THAN_OR_EQUALS,
  ])('requires a right operand for %s', (operator) => {
    expect(() => buildMemoryMetadataFilter(buildMemoryRecordLeftExpression('priority'), operator)).toThrow(
      /requires a right operand/
    )
  })
})
