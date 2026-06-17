import { HttpRequest } from '@aws-sdk/protocol-http'
import { SignatureV4 } from '@aws-sdk/signature-v4'
import { Sha256 } from '@aws-crypto/sha256-js'
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { SigV4FetchOptions } from './types.js'

/** AWS service name for AgentCore SigV4 signing. */
const SERVICE_NAME = 'bedrock-agentcore'

/**
 * Normalizes a {@link RequestInit} `headers` value (which may be a `Headers`
 * instance, an array of tuples, or a plain object) into a flat record.
 *
 * @param headers - The headers to normalize. May be `undefined`.
 * @returns A plain record of header name to value.
 *
 * @internal
 */
function _normalizeHeaders(headers: HeadersInit | undefined): Record<string, string> {
  const result: Record<string, string> = {}
  if (!headers) {
    return result
  }
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      result[key] = value
    })
  } else if (Array.isArray(headers)) {
    for (const [key, value] of headers) {
      result[key] = value
    }
  } else {
    for (const [key, value] of Object.entries(headers)) {
      result[key] = value
    }
  }
  return result
}

/**
 * Reads a {@link RequestInit} body into a string suitable for SigV4 body
 * hashing. Only the body shapes the MCP streamable-HTTP transport emits
 * (string, `Uint8Array`, or absent) are handled; other shapes are passed
 * through unchanged for fetch while being hashed as their string form.
 *
 * @param body - The request body. May be `null` or `undefined`.
 * @returns The body as a string, or `undefined` when there is no body.
 *
 * @internal
 */
function _bodyToString(body: BodyInit | null | undefined): string | undefined {
  if (body === undefined || body === null) {
    return undefined
  }
  if (typeof body === 'string') {
    return body
  }
  if (body instanceof Uint8Array) {
    return new TextDecoder().decode(body)
  }
  // Fall back to string coercion for any other (uncommon) body shape. The MCP
  // streamable-HTTP transport sends string JSON-RPC payloads, so this branch is
  // not expected in practice.
  return String(body)
}

/**
 * Creates a {@link FetchLike} implementation that AWS SigV4-signs every request
 * before delegating to the global `fetch`.
 *
 * This is intended to be passed as the `fetch` option of the MCP
 * `StreamableHTTPClientTransport`, so that both the POST message requests and
 * the GET Server-Sent-Events requests it issues are signed for the
 * `bedrock-agentcore` service.
 *
 * Credentials are resolved from the provider on every request, allowing
 * short-lived credentials to refresh between calls.
 *
 * @param options - Region and credentials provider used for signing.
 * @returns A signing fetch function.
 *
 * @example
 * ```typescript
 * const signedFetch = createSigV4Fetch({
 *   region: 'us-west-2',
 *   credentialsProvider: defaultProvider(),
 * })
 * const transport = new StreamableHTTPClientTransport(url, { fetch: signedFetch })
 * ```
 */
export function createSigV4Fetch(options: SigV4FetchOptions): FetchLike {
  const { region, credentialsProvider } = options

  return async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? new URL(input) : input
    const method = (init?.method ?? 'GET').toUpperCase()
    const headers = _normalizeHeaders(init?.headers)

    // `host` is required by SigV4 and must reflect the target host.
    headers['host'] = url.host

    const bodyString = _bodyToString(init?.body)

    const httpRequest = new HttpRequest({
      protocol: url.protocol,
      hostname: url.hostname,
      ...(url.port ? { port: Number(url.port) } : {}),
      path: url.pathname,
      query: Object.fromEntries(url.searchParams.entries()),
      method,
      headers,
      ...(bodyString !== undefined ? { body: bodyString } : {}),
    })

    const credentials = await credentialsProvider()
    if (!credentials) {
      throw new Error('No AWS credentials found for SigV4 signing')
    }

    const signer = new SignatureV4({
      credentials,
      region,
      service: SERVICE_NAME,
      sha256: Sha256,
    })

    const signed = await signer.sign(httpRequest)

    return globalThis.fetch(url, {
      ...init,
      method,
      headers: signed.headers,
      ...(bodyString !== undefined ? { body: bodyString } : {}),
    })
  }
}
