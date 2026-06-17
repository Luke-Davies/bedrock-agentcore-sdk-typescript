/**
 * Higher-order functions for wrapping tools with automatic credential injection
 */

import { IdentityClient } from './client.js'
import type { OAuth2WrapperConfig, ApiKeyWrapperConfig } from './types.js'
import { getContext } from '../runtime/context.js'

/**
 * Helper type to extract all parameters except the last one (the token/apiKey)
 */
type InitParams<T extends unknown[]> = T extends [...infer Init, unknown] ? Init : never

/**
 * Resolves the workload access token for a wrapper invocation.
 *
 * Uses the config/context token when available; otherwise, when NOT running inside
 * a container, lazily bootstraps a local-development workload identity; otherwise
 * throws the in-container guidance error. The local-dev module (and its lazily
 * imported control-plane client) is only loaded when the bootstrap actually runs,
 * so normal in-runtime usage never pulls in control-plane code.
 *
 * @param existingToken - Token from wrapper config or RequestContext, if any.
 * @param region - AWS region passed through to the local-dev bootstrap.
 * @returns A usable workload access token.
 */
async function resolveWorkloadToken(existingToken: string | undefined, region?: string): Promise<string> {
  if (existingToken) {
    return existingToken
  }
  // Lazy import keeps the control-plane client out of the normal in-runtime path.
  const { resolveWorkloadAccessToken } = await import('./local-dev.js')
  return resolveWorkloadAccessToken(undefined, region)
}

/**
 * Wraps an async function to automatically inject OAuth2 access token.
 * The token is injected as the last parameter of the wrapped function.
 *
 * When no workload identity token is available from config or the request context,
 * and the process is not running inside a container/managed runtime, a
 * local-development workload identity is bootstrapped automatically. Inside a
 * container with no token, a guidance error is thrown directing you to set the
 * `X-Amzn-Bedrock-AgentCore-Runtime-User-Id` header.
 *
 * @param config - OAuth2 configuration
 * @returns Function wrapper that injects token as last parameter
 *
 * @example
 * ```typescript
 * const myTool = withAccessToken({
 *   workloadIdentityToken: token,
 *   providerName: 'github',
 *   scopes: ['repo'],
 *   authFlow: 'M2M'
 * })(async (input: string, token: string) => {
 *   // Use token to call GitHub API
 *   return { result: input };
 * });
 *
 * await myTool('hello'); // token injected automatically
 * ```
 */
export function withAccessToken(config: OAuth2WrapperConfig) {
  const client = new IdentityClient(config.region)

  return <TParams extends [...unknown[], string], TReturn>(
    fn: (...args: TParams) => Promise<TReturn>
  ): ((...args: InitParams<TParams>) => Promise<TReturn>) => {
    return async (...args: InitParams<TParams>): Promise<TReturn> => {
      // Get context and fallback to it if config doesn't provide token
      const context = getContext()
      const workloadToken = await resolveWorkloadToken(
        config.workloadIdentityToken ?? context?.workloadAccessToken,
        config.region
      )

      const token = await client.getOAuth2Token({
        providerName: config.providerName,
        scopes: config.scopes,
        resources: config.resources,
        audiences: config.audiences,
        authFlow: config.authFlow,
        workloadIdentityToken: workloadToken,
        onAuthUrl: config.onAuthUrl,
        forceAuthentication: config.forceAuthentication,
        callbackUrl: config.callbackUrl ?? context?.oauth2CallbackUrl,
        customState: config.customState,
        customParameters: config.customParameters,
        tokenPoller: config.tokenPoller,
      })

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return fn(...([...args, token] as any))
    }
  }
}

/**
 * Wraps an async function to automatically inject API key.
 * The API key is injected as the last parameter of the wrapped function.
 *
 * When no workload identity token is available from config or the request context,
 * and the process is not running inside a container/managed runtime, a
 * local-development workload identity is bootstrapped automatically. Inside a
 * container with no token, a guidance error is thrown directing you to set the
 * `X-Amzn-Bedrock-AgentCore-Runtime-User-Id` header.
 *
 * @param config - API key configuration
 * @returns Function wrapper that injects API key as last parameter
 *
 * @example
 * ```typescript
 * const myTool = withApiKey({
 *   workloadIdentityToken: token,
 *   providerName: 'openai'
 * })(async (input: string, apiKey: string) => {
 *   // Use API key to call OpenAI API
 *   return { result: input };
 * });
 *
 * await myTool('hello'); // apiKey injected automatically
 * ```
 */
export function withApiKey(config: ApiKeyWrapperConfig) {
  const client = new IdentityClient(config.region)

  return <TParams extends [...unknown[], string], TReturn>(
    fn: (...args: TParams) => Promise<TReturn>
  ): ((...args: InitParams<TParams>) => Promise<TReturn>) => {
    return async (...args: InitParams<TParams>): Promise<TReturn> => {
      // Get context and fallback to it if config doesn't provide token
      const context = getContext()
      const workloadToken = await resolveWorkloadToken(
        config.workloadIdentityToken ?? context?.workloadAccessToken,
        config.region
      )

      const apiKey = await client.getApiKey({
        providerName: config.providerName,
        workloadIdentityToken: workloadToken,
      })

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return fn(...([...args, apiKey] as any))
    }
  }
}
