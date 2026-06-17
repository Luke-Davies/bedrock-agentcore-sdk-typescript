import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { createSigV4Fetch } from '../transport.js'

const mockCredentials = {
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  sessionToken: 'mock-session-token',
}

// Capture what the signer receives and return deterministic signed headers,
// including a body hash so tests can assert the body was hashed.
const signSpy = vi.fn()

vi.mock('@aws-sdk/signature-v4', () => ({
  SignatureV4: vi.fn(function (this: any) {
    this.sign = async (request: any) => {
      signSpy(request)
      const bodyHash = request.body
        ? `sha256-of:${request.body}`
        : 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
      return {
        ...request,
        headers: {
          ...request.headers,
          Authorization:
            'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20240101/us-west-2/bedrock-agentcore/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=mock-signature',
          'X-Amz-Date': '20240101T120000Z',
          'X-Amz-Content-Sha256': bodyHash,
          'X-Amz-Security-Token': mockCredentials.sessionToken,
        },
      }
    }
    return this
  }),
}))

describe('createSigV4Fetch', () => {
  let fetchSpy: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.clearAllMocks()
    fetchSpy = vi.fn(async () => new Response('ok', { status: 200 }))
    globalThis.fetch = fetchSpy as unknown as typeof fetch
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  const makeFetch = () =>
    createSigV4Fetch({
      region: 'us-west-2',
      credentialsProvider: vi.fn(async () => mockCredentials),
    })

  it('signs a POST request, adding an Authorization header and body hash', async () => {
    const signedFetch = makeFetch()
    const body = JSON.stringify({ jsonrpc: '2.0', method: 'tools/call', id: 1 })

    await signedFetch('https://gw.gateway.bedrock-agentcore.us-west-2.amazonaws.com/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    })

    // The signer was handed the body so it could be hashed.
    expect(signSpy).toHaveBeenCalledTimes(1)
    const signedReq = signSpy.mock.calls[0]![0]
    expect(signedReq.method).toBe('POST')
    expect(signedReq.body).toBe(body)
    expect(signedReq.headers.host).toBe('gw.gateway.bedrock-agentcore.us-west-2.amazonaws.com')

    // The downstream fetch received the signed headers (Authorization + body hash).
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [, init] = fetchSpy.mock.calls[0]!
    expect(init.headers.Authorization).toContain('AWS4-HMAC-SHA256')
    expect(init.headers['X-Amz-Content-Sha256']).toBe(`sha256-of:${body}`)
    expect(init.body).toBe(body)
    expect(init.method).toBe('POST')
  })

  it('signs a GET (SSE) request with no body', async () => {
    const signedFetch = makeFetch()

    await signedFetch(new URL('https://gw.gateway.bedrock-agentcore.us-west-2.amazonaws.com/mcp'), {
      method: 'GET',
      headers: { accept: 'text/event-stream' },
    })

    expect(signSpy).toHaveBeenCalledTimes(1)
    const signedReq = signSpy.mock.calls[0]![0]
    expect(signedReq.method).toBe('GET')
    expect(signedReq.body).toBeUndefined()

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [, init] = fetchSpy.mock.calls[0]!
    expect(init.headers.Authorization).toContain('AWS4-HMAC-SHA256')
    // GET has no body forwarded.
    expect(init.body).toBeUndefined()
  })

  it('defaults the method to GET when none is provided', async () => {
    const signedFetch = makeFetch()
    await signedFetch('https://gw.gateway.bedrock-agentcore.us-west-2.amazonaws.com/mcp')

    const signedReq = signSpy.mock.calls[0]![0]
    expect(signedReq.method).toBe('GET')
  })

  it('includes the URL path and query in the signed request', async () => {
    const signedFetch = makeFetch()
    await signedFetch('https://gw.gateway.bedrock-agentcore.us-west-2.amazonaws.com/mcp?foo=bar&baz=qux')

    const signedReq = signSpy.mock.calls[0]![0]
    expect(signedReq.path).toBe('/mcp')
    expect(signedReq.query).toEqual({ foo: 'bar', baz: 'qux' })
  })

  it('normalizes a Headers instance for signing', async () => {
    const signedFetch = makeFetch()
    const headers = new Headers()
    headers.set('x-custom', 'value')

    await signedFetch('https://gw.gateway.bedrock-agentcore.us-west-2.amazonaws.com/mcp', {
      method: 'POST',
      headers,
      body: '{}',
    })

    const signedReq = signSpy.mock.calls[0]![0]
    expect(signedReq.headers['x-custom']).toBe('value')
    expect(signedReq.headers.host).toBe('gw.gateway.bedrock-agentcore.us-west-2.amazonaws.com')
  })

  it('normalizes an array of header tuples for signing', async () => {
    const signedFetch = makeFetch()
    await signedFetch('https://gw.gateway.bedrock-agentcore.us-west-2.amazonaws.com/mcp', {
      method: 'POST',
      headers: [['x-tuple', 'tval']],
      body: '{}',
    })

    const signedReq = signSpy.mock.calls[0]![0]
    expect(signedReq.headers['x-tuple']).toBe('tval')
  })

  it('coerces an unusual body shape to a string for signing', async () => {
    const signedFetch = makeFetch()
    await signedFetch('https://gw.gateway.bedrock-agentcore.us-west-2.amazonaws.com/mcp', {
      method: 'POST',
      // URLSearchParams is a BodyInit but not string/Uint8Array.
      body: new URLSearchParams({ a: '1' }),
    })

    const signedReq = signSpy.mock.calls[0]![0]
    expect(typeof signedReq.body).toBe('string')
    expect(signedReq.body).toContain('a=1')
  })

  it('hashes a Uint8Array body as its decoded text', async () => {
    const signedFetch = makeFetch()
    const payload = '{"a":1}'
    const bytes = new TextEncoder().encode(payload)

    await signedFetch('https://gw.gateway.bedrock-agentcore.us-west-2.amazonaws.com/mcp', {
      method: 'POST',
      body: bytes,
    })

    const signedReq = signSpy.mock.calls[0]![0]
    expect(signedReq.body).toBe(payload)
  })

  it('throws when the credentials provider yields no credentials', async () => {
    const signedFetch = createSigV4Fetch({
      region: 'us-west-2',
      credentialsProvider: vi.fn(async () => undefined as never),
    })

    await expect(signedFetch('https://gw.gateway.bedrock-agentcore.us-west-2.amazonaws.com/mcp')).rejects.toThrow(
      'No AWS credentials found'
    )
  })
})
