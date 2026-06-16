import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { getDataPlaneEndpoint, getControlPlaneEndpoint, validateRegion, InvalidRegionError } from '../endpoints.js'

describe('getDataPlaneEndpoint', () => {
  const ENDPOINT_OVERRIDE_ENV = 'BEDROCK_AGENTCORE_DATA_PLANE_ENDPOINT'
  const ENDPOINT_OVERRIDE_ENV_ALIAS = 'BEDROCK_AGENTCORE_DP_ENDPOINT'
  let originalEnvValue: string | undefined
  let originalAliasValue: string | undefined

  beforeEach(() => {
    // Save original env values
    originalEnvValue = process.env[ENDPOINT_OVERRIDE_ENV]
    originalAliasValue = process.env[ENDPOINT_OVERRIDE_ENV_ALIAS]
  })

  afterEach(() => {
    // Restore original env values
    if (originalEnvValue !== undefined) {
      process.env[ENDPOINT_OVERRIDE_ENV] = originalEnvValue
    } else {
      delete process.env[ENDPOINT_OVERRIDE_ENV]
    }
    if (originalAliasValue !== undefined) {
      process.env[ENDPOINT_OVERRIDE_ENV_ALIAS] = originalAliasValue
    } else {
      delete process.env[ENDPOINT_OVERRIDE_ENV_ALIAS]
    }
  })

  describe('when called with valid region', () => {
    it('returns standard AWS endpoint for us-west-2', () => {
      const endpoint = getDataPlaneEndpoint('us-west-2')
      expect(endpoint).toBe('https://bedrock-agentcore.us-west-2.amazonaws.com')
    })

    it('returns standard AWS endpoint for us-east-1', () => {
      const endpoint = getDataPlaneEndpoint('us-east-1')
      expect(endpoint).toBe('https://bedrock-agentcore.us-east-1.amazonaws.com')
    })

    it('returns standard AWS endpoint for eu-west-1', () => {
      const endpoint = getDataPlaneEndpoint('eu-west-1')
      expect(endpoint).toBe('https://bedrock-agentcore.eu-west-1.amazonaws.com')
    })

    it('returns standard AWS endpoint for ap-southeast-1', () => {
      const endpoint = getDataPlaneEndpoint('ap-southeast-1')
      expect(endpoint).toBe('https://bedrock-agentcore.ap-southeast-1.amazonaws.com')
    })
  })

  describe('when called with empty or invalid region', () => {
    it('throws error for empty string', () => {
      expect(() => getDataPlaneEndpoint('')).toThrow('Region cannot be empty')
    })

    it('throws error for whitespace-only string', () => {
      expect(() => getDataPlaneEndpoint('   ')).toThrow('Region cannot be empty')
    })

    it('throws error for tab-only string', () => {
      expect(() => getDataPlaneEndpoint('\t')).toThrow('Region cannot be empty')
    })

    it('throws error for newline-only string', () => {
      expect(() => getDataPlaneEndpoint('\n')).toThrow('Region cannot be empty')
    })
  })

  describe('when environment variable override is set', () => {
    it('returns override endpoint instead of standard endpoint', () => {
      process.env[ENDPOINT_OVERRIDE_ENV] = 'https://custom-endpoint.example.com'
      const endpoint = getDataPlaneEndpoint('us-west-2')
      expect(endpoint).toBe('https://custom-endpoint.example.com')
    })

    it('returns override endpoint for any region', () => {
      process.env[ENDPOINT_OVERRIDE_ENV] = 'https://override.test.com'
      expect(getDataPlaneEndpoint('us-east-1')).toBe('https://override.test.com')
      expect(getDataPlaneEndpoint('eu-west-1')).toBe('https://override.test.com')
      expect(getDataPlaneEndpoint('ap-southeast-1')).toBe('https://override.test.com')
    })

    it('returns override endpoint with custom port', () => {
      process.env[ENDPOINT_OVERRIDE_ENV] = 'https://localhost:8080'
      const endpoint = getDataPlaneEndpoint('us-west-2')
      expect(endpoint).toBe('https://localhost:8080')
    })

    it('returns override endpoint with path', () => {
      process.env[ENDPOINT_OVERRIDE_ENV] = 'https://api.example.com/bedrock'
      const endpoint = getDataPlaneEndpoint('us-west-2')
      expect(endpoint).toBe('https://api.example.com/bedrock')
    })

    it('falls back to standard endpoint when override is empty string', () => {
      process.env[ENDPOINT_OVERRIDE_ENV] = ''
      const endpoint = getDataPlaneEndpoint('us-west-2')
      expect(endpoint).toBe('https://bedrock-agentcore.us-west-2.amazonaws.com')
    })
  })

  describe('when environment variable is not set', () => {
    it('returns standard endpoint when env var is undefined', () => {
      delete process.env[ENDPOINT_OVERRIDE_ENV]
      const endpoint = getDataPlaneEndpoint('us-west-2')
      expect(endpoint).toBe('https://bedrock-agentcore.us-west-2.amazonaws.com')
    })
  })

  describe('edge cases', () => {
    it('handles region with hyphens correctly', () => {
      const endpoint = getDataPlaneEndpoint('us-gov-west-1')
      expect(endpoint).toBe('https://bedrock-agentcore.us-gov-west-1.amazonaws.com')
    })

    it('handles region with numbers correctly', () => {
      const endpoint = getDataPlaneEndpoint('cn-north-1')
      expect(endpoint).toBe('https://bedrock-agentcore.cn-north-1.amazonaws.com')
    })

    it('rejects an uppercase (non-AWS) region', () => {
      // AWS regions are always lowercase; the hardened validator rejects others.
      expect(() => getDataPlaneEndpoint('US-WEST-2')).toThrow(InvalidRegionError)
    })

    it('rejects an SSRF-style crafted region', () => {
      expect(() => getDataPlaneEndpoint('x@attacker.com:443/#')).toThrow(InvalidRegionError)
    })

    it('rejects a region with a trailing newline', () => {
      expect(() => getDataPlaneEndpoint('us-west-2\n')).toThrow(InvalidRegionError)
    })
  })

  describe('alias override env var (BEDROCK_AGENTCORE_DP_ENDPOINT)', () => {
    it('honors the alias when the canonical var is unset', () => {
      delete process.env[ENDPOINT_OVERRIDE_ENV]
      process.env[ENDPOINT_OVERRIDE_ENV_ALIAS] = 'https://alias.example.com'
      expect(getDataPlaneEndpoint('us-west-2')).toBe('https://alias.example.com')
    })

    it('prefers the canonical var over the alias', () => {
      process.env[ENDPOINT_OVERRIDE_ENV] = 'https://canonical.example.com'
      process.env[ENDPOINT_OVERRIDE_ENV_ALIAS] = 'https://alias.example.com'
      expect(getDataPlaneEndpoint('us-west-2')).toBe('https://canonical.example.com')
    })

    it('does not validate overrides (allows non-AWS hosts for local dev)', () => {
      process.env[ENDPOINT_OVERRIDE_ENV] = 'http://localhost:8080'
      expect(getDataPlaneEndpoint('us-west-2')).toBe('http://localhost:8080')
    })
  })
})

