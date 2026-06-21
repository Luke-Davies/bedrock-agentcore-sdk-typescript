import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// Mock the STS client module so we can observe the command input and control responses.
const mockSend = vi.fn()
vi.mock('@aws-sdk/client-sts', () => {
  class GetWebIdentityTokenCommand {
    input: unknown
    constructor(input: unknown) {
      this.input = input
    }
  }
  class STSClient {
    config: unknown
    constructor(config: unknown) {
      this.config = config
    }
    send(command: unknown) {
      return mockSend(command)
    }
  }
  return { STSClient, GetWebIdentityTokenCommand }
})

import { withIamAccessToken } from '../iam.js'

describe('withIamAccessToken', () => {
  let originalRegion: string | undefined

  beforeEach(() => {
    mockSend.mockReset()
    originalRegion = process.env.AWS_REGION
    process.env.AWS_REGION = 'us-west-2'
  })

  afterEach(() => {
    if (originalRegion) {
      process.env.AWS_REGION = originalRegion
    } else {
      delete process.env.AWS_REGION
    }
  })

  it('injects the AWS-signed JWT as the last parameter', async () => {
    mockSend.mockResolvedValue({ WebIdentityToken: 'aws-signed-jwt' })

    const tool = withIamAccessToken({
      audience: ['https://api.example.com'],
    })(async (query: string, token: string) => {
      return { query, token }
    })

    const result = await tool('hello')

    expect(result.query).toBe('hello')
    expect(result.token).toBe('aws-signed-jwt')
  })

  it('defaults signingAlgorithm to ES384 and durationSeconds to 300', async () => {
    mockSend.mockResolvedValue({ WebIdentityToken: 'jwt' })

    const tool = withIamAccessToken({ audience: ['aud'] })(async (token: string) => token)
    await tool()

    const command = mockSend.mock.calls[0]![0]
    expect(command.input).toMatchObject({
      Audience: ['aud'],
      SigningAlgorithm: 'ES384',
      DurationSeconds: 300,
    })
    expect(command.input.Tags).toBeUndefined()
  })

  it('maps tags to STS Key/Value pairs', async () => {
    mockSend.mockResolvedValue({ WebIdentityToken: 'jwt' })

    const tool = withIamAccessToken({
      audience: ['aud'],
      signingAlgorithm: 'RS256',
      durationSeconds: 600,
      tags: { team: 'platform', env: 'prod' },
    })(async (token: string) => token)
    await tool()

    const command = mockSend.mock.calls[0]![0]
    expect(command.input.SigningAlgorithm).toBe('RS256')
    expect(command.input.DurationSeconds).toBe(600)
    expect(command.input.Tags).toEqual([
      { Key: 'team', Value: 'platform' },
      { Key: 'env', Value: 'prod' },
    ])
  })

  it('throws when audience is empty', () => {
    expect(() => withIamAccessToken({ audience: [] })).toThrow('audience is required')
  })

  it('throws when durationSeconds is below 60', () => {
    expect(() => withIamAccessToken({ audience: ['aud'], durationSeconds: 30 })).toThrow(
      'durationSeconds must be between 60 and 3600'
    )
  })

  it('throws when durationSeconds is above 3600', () => {
    expect(() => withIamAccessToken({ audience: ['aud'], durationSeconds: 4000 })).toThrow(
      'durationSeconds must be between 60 and 3600'
    )
  })

  it('throws when signingAlgorithm is not ES384 or RS256', () => {
    // Bypass the compile-time union to exercise the runtime allowlist guard.
    expect(() => withIamAccessToken({ audience: ['aud'], signingAlgorithm: 'HS256' as 'ES384' })).toThrow(
      "signingAlgorithm must be 'ES384' or 'RS256'"
    )
  })

  it('accepts boundary durations 60 and 3600', () => {
    expect(() => withIamAccessToken({ audience: ['aud'], durationSeconds: 60 })).not.toThrow()
    expect(() => withIamAccessToken({ audience: ['aud'], durationSeconds: 3600 })).not.toThrow()
  })

  it('rejects a malformed region (SSRF hardening)', () => {
    expect(() => withIamAccessToken({ audience: ['aud'], region: 'not a region' })).toThrow(/Invalid AWS region/)
  })

  it('throws a clear error when the federation feature is disabled', async () => {
    const err = new Error('feature off') as Error & { name: string }
    err.name = 'FeatureDisabledException'
    mockSend.mockRejectedValue(err)

    const tool = withIamAccessToken({ audience: ['aud'] })(async (token: string) => token)

    await expect(tool()).rejects.toThrow('IAM Outbound Web Identity Federation is not enabled')
  })

  it('detects feature-disabled via the __type error code', async () => {
    const err = Object.assign(new Error('disabled'), { __type: 'com.amazonaws.sts#FeatureDisabled' })
    mockSend.mockRejectedValue(err)

    const tool = withIamAccessToken({ audience: ['aud'] })(async (token: string) => token)

    await expect(tool()).rejects.toThrow('IAM Outbound Web Identity Federation is not enabled')
  })

  it('rethrows unrelated STS errors unchanged', async () => {
    mockSend.mockRejectedValue(new Error('AccessDenied'))

    const tool = withIamAccessToken({ audience: ['aud'] })(async (token: string) => token)

    await expect(tool()).rejects.toThrow('AccessDenied')
  })

  it('throws when STS returns no WebIdentityToken', async () => {
    mockSend.mockResolvedValue({})

    const tool = withIamAccessToken({ audience: ['aud'] })(async (token: string) => token)

    await expect(tool()).rejects.toThrow('did not return a WebIdentityToken')
  })
})
