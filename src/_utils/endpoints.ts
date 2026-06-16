/**
 * Utility functions for constructing and validating AWS service endpoints.
 */

/**
 * Environment variables for overriding the data plane endpoint.
 *
 * `BEDROCK_AGENTCORE_DATA_PLANE_ENDPOINT` is canonical for this SDK;
 * `BEDROCK_AGENTCORE_DP_ENDPOINT` is accepted as an alias for parity with the
 * Python SDK.
 */
const DP_ENDPOINT_ENV = 'BEDROCK_AGENTCORE_DATA_PLANE_ENDPOINT'
const DP_ENDPOINT_ENV_ALIAS = 'BEDROCK_AGENTCORE_DP_ENDPOINT'

/**
 * Environment variables for overriding the control plane endpoint.
 *
 * `BEDROCK_AGENTCORE_CONTROL_PLANE_ENDPOINT` is canonical; `BEDROCK_AGENTCORE_CP_ENDPOINT`
 * is accepted as an alias for parity with the Python SDK.
 */
const CP_ENDPOINT_ENV = 'BEDROCK_AGENTCORE_CONTROL_PLANE_ENDPOINT'
const CP_ENDPOINT_ENV_ALIAS = 'BEDROCK_AGENTCORE_CP_ENDPOINT'

/**
 * Default region used when none is provided via config or environment.
 *
 * Resolution order: `AWS_REGION`, then `AWS_DEFAULT_REGION`, then `us-west-2`.
 */
export const DEFAULT_REGION = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'us-west-2'

/**
 * Pattern for well-formed AWS region names (e.g. `us-east-1`, `eu-west-2`,
 * `cn-north-1`, `us-gov-west-1`).
 *
 * Anchored with `^`/`$` (no `m` flag) so a trailing newline cannot bypass the
 * check — closing the SSRF vector where a crafted region value redirects API
 * calls to a non-AWS host.
 */
const VALID_REGION_PATTERN = /^[a-z]{2}(-[a-z]+)+-\d+$/

/** AWS domains a constructed endpoint hostname must end with. */
const AWS_DOMAINS = ['.amazonaws.com', '.amazonaws.com.cn', '.api.aws'] as const

/**
 * Raised when an invalid AWS region string is provided.
 *
 * This prevents SSRF attacks where a crafted region value (e.g.
 * `x@attacker.com:443/#`) could redirect SDK API calls to a non-AWS host.
 */
export class InvalidRegionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidRegionError'
  }
}

/**
 * Validates that a region string is a well-formed AWS region name.
 *
 * @param region - The region string to validate.
 * @returns The validated region string (unchanged).
 * @throws {@link InvalidRegionError} If the region is empty or malformed.
 */
export function validateRegion(region: string): string {
  if (!region || region.trim() === '') {
    throw new InvalidRegionError('Region cannot be empty')
  }
  if (!VALID_REGION_PATTERN.test(region)) {
    throw new InvalidRegionError(
      `Invalid AWS region: '${region}'. Region must match a pattern like 'us-east-1', 'eu-west-2', or 'cn-north-1'.`
    )
  }
  return region
}

/**
 * Defense-in-depth check that a constructed endpoint URL resolves to an AWS
 * host, catching URL manipulation even if region validation is somehow bypassed.
 *
 * Only applied to endpoints this SDK constructs from a region — explicit
 * environment-variable overrides are intentionally not subjected to this check
 * so developers can point at custom or local endpoints (e.g. `localhost`).
 */
function validateConstructedEndpoint(url: string): string {
  let hostname: string
  try {
    hostname = new URL(url).hostname
  } catch {
    throw new InvalidRegionError(`Constructed endpoint is not a valid URL: '${url}'`)
  }
  if (!AWS_DOMAINS.some((domain) => hostname.endsWith(domain))) {
    throw new InvalidRegionError(`Constructed endpoint resolves to non-AWS host: '${hostname}'`)
  }
  return url
}

/** Returns the first non-empty endpoint override from the given env vars. */
function getEndpointOverride(primary: string, alias: string): string | undefined {
  return process.env[primary] || process.env[alias] || undefined
}

/**
 * Gets the data plane endpoint for the Bedrock AgentCore service.
 *
 * The endpoint can be overridden with the `BEDROCK_AGENTCORE_DATA_PLANE_ENDPOINT`
 * (or `BEDROCK_AGENTCORE_DP_ENDPOINT`) environment variable, in which case the
 * override is returned verbatim (allowing custom/local endpoints). Otherwise the
 * region is validated and the standard AWS endpoint is constructed and verified.
 *
 * @param region - AWS region (e.g. `'us-west-2'`).
 * @returns Full HTTPS endpoint URL.
 * @throws {@link InvalidRegionError} If no override is set and the region is invalid.
 *
 * @example
 * ```typescript
 * getDataPlaneEndpoint('us-west-2')
 * // 'https://bedrock-agentcore.us-west-2.amazonaws.com'
 * ```
 */
export function getDataPlaneEndpoint(region: string = DEFAULT_REGION): string {
  const override = getEndpointOverride(DP_ENDPOINT_ENV, DP_ENDPOINT_ENV_ALIAS)
  if (override) {
    return override
  }
  validateRegion(region)
  return validateConstructedEndpoint(`https://bedrock-agentcore.${region}.amazonaws.com`)
}

/**
 * Gets the control plane endpoint for the Bedrock AgentCore service.
 *
 * Overridable with `BEDROCK_AGENTCORE_CONTROL_PLANE_ENDPOINT` (or
 * `BEDROCK_AGENTCORE_CP_ENDPOINT`); otherwise constructed from the validated region.
 *
 * @param region - AWS region (e.g. `'us-west-2'`).
 * @returns Full HTTPS endpoint URL.
 * @throws {@link InvalidRegionError} If no override is set and the region is invalid.
 */
export function getControlPlaneEndpoint(region: string = DEFAULT_REGION): string {
  const override = getEndpointOverride(CP_ENDPOINT_ENV, CP_ENDPOINT_ENV_ALIAS)
  if (override) {
    return override
  }
  validateRegion(region)
  return validateConstructedEndpoint(`https://bedrock-agentcore-control.${region}.amazonaws.com`)
}
