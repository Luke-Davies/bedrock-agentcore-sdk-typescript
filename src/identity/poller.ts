/**
 * Token polling for OAuth2 USER_FEDERATION flows.
 *
 * Provides the {@link TokenPoller} abstraction and its default implementation,
 * {@link DefaultApiTokenPoller}, mirroring the Python SDK's `TokenPoller` ABC and
 * `_DefaultApiTokenPoller`.
 */

import type { TokenPoller } from './types.js'

/** Default interval between poll attempts, in seconds. */
export const DEFAULT_POLLING_INTERVAL_SECONDS = 5

/** Default total polling timeout, in seconds. */
export const DEFAULT_POLLING_TIMEOUT_SECONDS = 600

/**
 * Default {@link TokenPoller} implementation.
 *
 * Repeatedly invokes the supplied polling function on a fixed interval until it
 * returns a non-null token or the timeout elapses. Behaviour is identical to the
 * polling logic previously inlined in `IdentityClient`.
 */
export class DefaultApiTokenPoller implements TokenPoller {
  private readonly _authUrl: string
  private readonly _pollingFunc: () => Promise<string | undefined>
  private readonly _intervalSeconds: number
  private readonly _timeoutSeconds: number

  /**
   * Creates a new {@link DefaultApiTokenPoller}.
   *
   * @param authUrl - The authorization URL being polled (used for diagnostics).
   * @param pollingFunc - Function invoked on each tick; resolves with the token
   *   when available, or `undefined`/null to keep polling.
   * @param intervalSeconds - Interval between poll attempts. Defaults to
   *   {@link DEFAULT_POLLING_INTERVAL_SECONDS}.
   * @param timeoutSeconds - Total polling timeout. Defaults to
   *   {@link DEFAULT_POLLING_TIMEOUT_SECONDS}.
   */
  constructor(
    authUrl: string,
    pollingFunc: () => Promise<string | undefined>,
    intervalSeconds: number = DEFAULT_POLLING_INTERVAL_SECONDS,
    timeoutSeconds: number = DEFAULT_POLLING_TIMEOUT_SECONDS
  ) {
    this._authUrl = authUrl
    this._pollingFunc = pollingFunc
    this._intervalSeconds = intervalSeconds
    this._timeoutSeconds = timeoutSeconds
  }

  /**
   * Polls for the token until it becomes available or the timeout elapses.
   *
   * @returns The OAuth2 access token once the user completes authorization.
   * @throws Error if polling times out.
   */
  async pollForToken(): Promise<string> {
    const startTime = Date.now()
    const intervalMs = this._intervalSeconds * 1000
    const timeoutMs = this._timeoutSeconds * 1000

    while (Date.now() - startTime < timeoutMs) {
      await new Promise((resolve) => globalThis.setTimeout(resolve, intervalMs))

      const token = await this._pollingFunc()
      if (token) {
        return token
      }
    }

    throw new Error(
      `Polling timed out after ${this._timeoutSeconds} seconds. User may not have completed authorization.`
    )
  }
}
