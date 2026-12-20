import { describe, expect, it } from 'vitest'

describe('Linux DNS integration', () => {
  it('keeps DNS operations application-owned on Linux', async () => {
    const { setPublicDNS, recoverDNS } = await import('./dns')
    await expect(setPublicDNS()).resolves.toBeUndefined()
    await expect(recoverDNS({ timeout: 3000 })).resolves.toBeUndefined()
  })
})
