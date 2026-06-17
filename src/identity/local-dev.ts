/**
 * LOCAL-DEVELOPMENT-ONLY workload-identity bootstrap.
 *
 * This is the SOLE place in the Identity SDK where the AgentCore control plane is
 * used (via `@aws-sdk/client-bedrock-agentcore-control`). It exists purely to make
 * the OAuth2/API-key HOFs usable on a developer's machine, where no workload access
 * token is injected by the AgentCore runtime.
 *
 * When running inside the AgentCore runtime (or any container/managed runtime) the
 * workload access token is provided via request headers/context and this module is
 * never imported — the control-plane client is loaded lazily, only when the bootstrap
 * actually runs, so normal in-runtime usage never pulls it in.
 *
 * Do NOT add other control-plane operations here. The credential-provider CRUD
 * remains an intentional carve-out and is not ported.
 *
 * Parity: mirrors the Python SDK's `_set_up_local_auth` / `_get_workload_access_token`.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve as resolvePath } from 'node:path'
import { randomUUID } from 'node:crypto'
import { BedrockAgentCoreClient, GetWorkloadAccessTokenForUserIdCommand } from '@aws-sdk/client-bedrock-agentcore'
import { DEFAULT_REGION, getControlPlaneEndpoint, getDataPlaneEndpoint } from '../_utils/endpoints.js'

/** File (in the current working directory) persisting the local-dev workload identity. */
const LOCAL_CONFIG_FILE = '.agentcore.json'

/**
 * Guidance error thrown when no workload access token is available while running
 * inside a container/managed runtime, where local-dev bootstrap must not happen.
 */
const IN_CONTAINER_GUIDANCE =
  'Workload access token has not been set. If invoking agent runtime via SIGV4 inbound auth, ' +
  'please specify the X-Amzn-Bedrock-AgentCore-Runtime-User-Id header and retry. ' +
  'For details, see https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-oauth.html'

/**
 * Shape of the persisted local-dev config file.
 */
interface LocalDevConfig {
  workload_identity_name?: string
  user_id?: string
}

/**
 * Determines whether the process is running inside a container or managed runtime.
 *
 * Mirrors the Python SDK, which treats `DOCKER_CONTAINER=1` as the signal. We also
 * treat the presence of `/.dockerenv` as a container indicator for robustness.
 *
 * @returns `true` when running inside a container/managed runtime.
 */
export function isRunningInContainer(): boolean {
  if (process.env.DOCKER_CONTAINER === '1') {
    return true
  }
  try {
    return existsSync('/.dockerenv')
  } catch {
    return false
  }
}

/**
 * Throws the in-container guidance error explaining that a workload access token
 * (or the runtime user-id header) is required when running inside a container.
 *
 * @throws Error always.
 */
export function throwInContainerGuidanceError(): never {
  throw new Error(IN_CONTAINER_GUIDANCE)
}

/**
 * Bootstraps a local-development workload identity and returns a workload access token.
 *
 * Reads/writes `.agentcore.json` in the current working directory (parity with the
 * Python SDK). If a workload identity name is not already persisted, one is created
 * via the control-plane `CreateWorkloadIdentity`. A random 8-char user id is minted
 * if absent. A user-scoped workload access token is then obtained via the
 * data-plane `GetWorkloadAccessTokenForUserId` (matching the Python SDK, whose
 * local bootstrap requests a user-scoped token so 3LO/USER_FEDERATION flows work).
 *
 * This MUST only be called when not running inside a container — callers are
 * responsible for the container check (see {@link isRunningInContainer}).
 *
 * @param region - AWS region for the control/data-plane clients. Defaults to the
 *   hardened region resolution.
 * @returns The bootstrapped workload access token.
 * @throws Error if the token cannot be obtained.
 */
export async function setUpLocalAuth(region?: string): Promise<string> {
  // Lazy import: the control-plane client is only loaded on the local-dev path,
  // so normal in-runtime usage never pulls it in.
  const { CreateWorkloadIdentityCommand, BedrockAgentCoreControlClient } =
    await import('@aws-sdk/client-bedrock-agentcore-control')

  const resolvedRegion = region ?? process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION ?? DEFAULT_REGION

  const configPath = resolvePath(process.cwd(), LOCAL_CONFIG_FILE)
  let config: LocalDevConfig = {}
  if (existsSync(configPath)) {
    try {
      const raw = readFileSync(configPath, 'utf-8')
      config = (JSON.parse(raw) as LocalDevConfig) ?? {}
    } catch {
      // Ignore unreadable/corrupt config and fall through to (re)bootstrap.
    }
  }

  let workloadIdentityName = config.workload_identity_name
  if (!workloadIdentityName) {
    const cpClient = new BedrockAgentCoreControlClient({
      region: resolvedRegion,
      endpoint: getControlPlaneEndpoint(resolvedRegion),
    })
    const name = `workload-${randomUUID().replace(/-/g, '').slice(0, 8)}`
    const createResponse = await cpClient.send(
      new CreateWorkloadIdentityCommand({ name, allowedResourceOauth2ReturnUrls: [] })
    )
    workloadIdentityName = createResponse.name
    if (!workloadIdentityName) {
      throw new Error('Failed to create local-dev workload identity: no name returned')
    }
  }

  let userId = config.user_id
  if (!userId) {
    userId = randomUUID().replace(/-/g, '').slice(0, 8)
  }

  // Best-effort persistence so subsequent local runs reuse the same identity.
  try {
    const next: LocalDevConfig = { workload_identity_name: workloadIdentityName, user_id: userId }
    writeFileSync(configPath, JSON.stringify(next, null, 2), 'utf-8')
  } catch {
    // Non-fatal: we can still mint a token without persisting.
  }

  const dpClient = new BedrockAgentCoreClient({
    region: resolvedRegion,
    endpoint: getDataPlaneEndpoint(resolvedRegion),
  })
  const tokenResponse = await dpClient.send(
    new GetWorkloadAccessTokenForUserIdCommand({ workloadName: workloadIdentityName, userId })
  )

  if (!tokenResponse.workloadAccessToken) {
    throw new Error('Failed to obtain local-dev workload access token')
  }

  return tokenResponse.workloadAccessToken
}

/**
 * Resolves a workload access token for the wrapper HOFs.
 *
 * Resolution order:
 * 1. Use the provided token (from wrapper config or RequestContext) if present.
 * 2. Otherwise, if NOT running inside a container, bootstrap a local-dev workload
 *    identity and return its token.
 * 3. Otherwise (in a container with no token), throw the guidance error.
 *
 * @param existingToken - The token from wrapper config or RequestContext, if any.
 * @param region - AWS region passed through to the local-dev bootstrap.
 * @returns A usable workload access token.
 * @throws Error with runtime guidance when in a container with no token.
 */
export async function resolveWorkloadAccessToken(existingToken: string | undefined, region?: string): Promise<string> {
  if (existingToken) {
    return existingToken
  }

  if (isRunningInContainer()) {
    throwInContainerGuidanceError()
  }

  return setUpLocalAuth(region)
}
