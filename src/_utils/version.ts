/**
 * Resolves the installed SDK version for telemetry (User-Agent) purposes.
 */
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

/**
 * Best-effort resolution of the SDK version from the nearest package.json.
 *
 * The relative depth from this module to the package root differs between the
 * source tree (`src/_utils`) and the compiled output (`dist/src/_utils`), so we
 * try a few candidate paths and fall back to `'unknown'` (mirroring the Python
 * SDK) if none resolve.
 */
function resolveSdkVersion(): string {
  for (const candidate of ['../../package.json', '../../../package.json']) {
    try {
      const pkg = require(candidate) as { name?: string; version?: string }
      if (pkg.name === 'bedrock-agentcore' && typeof pkg.version === 'string') {
        return pkg.version
      }
    } catch {
      // Try the next candidate path.
    }
  }
  return 'unknown'
}

/**
 * The installed `bedrock-agentcore` version, or `'unknown'` if it cannot be
 * determined (e.g. during certain development setups).
 */
export const SDK_VERSION = resolveSdkVersion()
