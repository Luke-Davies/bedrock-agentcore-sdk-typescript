import { describe, it, expect } from 'vitest'
import { buildNamespaceParams, resolveNamespacePrefixDeprecation } from '../namespace.js'

describe('buildNamespaceParams', () => {
  it('returns { namespace } for an exact-match namespace', () => {
    expect(buildNamespaceParams('support/facts/123/')).toEqual({ namespace: 'support/facts/123/' })
  })

  it('returns { namespacePath } for a hierarchical path', () => {
    expect(buildNamespaceParams(undefined, 'support/facts/')).toEqual({ namespacePath: 'support/facts/' })
  })

  it('throws when both namespace and namespacePath are provided', () => {
    expect(() => buildNamespaceParams('a', 'b')).toThrow(/mutually exclusive/)
  })

  it('throws when neither is provided', () => {
    expect(() => buildNamespaceParams()).toThrow(/At least one/)
  })

  it('rejects a wildcard in namespace', () => {
    expect(() => buildNamespaceParams('support/*/123')).toThrow(/Wildcards/)
  })

  it('rejects a wildcard in namespacePath', () => {
    expect(() => buildNamespaceParams(undefined, 'support/*')).toThrow(/Wildcards/)
  })

  it('accepts an empty-string namespace (no wildcard, present)', () => {
    expect(buildNamespaceParams('')).toEqual({ namespace: '' })
  })
})

describe('resolveNamespacePrefixDeprecation', () => {
  it('prefers namespace when provided', () => {
    expect(resolveNamespacePrefixDeprecation(undefined, 'ns')).toBe('ns')
  })

  it('falls back to the deprecated namespacePrefix', () => {
    expect(resolveNamespacePrefixDeprecation('prefix-ns')).toBe('prefix-ns')
  })

  it('returns undefined when neither is provided', () => {
    expect(resolveNamespacePrefixDeprecation()).toBeUndefined()
  })

  it('throws when both namespacePrefix and namespace are provided', () => {
    expect(() => resolveNamespacePrefixDeprecation('prefix', 'ns')).toThrow(/mutually exclusive/)
  })
})
