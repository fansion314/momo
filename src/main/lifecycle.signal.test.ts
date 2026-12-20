import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  app: { on: vi.fn(), exit: vi.fn() },
  powerMonitor: { on: vi.fn() },
  stopCore: vi.fn(),
  cleanupWatcher: vi.fn(),
  disableProxySync: vi.fn(),
  stopSSID: vi.fn(),
  stopMonitor: vi.fn(),
  saveWindow: vi.fn()
}))

vi.mock('electron', () => ({ app: mocks.app, powerMonitor: mocks.powerMonitor }))
vi.mock('./core/manager', () => ({
  stopCoreForExit: mocks.stopCore,
  cleanupCoreWatcher: mocks.cleanupWatcher
}))
vi.mock('./sys/sysproxy', () => ({ disableSysProxySync: mocks.disableProxySync }))
vi.mock('./sys/ssid', () => ({ stopSSIDCheck: mocks.stopSSID }))
vi.mock('./resolve/trafficMonitor', () => ({ stopMonitor: mocks.stopMonitor }))
vi.mock('./utils/dirs', () => ({ appConfigPath: () => '/tmp/clash-momo-config.yaml' }))
vi.mock('./window', () => ({ saveMainWindowState: mocks.saveWindow }))

let appEvents: EventEmitter
let powerEvents: EventEmitter

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  vi.useFakeTimers()
  appEvents = new EventEmitter()
  powerEvents = new EventEmitter()
  mocks.app.on.mockImplementation((...args: Parameters<EventEmitter['on']>) =>
    appEvents.on(...args)
  )
  mocks.powerMonitor.on.mockImplementation((...args: Parameters<EventEmitter['on']>) =>
    powerEvents.on(...args)
  )
  mocks.stopCore.mockResolvedValue(undefined)
  mocks.stopMonitor.mockResolvedValue(undefined)
})

afterEach(() => vi.useRealTimers())

describe('Linux termination cleanup', () => {
  it('routes before-quit through one graceful core cleanup', async () => {
    const { setupAppLifecycle } = await import('./lifecycle')
    setupAppLifecycle()
    const event = { preventDefault: vi.fn() }
    appEvents.emit('before-quit', event)

    expect(event.preventDefault).toHaveBeenCalledOnce()
    expect(mocks.stopCore).toHaveBeenCalledOnce()
    expect(mocks.cleanupWatcher).toHaveBeenCalledOnce()
    expect(mocks.saveWindow).toHaveBeenCalledOnce()
    expect(mocks.disableProxySync).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(mocks.app.exit).toHaveBeenCalledOnce())
    expect(mocks.stopSSID).toHaveBeenCalledOnce()
    expect(mocks.stopMonitor).toHaveBeenCalledOnce()
  })

  it('routes shutdown notification through the same cleanup', async () => {
    const { setupAppLifecycle } = await import('./lifecycle')
    setupAppLifecycle()
    powerEvents.emit('shutdown')

    expect(mocks.stopCore).toHaveBeenCalledOnce()
    expect(mocks.saveWindow).toHaveBeenCalledOnce()
    expect(mocks.disableProxySync).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(mocks.app.exit).toHaveBeenCalledOnce())
    expect(mocks.stopSSID).toHaveBeenCalledOnce()
    expect(mocks.stopMonitor).toHaveBeenCalledOnce()
  })
})
