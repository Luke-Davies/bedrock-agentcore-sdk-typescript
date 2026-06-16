import { describe, it, expect } from 'vitest'
import { parseBaggageHeader } from '../baggage.js'

describe('parseBaggageHeader', () => {
  it('returns an empty map when header is undefined', () => {
    expect(parseBaggageHeader(undefined).size).toBe(0)
  })

  it('parses a single key=value entry', () => {
    const result = parseBaggageHeader('key1=value1')
    expect(result.get('key1')).toBe('value1')
    expect(result.size).toBe(1)
  })

  it('parses multiple comma-separated entries', () => {
    const result = parseBaggageHeader('key1=value1,key2=value2,key3=value3')
    expect(result.get('key1')).toBe('value1')
    expect(result.get('key2')).toBe('value2')
    expect(result.get('key3')).toBe('value3')
  })

  it('trims surrounding whitespace on keys and values', () => {
    const result = parseBaggageHeader(' key1 = value1 , key2 = value2 ')
    expect(result.get('key1')).toBe('value1')
    expect(result.get('key2')).toBe('value2')
  })

  it('percent-decodes values', () => {
    const result = parseBaggageHeader('serverNode=DF%2028,isProduction=true')
    expect(result.get('serverNode')).toBe('DF 28')
    expect(result.get('isProduction')).toBe('true')
  })

  it('does not percent-decode keys (W3C baggage keys are tokens; parity with Python)', () => {
    // The key is kept raw — a percent-encoded key is not normalized.
    const result = parseBaggageHeader('a%2Db=value')
    expect(result.get('a%2Db')).toBe('value')
    expect(result.has('a-b')).toBe(false)
  })

  it('strips per-entry properties (the ;property suffix)', () => {
    const result = parseBaggageHeader('key1=value1;metadata=foo,key2=value2;prop')
    expect(result.get('key1')).toBe('value1')
    expect(result.get('key2')).toBe('value2')
  })

  it('skips malformed entries (no =), empty keys, and empty values', () => {
    const result = parseBaggageHeader('noequals,=emptykey,emptyvalue=,good=ok, ,')
    expect(result.has('noequals')).toBe(false)
    expect(result.has('emptyvalue')).toBe(false)
    expect(result.get('good')).toBe('ok')
    expect(result.size).toBe(1)
  })

  it('processes a multi-value header (array), first value wins per key', () => {
    const result = parseBaggageHeader(['key1=first', 'key2=second', 'key1=ignored'])
    expect(result.get('key1')).toBe('first')
    expect(result.get('key2')).toBe('second')
  })

  it('keeps the first value when a key repeats within one header', () => {
    const result = parseBaggageHeader('dup=first,dup=second')
    expect(result.get('dup')).toBe('first')
  })
})
