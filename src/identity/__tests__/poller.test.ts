import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { DefaultApiTokenPoller, DEFAULT_POLLING_INTERVAL_SECONDS, DEFAULT_POLLING_TIMEOUT_SECONDS } from '../poller.js'

describe('DefaultApiTokenPoller', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('exposes the default interval and timeout constants', () => {
    expect(DEFAULT_POLLING_INTERVAL_SECONDS).toBe(5)
    expect(DEFAULT_POLLING_TIMEOUT_SECONDS).toBe(600)
  })

  it('returns the token on the first successful poll', async () => {
    const pollingFunc = vi.fn().mockResolvedValue('ready-token')
    const poller = new DefaultApiTokenPoller('https://auth.example.com', pollingFunc)

    const promise = poller.pollForToken()
    await vi.advanceTimersByTimeAsync(5000)
    const token = await promise

    expect(token).toBe('ready-token')
    expect(pollingFunc).toHaveBeenCalledTimes(1)
  })

  it('keeps polling until a token is returned', async () => {
    const pollingFunc = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce('eventual-token')
    const poller = new DefaultApiTokenPoller('https://auth.example.com', pollingFunc)

    const promise = poller.pollForToken()
    await vi.advanceTimersByTimeAsync(15000)
    const token = await promise

    expect(token).toBe('eventual-token')
    expect(pollingFunc).toHaveBeenCalledTimes(3)
  })

  it('times out after the configured timeout', async () => {
    const pollingFunc = vi.fn().mockResolvedValue(undefined)
    const poller = new DefaultApiTokenPoller('https://auth.example.com', pollingFunc)

    const promise = poller.pollForToken()
    const advance = vi.advanceTimersByTimeAsync(600000)

    await expect(promise).rejects.toThrow('Polling timed out after 600 seconds')
    await advance
  })

  it('honours a custom interval and timeout', async () => {
    const pollingFunc = vi.fn().mockResolvedValue(undefined)
    const poller = new DefaultApiTokenPoller('https://auth.example.com', pollingFunc, 1, 3)

    const promise = poller.pollForToken()
    const advance = vi.advanceTimersByTimeAsync(3000)

    await expect(promise).rejects.toThrow('Polling timed out after 3 seconds')
    await advance
  })
})
