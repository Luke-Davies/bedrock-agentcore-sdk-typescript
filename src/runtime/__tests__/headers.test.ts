import { describe, it, expect } from 'vitest'
import { isForwardableHeader, RESTRICTED_HEADERS } from '../headers.js'

describe('headers', () => {
  describe('RESTRICTED_HEADERS', () => {
    it('contains the full ported allowlist (108 lowercased entries)', () => {
      expect(RESTRICTED_HEADERS.size).toBe(108)
    })

    it('stores all entries lowercased', () => {
      for (const header of RESTRICTED_HEADERS) {
        expect(header).toBe(header.toLowerCase())
      }
    })

    it('includes HTTP/2 pseudo-headers and WebSocket Sec-* headers', () => {
      expect(RESTRICTED_HEADERS.has(':method')).toBe(true)
      expect(RESTRICTED_HEADERS.has(':path')).toBe(true)
      expect(RESTRICTED_HEADERS.has(':authority')).toBe(true)
      expect(RESTRICTED_HEADERS.has('sec-websocket-key')).toBe(true)
      expect(RESTRICTED_HEADERS.has('sec-websocket-protocol')).toBe(true)
    })
  })

  describe('isForwardableHeader', () => {
    it('forwards authorization', () => {
      expect(isForwardableHeader('authorization')).toBe(true)
      expect(isForwardableHeader('Authorization')).toBe(true)
    })

    it('forwards the custom-* prefix', () => {
      expect(isForwardableHeader('X-Amzn-Bedrock-AgentCore-Runtime-Custom-Foo')).toBe(true)
      expect(isForwardableHeader('x-amzn-bedrock-agentcore-runtime-custom-bar')).toBe(true)
    })

    it('forwards arbitrary application headers', () => {
      expect(isForwardableHeader('x-tenant-id')).toBe(true)
      expect(isForwardableHeader('X-Tenant-Id')).toBe(true)
      expect(isForwardableHeader('x-my-app-header')).toBe(true)
    })

    it('drops restricted headers', () => {
      expect(isForwardableHeader('content-type')).toBe(false)
      expect(isForwardableHeader('Content-Type')).toBe(false)
      expect(isForwardableHeader('host')).toBe(false)
      expect(isForwardableHeader('cookie')).toBe(false)
      expect(isForwardableHeader('user-agent')).toBe(false)
      expect(isForwardableHeader(':method')).toBe(false)
    })

    it('drops x-amz-* signing headers', () => {
      expect(isForwardableHeader('x-amz-date')).toBe(false)
      expect(isForwardableHeader('X-Amz-Security-Token')).toBe(false)
    })

    it('drops x-amzn-* headers except the custom-* prefix', () => {
      expect(isForwardableHeader('x-amzn-trace-id')).toBe(false)
      expect(isForwardableHeader('X-Amzn-RequestId')).toBe(false)
      expect(isForwardableHeader('x-amzn-bedrock-agentcore-runtime-session-id')).toBe(false)
    })
  })
})
