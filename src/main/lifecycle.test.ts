import { EventEmitter } from 'events'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

const h = vi.hoisted(() => ({
  app: null as unknown as EventEmitter & {
    exit: ReturnType<typeof vi.fn>
    disableHardwareAcceleration: ReturnType<typeof vi.fn>
    whenReady: () => Promise<void>
  },
  configPath: '',
  powerMonitor: null as unknown as EventEmitter,
  windows: [] as { options: Record<string, unknown>; window: EventEmitter }[],
  legacyElectron: false,
  disableSysProxySync: vi.fn(),
  stopCoreForExit: vi.fn(),
  stopSSIDCheck: vi.fn(),
  closeTrafficUsage: vi.fn(),
  stopMonitor: vi.fn()
}))

vi.mock('electron', async () => {
  const { EventEmitter } = await import('events')
  h.app = Object.assign(new EventEmitter(), {
    exit: vi.fn(),
    disableHardwareAcceleration: vi.fn(),
    whenReady: (): Promise<void> => Promise.resolve()
  })
  h.powerMonitor = new EventEmitter()
  class BaseWindow extends EventEmitter {
    constructor(options: Record<string, unknown>) {
      super()
      h.windows.push({ options, window: this })
    }
  }
  // Electron 22, used for the Windows 7 build, has no BaseWindow.
  return {
    app: h.app,
    powerMonitor: h.powerMonitor,
    get BaseWindow() {
      return h.legacyElectron ? undefined : BaseWindow
    }
  }
})
vi.mock('./core/manager', () => ({
  stopCoreForExit: h.stopCoreForExit,
  cleanupCoreWatcher: vi.fn()
}))
vi.mock('./core/admin', () => ({ primeAdminPrivilegesCache: vi.fn() }))
vi.mock('./sys/sysproxy', () => ({
  triggerSysProxy: vi.fn(() => Promise.resolve()),
  disableSysProxySync: h.disableSysProxySync
}))
vi.mock('./sys/ssid', () => ({ stopSSIDCheck: h.stopSSIDCheck }))
vi.mock('./traffic/recorder', () => ({ closeTrafficUsage: h.closeTrafficUsage }))
vi.mock('./resolve/trafficMonitor', () => ({ stopMonitor: h.stopMonitor }))
vi.mock('./utils/dirs', () => ({
  exePath: () => 'C:\\Clash Party\\Clash Party.exe',
  appConfigPath: () => h.configPath
}))
vi.mock('./window', () => ({ saveMainWindowState: vi.fn() }))

const originalPlatform = process.platform

async function setup(platform: NodeJS.Platform): Promise<void> {
  Object.defineProperty(process, 'platform', { value: platform })
  const { setupAppLifecycle } = await import('./lifecycle')
  setupAppLifecycle()
  // Let app.whenReady() resolve.
  await new Promise((resolve) => setImmediate(resolve))
}

beforeEach(() => {
  vi.resetModules()
  h.windows.length = 0
  h.legacyElectron = false
  h.disableSysProxySync.mockReset()
  h.stopCoreForExit.mockReset().mockResolvedValue(undefined)
  h.stopSSIDCheck.mockReset()
  h.closeTrafficUsage.mockReset().mockResolvedValue(undefined)
  h.stopMonitor.mockReset().mockResolvedValue(undefined)
})

afterEach(() => {
  h.app?.removeAllListeners()
  h.app?.exit.mockReset()
  h.app?.disableHardwareAcceleration.mockReset()
  h.powerMonitor?.removeAllListeners()
  Object.defineProperty(process, 'platform', { value: originalPlatform })
})

describe('Linux shutdown cleanup', () => {
  it('cleans up core, proxy, SSID, and traffic monitor before exit', async () => {
    await setup('linux')
    const event = { preventDefault: vi.fn() }
    h.app.emit('before-quit', event)
    expect(event.preventDefault).toHaveBeenCalledOnce()
    expect(h.disableSysProxySync).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(h.app.exit).toHaveBeenCalledOnce())
    expect(h.stopCoreForExit).toHaveBeenCalledTimes(1)
    expect(h.stopSSIDCheck).toHaveBeenCalledTimes(1)
    expect(h.stopMonitor).toHaveBeenCalledTimes(1)
  })

  it('runs the same cleanup for a Linux shutdown notification', async () => {
    await setup('linux')
    h.powerMonitor.emit('shutdown')
    await vi.waitFor(() => expect(h.app.exit).toHaveBeenCalledOnce())
    expect(h.disableSysProxySync).toHaveBeenCalledOnce()
    expect(h.stopCoreForExit).toHaveBeenCalledOnce()
    expect(h.stopSSIDCheck).toHaveBeenCalledOnce()
    expect(h.stopMonitor).toHaveBeenCalledOnce()
  })
})

describe('hardware acceleration setting', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'lifecycle-test-'))
    h.configPath = path.join(dir, 'config.yaml')
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('turns hardware acceleration off before the function returns', async () => {
    writeFileSync(h.configPath, 'language: en-US\ndisableHardwareAcceleration: true\n')
    const { applyHardwareAccelerationConfig } = await import('./lifecycle')

    // Electron only accepts the call before `ready`, so it must not wait for anything.
    const result: unknown = applyHardwareAccelerationConfig()

    expect(result).toBeUndefined()
    expect(h.app.disableHardwareAcceleration).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['the switch is off', 'disableHardwareAcceleration: false\n'],
    ['the key is missing', 'language: en-US\n'],
    ['the file is empty', '']
  ])('leaves hardware acceleration on when %s', async (_name, content) => {
    writeFileSync(h.configPath, content)
    const { applyHardwareAccelerationConfig } = await import('./lifecycle')

    applyHardwareAccelerationConfig()

    expect(h.app.disableHardwareAcceleration).not.toHaveBeenCalled()
  })

  it('does nothing on first launch, when there is no config file yet', async () => {
    const { applyHardwareAccelerationConfig } = await import('./lifecycle')

    expect(() => applyHardwareAccelerationConfig()).not.toThrow()
    expect(h.app.disableHardwareAcceleration).not.toHaveBeenCalled()
  })

  it('reports a config file that cannot be parsed', async () => {
    writeFileSync(h.configPath, 'disableHardwareAcceleration: [true\n')
    const { applyHardwareAccelerationConfig } = await import('./lifecycle')

    expect(() => applyHardwareAccelerationConfig()).toThrow()
    expect(h.app.disableHardwareAcceleration).not.toHaveBeenCalled()
  })
})
