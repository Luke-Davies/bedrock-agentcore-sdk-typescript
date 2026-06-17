/**
 * IdentityClient for AgentCore Identity operations
 */

import {
  BedrockAgentCoreClient,
  GetResourceOauth2TokenCommand,
  GetResourceApiKeyCommand,
  CompleteResourceTokenAuthCommand,
} from '@aws-sdk/client-bedrock-agentcore'
import { DEFAULT_REGION, getDataPlaneEndpoint } from '../_utils/endpoints.js'
import { DefaultApiTokenPoller } from './poller.js'
import type { OAuth2TokenRequest, ApiKeyRequest, UserIdentifier } from './types.js'

/**
 * Client for interacting with Amazon Bedrock AgentCore Identity service.
 * Provides methods for managing workload identities, credential providers,
 * and retrieving OAuth2 tokens and API keys.
 */
export class IdentityClient {
  /** The AWS region this client is configured for. */
  readonly region: string

  private readonly dataPlaneClient: BedrockAgentCoreClient

  /**
   * Creates a new IdentityClient instance.
   *
   * Region resolution order: the `region` argument, then `AWS_REGION`, then
   * `AWS_DEFAULT_REGION`, then the SDK default region. The resolved region is
   * validated and used to construct the data-plane endpoint (which also honours
   * the `BEDROCK_AGENTCORE_DATA_PLANE_ENDPOINT` / `BEDROCK_AGENTCORE_DP_ENDPOINT`
   * overrides).
   *
   * @param region - AWS region (defaults to the hardened region resolution).
   * @throws InvalidRegionError if the resolved region is malformed.
   */
  constructor(region?: string) {
    this.region = region ?? process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION ?? DEFAULT_REGION

    this.dataPlaneClient = new BedrockAgentCoreClient({
      region: this.region,
      endpoint: getDataPlaneEndpoint(this.region),
    })
  }

  /**
   * Retrieves an OAuth2 access token from AgentCore Identity.
   * Handles both M2M (immediate), ON_BEHALF_OF_TOKEN_EXCHANGE (immediate) and USER_FEDERATION (polling) flows.
   *
   * @param request - OAuth2 token request parameters
   * @returns OAuth2 access token
   * @throws Error if token retrieval fails or times out
   */
  async getOAuth2Token(request: OAuth2TokenRequest): Promise<string> {
    const command = new GetResourceOauth2TokenCommand({
      resourceCredentialProviderName: request.providerName,
      scopes: request.scopes,
      resources: request.resources,
      audiences: request.audiences,
      oauth2Flow: request.authFlow,
      workloadIdentityToken: request.workloadIdentityToken,
      resourceOauth2ReturnUrl: request.callbackUrl,
      forceAuthentication: request.forceAuthentication,
      sessionUri: request.sessionUri,
      customState: request.customState,
      customParameters: request.customParameters,
    })

    const response = await this.dataPlaneClient.send(command)

    // M2M AND ON_BEHALF_OF_TOKEN_EXCHANGE flow - token returned immediately
    if (response.accessToken) {
      return response.accessToken
    }

    // USER_FEDERATION flow - authorization URL returned
    if (response.authorizationUrl) {
      // Invoke callback if provided
      if (request.onAuthUrl) {
        await request.onAuthUrl(response.authorizationUrl)
      }

      // Subsequent polling requests should reuse the session and never force re-auth.
      const pollRequest: OAuth2TokenRequest = {
        ...request,
        sessionUri: response.sessionUri,
        forceAuthentication: false,
      }

      // Use the injected poller if provided; otherwise the default poller wraps
      // the same single-request logic with the SDK's standard interval/timeout.
      const poller =
        request.tokenPoller ??
        new DefaultApiTokenPoller(response.authorizationUrl, () => this._sendOAuth2Poll(pollRequest))

      return poller.pollForToken()
    }

    throw new Error('Identity service did not return a token or authorization URL')
  }

  /**
   * Issues a single poll request and returns the access token if present.
   */
  private async _sendOAuth2Poll(request: OAuth2TokenRequest): Promise<string | undefined> {
    const command = new GetResourceOauth2TokenCommand({
      resourceCredentialProviderName: request.providerName,
      scopes: request.scopes,
      resources: request.resources,
      audiences: request.audiences,
      oauth2Flow: request.authFlow,
      workloadIdentityToken: request.workloadIdentityToken,
      sessionUri: request.sessionUri,
      resourceOauth2ReturnUrl: request.callbackUrl,
      customState: request.customState,
      customParameters: request.customParameters,
    })

    const response = await this.dataPlaneClient.send(command)
    return response.accessToken
  }

  /**
   * Retrieves an API key from AgentCore Identity token vault.
   *
   * @param request - API key request parameters
   * @returns API key string
   * @throws Error if API key retrieval fails
   */
  async getApiKey(request: ApiKeyRequest): Promise<string> {
    const command = new GetResourceApiKeyCommand({
      resourceCredentialProviderName: request.providerName,
      workloadIdentityToken: request.workloadIdentityToken,
    })

    const response = await this.dataPlaneClient.send(command)

    if (!response.apiKey) {
      throw new Error(`No API key returned for provider: ${request.providerName}`)
    }

    return response.apiKey
  }

  /**
   * Completes a 3LO (three-legged OAuth2) user authentication session.
   *
   * Confirms the user authentication session identified by `sessionUri` so that
   * OAuth2.0 tokens can be obtained for a resource. The user is identified either
   * by the OAuth2 token issued by their identity provider ({@link UserTokenIdentifier})
   * or by the user id used to mint their workload access token ({@link UserIdIdentifier}).
   *
   * @param sessionUri - The authentication session identifier to complete.
   * @param identifier - The user identifier for the session.
   * @throws Error if the identifier discriminant is unrecognised or the call fails.
   */
  async completeResourceTokenAuth(sessionUri: string, identifier: UserIdentifier): Promise<void> {
    const userIdentifier =
      identifier.type === 'userToken' ? { userToken: identifier.userToken } : { userId: identifier.userId }

    const command = new CompleteResourceTokenAuthCommand({
      sessionUri,
      userIdentifier,
    })

    await this.dataPlaneClient.send(command)
  }
}
