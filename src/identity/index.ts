/**
 * AgentCore Identity SDK
 *
 * Provides identity and credential management for AI agents.
 * Supports inbound authentication (SigV4, JWT) and outbound authentication (OAuth2, API keys).
 *
 * @example HOF wrapper usage
 * ```typescript
 * import { withAccessToken } from '@aws/bedrock-agentcore-sdk';
 *
 * const myTool = withAccessToken({
 *   providerName: 'github',
 *   scopes: ['repo'],
 *   authFlow: 'M2M',
 * })(async (input: string, token: string) => {
 *   // Token automatically injected
 * });
 * ```
 */

// Higher-order functions for wrapping tools
export { withAccessToken, withApiKey } from './wrappers.js'

// AWS IAM-signed JWT injection (STS GetWebIdentityToken)
export { withIamAccessToken } from './iam.js'

// Identity client (for 3LO session completion and direct token/api-key access)
export { IdentityClient } from './client.js'

// Token polling abstraction and default implementation
export { DefaultApiTokenPoller, DEFAULT_POLLING_INTERVAL_SECONDS, DEFAULT_POLLING_TIMEOUT_SECONDS } from './poller.js'

// All type definitions
export * from './types.js'
