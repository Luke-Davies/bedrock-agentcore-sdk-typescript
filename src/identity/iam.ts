/**
 * Higher-order function for injecting an AWS IAM-signed JWT.
 *
 * Parity with the Python SDK's `@requires_iam_access_token`. Obtains a signed JWT
 * from STS `GetWebIdentityToken` and injects it into the wrapped function. This is
 * entirely separate from AgentCore Identity / workload tokens — no IdentityClient
 * or workload token is involved. Use it for M2M authentication with external
 * services that accept AWS-signed JWTs (OIDC token validation).
 *
 * Idiomatic divergence from Python: the minted token is injected as the trailing
 * positional argument (consistent with {@link withAccessToken} / {@link withApiKey}),
 * rather than via Python's named-kwarg `into` mechanism.
 */

import { STSClient, GetWebIdentityTokenCommand } from '@aws-sdk/client-sts'
import { DEFAULT_REGION, validateRegion } from '../_utils/endpoints.js'
import type { IamAccessTokenConfig } from './types.js'

/**
 * Helper type to extract all parameters except the last one (the token).
 */
type InitParams<T extends unknown[]> = T extends [...infer Init, unknown] ? Init : never

const DEFAULT_SIGNING_ALGORITHM = 'ES384'
const DEFAULT_DURATION_SECONDS = 300
const MIN_DURATION_SECONDS = 60
const MAX_DURATION_SECONDS = 3600

/** STS error codes/names indicating IAM Outbound Web Identity Federation is disabled. */
const FEATURE_DISABLED_CODES = ['FeatureDisabledException', 'FeatureDisabled']

/**
 * Resolves the region for the STS client using the hardened resolution order and
 * validates it.
 */
function _resolveRegion(region?: string): string {
  const resolved = region ?? process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION ?? DEFAULT_REGION
  return validateRegion(resolved)
}

/**
 * Determines whether an STS error indicates the federation feature is disabled.
 */
function _isFeatureDisabled(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false
  }
  const name = (error as { name?: string }).name
  const code = (error as { Code?: string; __type?: string }).Code ?? (error as { __type?: string }).__type
  return (
    (name !== undefined && FEATURE_DISABLED_CODES.includes(name)) ||
    (code !== undefined && FEATURE_DISABLED_CODES.some((c) => code.includes(c)))
  )
}

/**
 * Wraps an async function to automatically inject an AWS IAM-signed JWT.
 * The token is injected as the last parameter of the wrapped function (consistent
 * with {@link withAccessToken} and {@link withApiKey}).
 *
 * @param config - IAM access token configuration.
 * @returns Function wrapper that injects the AWS-signed JWT as the last parameter.
 * @throws Error if `audience` is empty, `signingAlgorithm` is not `'ES384'` or
 *   `'RS256'`, `durationSeconds` is out of the 60..3600 range, or IAM Outbound
 *   Web Identity Federation is not enabled.
 *
 * @example
 * ```typescript
 * const callApi = withIamAccessToken({
 *   audience: ['https://api.example.com'],
 *   signingAlgorithm: 'ES384',
 *   durationSeconds: 300,
 * })(async (query: string, token: string) => {
 *   return fetch('https://api.example.com/data', {
 *     headers: { Authorization: `Bearer ${token}` },
 *   }).then((r) => r.json())
 * })
 *
 * await callApi('hello') // AWS-signed JWT injected automatically
 * ```
 */
export function withIamAccessToken(config: IamAccessTokenConfig) {
  if (!config.audience || config.audience.length === 0) {
    throw new Error('audience is required')
  }

  const signingAlgorithm = config.signingAlgorithm ?? DEFAULT_SIGNING_ALGORITHM
  const durationSeconds = config.durationSeconds ?? DEFAULT_DURATION_SECONDS

  if (durationSeconds < MIN_DURATION_SECONDS || durationSeconds > MAX_DURATION_SECONDS) {
    throw new Error(
      `durationSeconds must be between ${MIN_DURATION_SECONDS} and ${MAX_DURATION_SECONDS}, got: ${durationSeconds}`
    )
  }

  // Runtime allowlist — guards plain-JS / as-cast callers that bypass the union type.
  if (signingAlgorithm !== 'ES384' && signingAlgorithm !== 'RS256') {
    throw new Error(`signingAlgorithm must be 'ES384' or 'RS256', got: ${String(signingAlgorithm)}`)
  }

  const region = _resolveRegion(config.region)
  const stsClient = new STSClient({ region })

  const tags = config.tags ? Object.entries(config.tags).map(([Key, Value]) => ({ Key, Value })) : undefined

  return <TParams extends [...unknown[], string], TReturn>(
    fn: (...args: TParams) => Promise<TReturn>
  ): ((...args: InitParams<TParams>) => Promise<TReturn>) => {
    return async (...args: InitParams<TParams>): Promise<TReturn> => {
      const command = new GetWebIdentityTokenCommand({
        Audience: config.audience,
        SigningAlgorithm: signingAlgorithm,
        DurationSeconds: durationSeconds,
        ...(tags && { Tags: tags }),
      })

      let token: string | undefined
      try {
        const response = await stsClient.send(command)
        token = response.WebIdentityToken
      } catch (error) {
        if (_isFeatureDisabled(error)) {
          throw new Error(
            'AWS IAM Outbound Web Identity Federation is not enabled. Enable it for your account ' +
              '(and ensure the execution role has sts:GetWebIdentityToken permission) before using withIamAccessToken.',
            { cause: error }
          )
        }
        throw error
      }

      if (!token) {
        throw new Error('STS GetWebIdentityToken did not return a WebIdentityToken')
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return fn(...([...args, token] as any))
    }
  }
}
