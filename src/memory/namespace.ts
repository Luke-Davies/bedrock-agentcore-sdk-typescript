/**
 * Namespace utilities for the Bedrock AgentCore Memory data plane.
 *
 * Ported from the Python SDK's `_utils/namespace.py`, limited to the
 * data-plane helpers used by long-term-memory retrieval. Control-plane
 * namespace-template resolution is intentionally omitted.
 */

/**
 * The namespace kwargs for a data-plane API call: exactly one of `namespace`
 * (exact match) or `namespacePath` (hierarchical path prefix).
 */
export type NamespaceParams = { namespace: string } | { namespacePath: string }

/**
 * Builds the namespace parameters for a data-plane API call.
 *
 * Exactly one of `namespace` (exact match) or `namespacePath` (hierarchical
 * path prefix) must be provided. Wildcards (`*`) are not supported in either
 * field.
 *
 * @param namespace - Exact-match namespace.
 * @param namespacePath - Hierarchical path-prefix namespace.
 * @returns Either `{ namespace }` or `{ namespacePath }`.
 * @throws Error if both arguments are provided, neither is provided, or the
 *   provided value contains a wildcard.
 */
export function buildNamespaceParams(namespace?: string, namespacePath?: string): NamespaceParams {
  if (namespace !== undefined && namespacePath !== undefined) {
    throw new Error("'namespace' and 'namespacePath' are mutually exclusive.")
  }
  if (namespace === undefined && namespacePath === undefined) {
    throw new Error("At least one of 'namespace' or 'namespacePath' must be provided.")
  }

  const value = namespace !== undefined ? namespace : (namespacePath as string)
  if (value.includes('*')) {
    throw new Error('Wildcards (*) are not supported in namespaces.')
  }

  if (namespace !== undefined) {
    return { namespace }
  }
  return { namespacePath: namespacePath as string }
}

/**
 * Collapses the deprecated `namespacePrefix` argument into `namespace`.
 *
 * `namespacePrefix` is a deprecated alias for `namespace`; during the service
 * redesign's grace period `namespace` preserves the pre-redesign string-prefix
 * behavior, so migrating `namespacePrefix` callers to `namespace` keeps results
 * identical. Unlike the Python SDK this does not emit any warning by default to
 * avoid console noise.
 *
 * @param namespacePrefix - The deprecated alias value, if any.
 * @param namespace - The preferred `namespace` value, if any.
 * @returns The effective `namespace` value, or `undefined` if neither was
 *   provided (the caller supplied `namespacePath` instead).
 * @throws Error if both `namespacePrefix` and `namespace` are provided.
 */
export function resolveNamespacePrefixDeprecation(namespacePrefix?: string, namespace?: string): string | undefined {
  if (namespacePrefix !== undefined && namespace !== undefined) {
    throw new Error("'namespace' and 'namespacePrefix' (deprecated) are mutually exclusive.")
  }
  if (namespacePrefix !== undefined) {
    return namespacePrefix
  }
  return namespace
}
