import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// --- Mocks for the MCP SDK and dependencies (declared before importing SUT) ---
// vi.hoisted lets these spies exist before the hoisted vi.mock factories run.

const { connectMock, clientCtor, transportCtor, sigV4FetchSentinel, createSigV4FetchMock, defaultProviderMock } =
  vi.hoisted(() => {
    const sentinel = vi.fn()
    return {
      connectMock: vi.fn(async () => undefined),
      clientCtor: vi.fn(),
      transportCtor: vi.fn(),
      sigV4FetchSentinel: sentinel,
      createSigV4FetchMock: vi.fn(() => sentinel),
      defaultProviderMock: vi.fn(() => vi.fn(async () => ({ accessKeyId: 'x', secretAccessKey: 'y' }))),
    }
  })

vi.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: class {
    connect = connectMock
    constructor(...args: unknown[]) {
      clientCtor(...args)
    }
  },
}))

vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({
  StreamableHTTPClientTransport: class {
    constructor(...args: unknown[]) {
      transportCtor(...args)
    }
  },
}))

vi.mock('../transport.js', () => ({
  createSigV4Fetch: createSigV4FetchMock,
}))

vi.mock('@aws-sdk/credential-providers', () => ({
  fromNodeProviderChain: defaultProviderMock,
}))

import { createGatewayMcpClient } from '../client.js'

describe('createGatewayMcpClient', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.AWS_REGION
  })

  afterEach(() => {
    delete process.env.AWS_REGION
  })

  it('connects a transport built for the given gatewayUrl (SigV4 mode)', async () => {
    await createGatewayMcpClient({
      gatewayUrl: 'https://gw.gateway.bedrock-agentcore.us-west-2.amazonaws.com/mcp',
      region: 'us-west-2',
    })

    expect(transportCtor).toHaveBeenCalledTimes(1)
    const [url, opts] = transportCtor.mock.calls[0]!
    expect(url).toBeInstanceOf(URL)
    expect((url as URL).toString()).toBe('https://gw.gateway.bedrock-agentcore.us-west-2.amazonaws.com/mcp')
    expect(opts.fetch).toBe(sigV4FetchSentinel)
    expect(opts.requestInit).toBeUndefined()

    expect(createSigV4FetchMock).toHaveBeenCalledWith(
      expect.objectContaining({ region: 'us-west-2', credentialsProvider: expect.any(Function) })
    )
    expect(connectMock).toHaveBeenCalledTimes(1)
  })

  it('builds the MCP URL from gatewayId + region', async () => {
    await createGatewayMcpClient({ gatewayId: 'my-gw', region: 'eu-west-1' })

    const [url] = transportCtor.mock.calls[0]!
    expect((url as URL).toString()).toBe('https://my-gw.gateway.bedrock-agentcore.eu-west-1.amazonaws.com/mcp')
    expect(createSigV4FetchMock).toHaveBeenCalledWith(expect.objectContaining({ region: 'eu-west-1' }))
  })

  it('falls back to AWS_REGION for the endpoint + SigV4 scope when no region is configured', async () => {
    process.env.AWS_REGION = 'ap-southeast-2'

    await createGatewayMcpClient({ gatewayId: 'my-gw' })

    const [url] = transportCtor.mock.calls[0]!
    expect((url as URL).toString()).toBe('https://my-gw.gateway.bedrock-agentcore.ap-southeast-2.amazonaws.com/mcp')
    expect(createSigV4FetchMock).toHaveBeenCalledWith(expect.objectContaining({ region: 'ap-southeast-2' }))
  })

  it('uses bearer-token auth and does NOT SigV4-sign', async () => {
    await createGatewayMcpClient({
      gatewayUrl: 'https://gw.gateway.bedrock-agentcore.us-west-2.amazonaws.com/mcp',
      bearerToken: 'tok-123',
    })

    const [, opts] = transportCtor.mock.calls[0]!
    expect(opts.requestInit).toEqual({ headers: { Authorization: 'Bearer tok-123' } })
    expect(opts.fetch).toBeUndefined()
    expect(createSigV4FetchMock).not.toHaveBeenCalled()
  })

  it('passes a custom credentials provider to the SigV4 fetch factory', async () => {
    const provider = vi.fn(async () => ({ accessKeyId: 'a', secretAccessKey: 'b' }))
    await createGatewayMcpClient({
      gatewayUrl: 'https://gw.gateway.bedrock-agentcore.us-west-2.amazonaws.com/mcp',
      region: 'us-west-2',
      credentialsProvider: provider,
    })

    expect(createSigV4FetchMock).toHaveBeenCalledWith(expect.objectContaining({ credentialsProvider: provider }))
    expect(defaultProviderMock).not.toHaveBeenCalled()
  })

  it('falls back to the default credential provider in SigV4 mode', async () => {
    await createGatewayMcpClient({
      gatewayUrl: 'https://gw.gateway.bedrock-agentcore.us-west-2.amazonaws.com/mcp',
      region: 'us-west-2',
    })
    expect(defaultProviderMock).toHaveBeenCalledTimes(1)
  })

  it('passes custom clientInfo to the Client constructor', async () => {
    await createGatewayMcpClient({
      gatewayUrl: 'https://gw.gateway.bedrock-agentcore.us-west-2.amazonaws.com/mcp',
      region: 'us-west-2',
      clientInfo: { name: 'custom-agent', version: '9.9.9' },
    })

    expect(clientCtor).toHaveBeenCalledWith({ name: 'custom-agent', version: '9.9.9' }, { capabilities: {} })
  })

  it('uses a default clientInfo when none is given', async () => {
    await createGatewayMcpClient({
      gatewayUrl: 'https://gw.gateway.bedrock-agentcore.us-west-2.amazonaws.com/mcp',
      region: 'us-west-2',
    })
    const [info] = clientCtor.mock.calls[0]!
    expect(info).toEqual(expect.objectContaining({ name: expect.any(String), version: expect.any(String) }))
  })

  it('throws when neither gatewayUrl nor gatewayId is provided', async () => {
    await expect(createGatewayMcpClient({ region: 'us-west-2' })).rejects.toThrow(
      'Either config.gatewayUrl or config.gatewayId must be provided'
    )
  })

  it('returns the connected client', async () => {
    const client = await createGatewayMcpClient({
      gatewayUrl: 'https://gw.gateway.bedrock-agentcore.us-west-2.amazonaws.com/mcp',
      region: 'us-west-2',
    })
    expect(client).toBeDefined()
    expect(connectMock).toHaveBeenCalledTimes(1)
  })
})
