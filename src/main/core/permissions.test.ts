import { describe, expect, it, vi } from 'vitest'
import {
  checkMihomoCorePermissions,
  grantTunPermissions,
  hasLinuxTunCapabilities,
  validateCorePath
} from './permissions'

const { execFile } = vi.hoisted(() => ({ execFile: vi.fn() }))
vi.mock('child_process', () => ({ execFile }))
vi.mock('electron', () => ({ dialog: {}, ipcMain: {} }))
vi.mock('../config', () => ({
  getControledMihomoConfig: vi.fn(),
  patchControledMihomoConfig: vi.fn()
}))
vi.mock('../utils/dirs', () => ({ mihomoCorePath: () => '/usr/bin/mihomomo' }))
vi.mock('../utils/logger', () => ({
  managerLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))
vi.mock('../../shared/i18n', () => ({ default: { t: (key: string) => key } }))

describe('Linux kernel capabilities', () => {
  it('requires all effective and permitted capabilities on the installed binary', () => {
    expect(
      hasLinuxTunCapabilities(
        '/usr/bin/mihomomo cap_net_bind_service,cap_net_admin,cap_net_raw=ep\n'
      )
    ).toBe(true)
    expect(hasLinuxTunCapabilities('/usr/bin/mihomo cap_net_admin,cap_net_raw=ep')).toBe(false)
    expect(hasLinuxTunCapabilities('/usr/bin/mihomomo cap_net_admin=ep')).toBe(false)
  })

  it('reports the pacman repair path without mutating privileges', async () => {
    execFile.mockImplementation((_file, _args, _options, callback) =>
      callback(null, { stdout: '', stderr: '' })
    )
    expect(await checkMihomoCorePermissions()).toBe(false)
    await expect(grantTunPermissions()).rejects.toThrow('sudo pacman -S mihomo')
  })

  it('accepts the installed package capabilities', async () => {
    execFile.mockImplementation((_file, _args, _options, callback) =>
      callback(null, {
        stdout: '/usr/bin/mihomomo cap_net_bind_service,cap_net_admin,cap_net_raw=ep',
        stderr: ''
      })
    )
    expect(await checkMihomoCorePermissions()).toBe(true)
    await expect(grantTunPermissions()).resolves.toBeUndefined()
  })

  it('rejects alternate core paths', () => {
    expect(() => validateCorePath('/usr/bin/mihomomo')).not.toThrow()
    expect(() => validateCorePath('/usr/bin/mihomo')).toThrow()
    expect(() => validateCorePath('/tmp/mihomomo')).toThrow()
  })
})
