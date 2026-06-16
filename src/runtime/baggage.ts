/**
 * Parse W3C `baggage` headers into a key/value map.
 *
 * Ported from the Python SDK (`bedrock_agentcore.config_bundle.baggage._extract_baggage`)
 * to keep baggage extraction behavior in parity across SDKs. Only the first
 * value encountered for each key is retained.
 *
 * @see https://www.w3.org/TR/baggage/
 */

/**
 * Parse a W3C `baggage` header value into a map of decoded key/value pairs.
 *
 * Semantics (ported from the Python SDK):
 * - Split the header value on commas; each entry is `key=value` optionally
 *   followed by a `;properties` suffix, which is stripped.
 * - The key is trimmed only; the value is trimmed and percent-decoded
 *   (`%XX` → character). Per the W3C baggage spec keys are tokens and are not
 *   percent-encoded, matching the Python SDK which decodes only the value.
 * - Entries with no `=`, an empty key, or an empty value are skipped.
 * - A multi-value header (array) is processed in order; the first decoded value
 *   for a given key wins.
 *
 * @param headerValue - Raw `baggage` header value(s), or undefined when absent
 * @returns Map of decoded baggage keys to their first decoded value
 */
export function parseBaggageHeader(headerValue: string | string[] | undefined): Map<string, string> {
  const result = new Map<string, string>()
  if (headerValue === undefined) {
    return result
  }

  const values = Array.isArray(headerValue) ? headerValue : [headerValue]
  for (const value of values) {
    for (const rawItem of value.split(',')) {
      const item = rawItem.trim()
      if (!item) {
        continue
      }
      const eqIndex = item.indexOf('=')
      if (eqIndex === -1) {
        // Malformed entry (no '='); skip.
        continue
      }

      // Keys are tokens (not percent-encoded) per the W3C baggage spec; trim only.
      const entryKey = item.slice(0, eqIndex).trim()
      if (!entryKey) {
        // Empty key; skip.
        continue
      }

      // Strip per-entry properties (the ';property=value' suffix) before decoding.
      const rawValue = item.slice(eqIndex + 1).split(';')[0] ?? ''
      const entryValue = decodeBaggageComponent(rawValue.trim())
      if (!entryValue) {
        // Empty value; skip.
        continue
      }

      // First value for a given key wins.
      if (!result.has(entryKey)) {
        result.set(entryKey, entryValue)
      }
    }
  }

  return result
}

/**
 * Percent-decode a baggage key or value, falling back to the raw component when
 * the value is not validly percent-encoded.
 *
 * @param component - Trimmed key or value component
 * @returns Decoded component
 */
function decodeBaggageComponent(component: string): string {
  try {
    return decodeURIComponent(component)
  } catch {
    // Not validly percent-encoded — preserve the raw component.
    return component
  }
}
