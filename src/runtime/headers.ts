/**
 * Header allowlist rules for forwarding incoming request headers to agent code.
 *
 * Ported from the Python SDK (bedrock_agentcore.runtime.models) to keep the
 * runtime header allowlist behavior in parity across SDKs.
 *
 * @see https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-header-allowlist.html
 */

/**
 * Lowercased header name prefix reserved for the legacy custom-header forwarding
 * convention. Headers with this prefix bypass the `x-amzn-` restriction.
 */
const CUSTOM_HEADER_PREFIX_LOWER = 'x-amzn-bedrock-agentcore-runtime-custom-'

/**
 * Headers that cannot be forwarded to agent code.
 *
 * All entries are lowercased so membership checks can be performed against a
 * lowercased header name. This list is a faithful port of the Python SDK's
 * `RESTRICTED_HEADERS` set and includes HTTP/2 pseudo-headers (`:method`, etc.)
 * and the WebSocket `Sec-*` handshake headers.
 *
 * @see https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-header-allowlist.html
 */
export const RESTRICTED_HEADERS: ReadonlySet<string> = new Set(
  [
    // Authentication & Authorization
    'Proxy-Authorization',
    'WWW-Authenticate',
    // Content Negotiation
    'Accept',
    'Accept-Charset',
    'Accept-Encoding',
    'Accept-Language',
    'Content-Type',
    'Content-Length',
    'Content-Encoding',
    'Content-Language',
    'Content-Location',
    'Content-Range',
    // Caching
    'Cache-Control',
    'ETag',
    'Expires',
    'If-Match',
    'If-Modified-Since',
    'If-None-Match',
    'If-Range',
    'If-Unmodified-Since',
    'Last-Modified',
    'Pragma',
    'Vary',
    // Connection Management
    'Connection',
    'Keep-Alive',
    'Proxy-Connection',
    'Upgrade',
    // Request Context
    'Host',
    'User-Agent',
    'Referer',
    'From',
    // Range / Transfer
    'Range',
    'Accept-Ranges',
    'Transfer-Encoding',
    'TE',
    'Trailer',
    // Server Information
    'Server',
    'Date',
    'Location',
    'Retry-After',
    // Cookies
    'Set-Cookie',
    'Cookie',
    // Security
    'Content-Security-Policy',
    'Content-Security-Policy-Report-Only',
    'Strict-Transport-Security',
    'X-Content-Type-Options',
    'X-Frame-Options',
    'X-XSS-Protection',
    'Referrer-Policy',
    'Permissions-Policy',
    'Cross-Origin-Embedder-Policy',
    'Cross-Origin-Opener-Policy',
    'Cross-Origin-Resource-Policy',
    // CORS
    'Access-Control-Allow-Origin',
    'Access-Control-Allow-Methods',
    'Access-Control-Allow-Headers',
    'Access-Control-Allow-Credentials',
    'Access-Control-Expose-Headers',
    'Access-Control-Max-Age',
    'Access-Control-Request-Method',
    'Access-Control-Request-Headers',
    'Origin',
    // Client Hints
    'Accept-CH',
    'Accept-CH-Lifetime',
    'DPR',
    'Width',
    'Viewport-Width',
    'Downlink',
    'ECT',
    'RTT',
    'Save-Data',
    // Experimental / Proposed
    'Clear-Site-Data',
    'Feature-Policy',
    'Expect-CT',
    'Public-Key-Pins',
    'Public-Key-Pins-Report-Only',
    // Proxy
    'Via',
    'Forwarded',
    'X-Forwarded-For',
    'X-Forwarded-Host',
    'X-Forwarded-Proto',
    'X-Real-IP',
    'X-Requested-With',
    'X-CSRF-Token',
    // IP Spoofing / URL Manipulation
    'True-Client-IP',
    'X-Client-IP',
    'X-Cluster-Client-IP',
    'X-Originating-IP',
    'X-Source-IP',
    'X-Original-URL',
    'X-Original-Host',
    'X-Rewrite-URL',
    // CDN / Proxy
    'CF-Ray',
    'CF-Connecting-IP',
    'X-Amz-Cf-Id',
    'X-Cache',
    'X-Served-By',
    // HTTP/2 Pseudo Headers
    ':method',
    ':path',
    ':scheme',
    ':authority',
    ':status',
    // Server Push
    'Link',
    // WebSocket
    'Sec-WebSocket-Key',
    'Sec-WebSocket-Accept',
    'Sec-WebSocket-Version',
    'Sec-WebSocket-Protocol',
    'Sec-WebSocket-Extensions',
  ].map((h) => h.toLowerCase())
)

/**
 * Determine whether a header may be forwarded to agent code.
 *
 * Rules (ported from the AgentCore runtime header allowlist):
 * - Not in the restricted headers list.
 * - Does not start with `x-amz-` (reserved for AWS SigV4 signing).
 * - Does not start with `x-amzn-` unless it starts with the legacy
 *   `X-Amzn-Bedrock-AgentCore-Runtime-Custom-` prefix.
 *
 * @param name - Raw header name (any casing)
 * @returns True if the header is forwardable
 */
export function isForwardableHeader(name: string): boolean {
  const lower = name.toLowerCase()
  if (RESTRICTED_HEADERS.has(lower)) {
    return false
  }
  if (lower.startsWith('x-amz-')) {
    return false
  }
  if (lower.startsWith('x-amzn-') && !lower.startsWith(CUSTOM_HEADER_PREFIX_LOWER)) {
    return false
  }
  return true
}
