import { describe, it, expect } from 'vitest'
import { buildUserAgentSuffix } from '../user-agent.js'
import { SDK_VERSION } from '../version.js'

describe('buildUserAgentSuffix', () => {
  it('returns the base suffix with no integration source', () => {
    expect(buildUserAgentSuffix()).toBe(`bedrock-agentcore/${SDK_VERSION}`)
  })

  it('appends a sanitised integration source', () => {
    expect(buildUserAgentSuffix('langgraph')).toBe(`bedrock-agentcore/${SDK_VERSION} (integration_source=langgraph)`)
  })

  it('lowercases the integration source', () => {
    expect(buildUserAgentSuffix('LangGraph')).toBe(`bedrock-agentcore/${SDK_VERSION} (integration_source=langgraph)`)
  })

  it('preserves hyphens and underscores', () => {
    expect(buildUserAgentSuffix('vercel-ai_v6')).toBe(
      `bedrock-agentcore/${SDK_VERSION} (integration_source=vercel-ai_v6)`
    )
  })

  it('strips characters that could enable header injection', () => {
    expect(buildUserAgentSuffix('vercel ai!\r\n')).toBe(
      `bedrock-agentcore/${SDK_VERSION} (integration_source=vercelai)`
    )
  })

  it('falls back to the base suffix when the source sanitises to empty', () => {
    expect(buildUserAgentSuffix('!!!')).toBe(`bedrock-agentcore/${SDK_VERSION}`)
    expect(buildUserAgentSuffix('')).toBe(`bedrock-agentcore/${SDK_VERSION}`)
  })
})

describe('SDK_VERSION', () => {
  it('is a non-empty string', () => {
    expect(typeof SDK_VERSION).toBe('string')
    expect(SDK_VERSION.length).toBeGreaterThan(0)
  })
})
