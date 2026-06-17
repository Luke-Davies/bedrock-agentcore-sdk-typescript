import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// --- fs mock (used for config file + /.dockerenv detection) ---
const mockExistsSync = vi.fn()
const mockReadFileSync = vi.fn()
const mockWriteFileSync = vi.fn()
vi.mock('node:fs', () => ({
  existsSync: (p: string) => mockExistsSync(p),
  readFileSync: (p: string, enc: string) => mockReadFileSync(p, enc),
  writeFileSync: (p: string, data: string, enc: string) => mockWriteFileSync(p, data, enc),
}))

// --- data-plane client mock (GetWorkloadAccessTokenForUserId) ---
const mockDpSend = vi.fn()
vi.mock('@aws-sdk/client-bedrock-agentcore', () => {
  class GetWorkloadAccessTokenForUserIdCommand {
    input: unknown
    constructor(input: unknown) {
      this.input = input
    }
  }
  class BedrockAgentCoreClient {
    send(command: unknown) {
      return mockDpSend(command)
    }
  }
  return { BedrockAgentCoreClient, GetWorkloadAccessTokenForUserIdCommand }
})

// --- control-plane client mock (CreateWorkloadIdentity), lazily imported ---
const mockCpSend = vi.fn()
vi.mock('@aws-sdk/client-bedrock-agentcore-control', () => {
  class CreateWorkloadIdentityCommand {
    input: unknown
    constructor(input: unknown) {
      this.input = input
    }
  }
  class BedrockAgentCoreControlClient {
    send(command: unknown) {
      return mockCpSend(command)
    }
  }
  return { BedrockAgentCoreControlClient, CreateWorkloadIdentityCommand }
})

import {
  isRunningInContainer,
  throwInContainerGuidanceError,
  setUpLocalAuth,
  resolveWorkloadAccessToken,
} from '../local-dev.js'

describe('local-dev bootstrap', () => {
  const envKeys = ['DOCKER_CONTAINER', 'AWS_REGION', 'AWS_DEFAULT_REGION'] as const
  const savedEnv: Record<string, string | undefined> = {}

  beforeEach(() => {
    mockExistsSync.mockReset()
    mockReadFileSync.mockReset()
    mockWriteFileSync.mockReset()
    mockDpSend.mockReset()
    mockCpSend.mockReset()
    for (const k of envKeys) {
      savedEnv[k] = process.env[k]
    }
    process.env.AWS_REGION = 'us-west-2'
    delete process.env.DOCKER_CONTAINER
  })

  afterEach(() => {
    for (const k of envKeys) {
      if (savedEnv[k] === undefined) {
        delete process.env[k]
      } else {
        process.env[k] = savedEnv[k]
      }
    }
  })

  describe('isRunningInContainer', () => {
    it('returns true when DOCKER_CONTAINER=1', () => {
      process.env.DOCKER_CONTAINER = '1'
      expect(isRunningInContainer()).toBe(true)
    })

    it('returns true when /.dockerenv exists', () => {
      mockExistsSync.mockImplementation((p: string) => p === '/.dockerenv')
      expect(isRunningInContainer()).toBe(true)
    })

    it('returns false when neither signal is present', () => {
      mockExistsSync.mockReturnValue(false)
      expect(isRunningInContainer()).toBe(false)
    })
  })

  describe('throwInContainerGuidanceError', () => {
    it('throws the runtime user-id header guidance', () => {
      expect(() => throwInContainerGuidanceError()).toThrow('X-Amzn-Bedrock-AgentCore-Runtime-User-Id')
    })
  })

  describe('setUpLocalAuth', () => {
    it('creates a workload identity when no config exists and returns a token', async () => {
      mockExistsSync.mockReturnValue(false) // no .agentcore.json
      mockCpSend.mockResolvedValue({ name: 'workload-abc12345' })
      mockDpSend.mockResolvedValue({ workloadAccessToken: 'local-token' })

      const token = await setUpLocalAuth('us-west-2')

      expect(token).toBe('local-token')
      // control-plane create called
      expect(mockCpSend).toHaveBeenCalledTimes(1)
      const createCmd = mockCpSend.mock.calls[0]![0]
      expect(createCmd.input.allowedResourceOauth2ReturnUrls).toEqual([])
      expect(typeof createCmd.input.name).toBe('string')
      // data-plane GetWorkloadAccessTokenForUserId called with the created name + a minted user id
      const dpCmd = mockDpSend.mock.calls[0]![0]
      expect(dpCmd.input.workloadName).toBe('workload-abc12345')
      expect(typeof dpCmd.input.userId).toBe('string')
      expect(dpCmd.input.userId.length).toBeGreaterThan(0)
      // config persisted
      expect(mockWriteFileSync).toHaveBeenCalledTimes(1)
    })

    it('reuses an existing workload identity from config without calling control plane', async () => {
      mockExistsSync.mockImplementation((p: string) => String(p).endsWith('.agentcore.json'))
      mockReadFileSync.mockReturnValue(
        JSON.stringify({ workload_identity_name: 'existing-workload', user_id: 'cafef00d' })
      )
      mockDpSend.mockResolvedValue({ workloadAccessToken: 'reused-token' })

      const token = await setUpLocalAuth('us-west-2')

      expect(token).toBe('reused-token')
      expect(mockCpSend).not.toHaveBeenCalled()
      const dpCmd = mockDpSend.mock.calls[0]![0]
      expect(dpCmd.input).toEqual({ workloadName: 'existing-workload', userId: 'cafef00d' })
    })

    it('throws if the data plane returns no token', async () => {
      mockExistsSync.mockReturnValue(false)
      mockCpSend.mockResolvedValue({ name: 'workload-x' })
      mockDpSend.mockResolvedValue({})

      await expect(setUpLocalAuth('us-west-2')).rejects.toThrow('Failed to obtain local-dev workload access token')
    })
  })

  describe('resolveWorkloadAccessToken', () => {
    it('returns the existing token without bootstrapping', async () => {
      const token = await resolveWorkloadAccessToken('explicit-token')
      expect(token).toBe('explicit-token')
      expect(mockCpSend).not.toHaveBeenCalled()
      expect(mockDpSend).not.toHaveBeenCalled()
    })

    it('throws the guidance error when in a container with no token', async () => {
      process.env.DOCKER_CONTAINER = '1'
      await expect(resolveWorkloadAccessToken(undefined)).rejects.toThrow('X-Amzn-Bedrock-AgentCore-Runtime-User-Id')
    })

    it('bootstraps when not in a container and no token provided', async () => {
      mockExistsSync.mockReturnValue(false)
      mockCpSend.mockResolvedValue({ name: 'workload-new' })
      mockDpSend.mockResolvedValue({ workloadAccessToken: 'bootstrapped-token' })

      const token = await resolveWorkloadAccessToken(undefined, 'us-west-2')
      expect(token).toBe('bootstrapped-token')
    })
  })
})
