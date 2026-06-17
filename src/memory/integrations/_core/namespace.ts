/**
 * Namespace-template resolution shared by the AgentCore Memory integrations.
 *
 * Long-term-memory namespaces are commonly declared as templates such as
 * `support/{actorId}/{sessionId}` and resolved per-call against the active
 * actor/session/strategy. This mirrors the Python SDK's
 * `namespace.format(actorId=..., sessionId=..., memoryStrategyId=...)`
 * substitution used in `integrations/strands/session_manager.py`.
 *
 * It complements the data-plane `namespace.ts` helpers
 * ({@link buildNamespaceParams}) which build the API parameters once a concrete
 * namespace string has been resolved.
 */

/**
 * The template variables substituted by {@link resolveNamespaceTemplate}.
 *
 * Matches the Python SDK's substitution keys. `memoryStrategyId` corresponds to
 * the Python `memoryStrategyId` placeholder (sourced from `strategyId || ''`).
 */
export interface NamespaceTemplateVars {
  /** Substituted for `{actorId}`. */
  actorId?: string | undefined
  /** Substituted for `{sessionId}`. */
  sessionId?: string | undefined
  /**
   * Substituted for `{memoryStrategyId}`. Defaults to the empty string when
   * omitted (mirroring the Python `strategy_id or ""`).
   */
  memoryStrategyId?: string | undefined
}

/** The placeholder tokens recognized in a namespace template. */
const TEMPLATE_TOKENS = ['actorId', 'sessionId', 'memoryStrategyId'] as const

/**
 * Resolves a namespace template by substituting `{actorId}`, `{sessionId}`, and
 * `{memoryStrategyId}` placeholders with the supplied values.
 *
 * Substitution is literal (no recursion): each known placeholder is replaced
 * with its value, or the empty string when the value is omitted. Unknown
 * placeholders are left untouched so that malformed templates surface clearly
 * rather than silently collapsing to an empty namespace.
 *
 * @param template - The namespace template, e.g. `support/{actorId}/{sessionId}`.
 * @param vars - The values to substitute for each placeholder.
 * @returns The resolved namespace string.
 *
 * @example
 * ```typescript
 * resolveNamespaceTemplate('support/{actorId}/{sessionId}', {
 *   actorId: 'user-1',
 *   sessionId: 'sess-9',
 * })
 * // 'support/user-1/sess-9'
 * ```
 */
export function resolveNamespaceTemplate(template: string, vars: NamespaceTemplateVars): string {
  const values: Record<(typeof TEMPLATE_TOKENS)[number], string> = {
    actorId: vars.actorId ?? '',
    sessionId: vars.sessionId ?? '',
    memoryStrategyId: vars.memoryStrategyId ?? '',
  }

  let resolved = template
  for (const token of TEMPLATE_TOKENS) {
    resolved = resolved.split(`{${token}}`).join(values[token])
  }
  return resolved
}