describe('getControlPlaneEndpoint', () => {
  const CP_ENV = 'BEDROCK_AGENTCORE_CONTROL_PLANE_ENDPOINT'
  const CP_ENV_ALIAS = 'BEDROCK_AGENTCORE_CP_ENDPOINT'
  let original: (string | undefined)[]

  beforeEach(() => {
    original = [process.env[CP_ENV], process.env[CP_ENV_ALIAS]]
  })
  afterEach(() => {
    for (const [k, v] of [
      [CP_ENV, original[0]],
      [CP_ENV_ALIAS, original[1]],
    ] as const) {
      if (v !== undefined) process.env[k] = v
      else delete process.env[k]
    }
  })

  it('builds the standard control plane endpoint', () => {
    delete process.env[CP_ENV]
    delete process.env[CP_ENV_ALIAS]
    expect(getControlPlaneEndpoint('us-east-1')).toBe('https://bedrock-agentcore-control.us-east-1.amazonaws.com')
  })

  it('honors the override and its alias', () => {
    process.env[CP_ENV] = 'https://cp.example.com'
    expect(getControlPlaneEndpoint('us-east-1')).toBe('https://cp.example.com')
    delete process.env[CP_ENV]
    process.env[CP_ENV_ALIAS] = 'https://cp-alias.example.com'
    expect(getControlPlaneEndpoint('us-east-1')).toBe('https://cp-alias.example.com')
  })

  it('rejects an invalid region', () => {
    delete process.env[CP_ENV]
    delete process.env[CP_ENV_ALIAS]
    expect(() => getControlPlaneEndpoint('not a region')).toThrow(InvalidRegionError)
  })
})

describe('validateRegion', () => {
  it('returns well-formed regions unchanged', () => {
    for (const region of ['us-east-1', 'eu-west-2', 'cn-north-1', 'us-gov-west-1', 'ap-southeast-1']) {
      expect(validateRegion(region)).toBe(region)
    }
  })

  it('throws "Region cannot be empty" for empty/whitespace input', () => {
    for (const bad of ['', '   ', '\t', '\n']) {
      expect(() => validateRegion(bad)).toThrow('Region cannot be empty')
    }
  })

  it('throws InvalidRegionError for malformed regions', () => {
    for (const bad of ['US-WEST-2', 'us_west_2', 'uswest2', 'us-west', 'region', '123']) {
      expect(() => validateRegion(bad)).toThrow(InvalidRegionError)
    }
  })
})
