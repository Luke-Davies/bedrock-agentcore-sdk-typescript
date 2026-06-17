/**
 * Type definitions for AgentCore Identity SDK
 */

/**
 * Abstraction for polling the Identity service for an OAuth2 token during
 * USER_FEDERATION flows.
 *
 * Mirrors the Python SDK's `TokenPoller` ABC. Provide a custom implementation
 * via {@link OAuth2WrapperConfig.tokenPoller} (or {@link OAuth2TokenRequest.tokenPoller})
 * to customise the polling interval, timeout, or backoff behaviour. When none is
 * supplied, the SDK uses {@link DefaultApiTokenPoller}.
 */
export interface TokenPoller {
  /**
   * Polls for a token and resolves with it once available.
   *
   * @returns The OAuth2 access token once the user has completed authorization.
   * @throws Error if polling times out before the token becomes available.
   */
  pollForToken(): Promise<string>
}

/**
 * Identifier for the user whose 3LO (three-legged OAuth2) authentication session
 * is being completed, keyed by the OAuth2 token issued by their identity provider.
 */
export interface UserTokenIdentifier {
  /** Discriminator selecting the user-token variant. */
  type: 'userToken'
  /** The OAuth2.0 token issued by the user's identity provider. */
  userToken: string
}

/**
 * Identifier for the user whose 3LO (three-legged OAuth2) authentication session
 * is being completed, keyed by the user id used to mint the workload access token.
 */
export interface UserIdIdentifier {
  /** Discriminator selecting the user-id variant. */
  type: 'userId'
  /** The id of the user for whom a workload access token was retrieved. */
  userId: string
}

/**
 * Discriminated union of the two ways a 3LO session can identify the user when
 * calling {@link IdentityClient.completeResourceTokenAuth}.
 */
export type UserIdentifier = UserTokenIdentifier | UserIdIdentifier

/**
 * Configuration for the {@link withIamAccessToken} HOF wrapper.
 *
 * Obtains an AWS-signed JWT from STS `GetWebIdentityToken`. This is independent of
 * AgentCore Identity / workload tokens and is intended for M2M authentication with
 * external services that accept AWS-signed JWTs (OIDC token validation).
 */
export interface IamAccessTokenConfig {
  /**
   * Intended recipient(s) of the token. Populates the `aud` claim in the JWT and
   * must match what the external service expects.
   */
  audience: string[]
  /**
   * Algorithm used to sign the JWT. Defaults to `'ES384'`.
   */
  signingAlgorithm?: 'ES384' | 'RS256' | undefined
  /**
   * Token lifetime in seconds. Must be between 60 and 3600 (inclusive).
   * Defaults to 300 (5 minutes).
   */
  durationSeconds?: number | undefined
  /**
   * Optional custom claims added to the JWT, expressed as a key/value map.
   */
  tags?: Record<string, string> | undefined
  /**
   * AWS region used to construct the STS client. Defaults to the hardened
   * region resolution (config, then `AWS_REGION`/`AWS_DEFAULT_REGION`, then the
   * SDK default).
   */
  region?: string | undefined
}

/**
 * Request parameters for retrieving an OAuth2 access token
 */
export interface OAuth2TokenRequest {
  /** Name of the credential provider */
  providerName: string
  /** OAuth2 scopes to request */
  scopes: string[]
  /** OAuth2 resources to request */
  resources?: string[] | undefined
  /** OAuth2 audiences to request */
  audiences?: string[] | undefined
  /** Authentication flow type */
  authFlow: 'M2M' | 'USER_FEDERATION' | 'ON_BEHALF_OF_TOKEN_EXCHANGE'
  /** Workload identity token for authentication */
  workloadIdentityToken: string
  /** OAuth2 callback URL (must be pre-registered) */
  callbackUrl?: string | undefined
  /** Force re-authentication even if token exists in vault */
  forceAuthentication?: boolean | undefined
  /** Session URI for polling subsequent requests */
  sessionUri?: string | undefined
  /** Custom state for callback validation */
  customState?: string | undefined
  /** Custom parameters for authorization request */
  customParameters?: Record<string, string> | undefined
  /** Callback invoked when authorization URL is returned */
  onAuthUrl?: ((url: string) => void | Promise<void>) | undefined
  /**
   * Custom token poller for the USER_FEDERATION polling phase. When omitted,
   * the default 5s-interval / 600s-timeout poller is used.
   */
  tokenPoller?: TokenPoller | undefined
}

/**
 * Request parameters for retrieving an API key
 */
export interface ApiKeyRequest {
  /** Name of the credential provider */
  providerName: string
  /** Workload identity token for authentication */
  workloadIdentityToken: string
}

/**
 * Configuration for withAccessToken HOF wrapper
 */
export interface OAuth2WrapperConfig {
  /**
   * Workload identity token for authentication.
   * Optional - if not provided, automatically falls back to context.workloadAccessToken
   * when called within a request handler. If neither is available, an error is thrown.
   */
  workloadIdentityToken?: string | undefined
  /** Name of the credential provider */
  providerName: string
  /** OAuth2 scopes to request */
  scopes: string[]
  /** OAuth2 resources to request */
  resources?: string[] | undefined
  /** OAuth2 audiences to request */
  audiences?: string[] | undefined
  /** Authentication flow type */
  authFlow: 'M2M' | 'USER_FEDERATION' | 'ON_BEHALF_OF_TOKEN_EXCHANGE'
  /** Callback invoked when authorization URL is returned */
  onAuthUrl?: ((url: string) => void | Promise<void>) | undefined
  /** Force re-authentication even if token exists in vault */
  forceAuthentication?: boolean | undefined
  /**
   * OAuth2 callback URL (must be pre-registered).
   * Optional - if not provided, automatically falls back to context.oauth2CallbackUrl
   * when called within a request handler.
   */
  callbackUrl?: string | undefined
  /** Custom state for callback validation */
  customState?: string | undefined
  /** Custom parameters for authorization request */
  customParameters?: Record<string, string> | undefined
  /**
   * Custom token poller for the USER_FEDERATION polling phase. When omitted,
   * the default 5s-interval / 600s-timeout poller is used.
   */
  tokenPoller?: TokenPoller | undefined
  /**
   * AWS region for the underlying IdentityClient. Optional - defaults to the
   * hardened region resolution (config, then `AWS_REGION`/`AWS_DEFAULT_REGION`,
   * then the SDK default).
   */
  region?: string | undefined
}

/**
 * Configuration for withApiKey HOF wrapper
 */
export interface ApiKeyWrapperConfig {
  /**
   * Workload identity token for authentication.
   * Optional - if not provided, automatically falls back to context.workloadAccessToken
   * when called within a request handler. If neither is available, an error is thrown.
   */
  workloadIdentityToken?: string | undefined
  /** Name of the credential provider */
  providerName: string
  /**
   * AWS region for the underlying IdentityClient. Optional - defaults to the
   * hardened region resolution (config, then `AWS_REGION`/`AWS_DEFAULT_REGION`,
   * then the SDK default).
   */
  region?: string | undefined
}
