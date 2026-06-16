/**
 * User-Agent utilities for the Bedrock AgentCore SDK.
 *
 * The returned suffix is passed to the AWS SDK v3 `customUserAgent` client
 * option so that requests originating from this SDK are attributable, and
 * optionally tagged with the integrating framework (e.g. `langgraph`).
 */
import { SDK_VERSION } from './version.js'

/**
 * Builds the User-Agent suffix to attach to AWS SDK requests made by this SDK.
 *
 * @param integrationSource - Optional integration framework identifier
 *   (e.g. `'langgraph'`, `'vercel-ai'`). Sanitised to alphanumerics, `-` and
 *   `_` to prevent header injection.
 * @returns A suffix string such as `bedrock-agentcore/1.0.0` or
 *   `bedrock-agentcore/1.0.0 (integration_source=langgraph)`.
 *
 * @example
 * ```typescript
 * new BedrockAgentCoreClient({ region, customUserAgent: buildUserAgentSuffix('langgraph') })
 * ```
 */
export function buildUserAgentSuffix(integrationSource?: string): string {
  const base = `bedrock-agentcore/${SDK_VERSION}`

  if (integrationSource) {
    // Sanitise to prevent header injection.
    const sanitized = integrationSource.toLowerCase().replace(/[^a-z0-9_-]/g, '')
    if (sanitized) {
      return `${base} (integration_source=${sanitized})`
    }
  }

  return base
}
