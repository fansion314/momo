import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let tmpRoot = ''
let appDataDir = ''
let exeDir = ''
let packaged = false
let appName = 'clash-momo'
let appPath = '/tmp/clash-momo'
let devMode = true
let paths: Record<string, string> = {}

function platform(value: string, resourcesPath?: string): void {
  vi.stubGlobal(
    'process',
    new Proxy(process, {
      get: (target, key) =>
        key === 'platform'
          ? value
          : key === 'resourcesPath' && resourcesPath
            ? resourcesPath
            : Reflect.get(target, key)
    })
  )
}

const setPath = vi.fn((name: string, value: string) => {
  paths[name] = value
})
const setName = vi.fn((value: string) => {
  appName = value
})

vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return packaged
    },
    getPath: (name: string) => paths[name],
    setPath,
    setName,
    getName: () => appName,
    getAppPath: () => appPath
  }
}))

vi.mock('@electron-toolkit/utils', () => ({
  is: {
    get dev() {
      return devMode
    }
  }
}))

function writeFixture(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content)
}

beforeEach(() => {
  tmpRoot = mkdtempSync(path.join(tmpdir(), 'clash-momo-dirs-'))
  appDataDir = path.join(tmpRoot, 'app-data')
  exeDir = path.join(tmpRoot, 'runtime', 'Electron.app', 'Contents', 'MacOS')
  packaged = false
  appPath = '/tmp/clash-momo'
  devMode = true
  appName = 'clash-momo'
  paths = {
    appData: appDataDir,
    userData: path.join(appDataDir, 'clash-momo'),
    home: path.join(tmpRoot, 'home'),
    exe: path.join(exeDir, 'Electron')
  }
  setPath.mockReset().mockImplementation((name: string, value: string) => {
    paths[name] = value
  })
  setName.mockReset().mockImplementation((value: string) => {
    appName = value
  })
  vi.resetModules()
})

afterEach(() => {
  rmSync(tmpRoot, { recursive: true, force: true })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('configureAppPaths', () => {
  it('isolates an unpackaged local development app', async () => {
    const { configureAppPaths } = await import('./dirs')
    configureAppPaths()

    expect(setName).toHaveBeenCalledWith('clash-momo-dev')
    expect(paths.userData).toBe(path.join(appDataDir, 'clash-momo-dev'))
    expect(paths.sessionData).toBe(path.join(appDataDir, 'clash-momo-dev', 'cache'))
  })

  it('isolates packaged builds from upstream production paths', async () => {
    packaged = true
    const { configureAppPaths } = await import('./dirs')
    configureAppPaths()

    expect(setName).toHaveBeenCalledWith('clash-momo')
    expect(paths.userData).toBe(path.join(appDataDir, 'clash-momo'))
    expect(paths.sessionData).toBe(path.join(appDataDir, 'clash-momo', 'cache'))
  })

  it('uses production identity and resources for the system Electron directory install', async () => {
    platform('linux')
    vi.spyOn(path, 'resolve').mockImplementation((...parts) => parts.join('/'))
    appPath = '/usr/lib/clash-momo'
    const { configureAppPaths, resourcesDir } = await import('./dirs')
    configureAppPaths()
    expect(setName).toHaveBeenCalledWith('clash-momo')
    expect(paths.userData).toBe(path.join(appDataDir, 'clash-momo'))
    expect(resourcesDir()).toBe('/usr/lib/clash-momo/resources')
  })

  it('resolves packaged loose macOS app resources from Contents/Resources', async () => {
    packaged = true
    appPath = '/Applications/Clash Momo.app/Contents/Resources/app'
    platform('darwin', '/Applications/Clash Momo.app/Contents/Resources')
    const { resourcesDir, resourcesFilesDir } = await import('./dirs')
    expect(resourcesDir()).toBe('/Applications/Clash Momo.app/Contents/Resources')
    expect(resourcesFilesDir()).toBe(path.join(resourcesDir(), 'files'))
  })

  it('resolves every legacy core choice to the sole system binary', async () => {
    platform('linux')
    const { mihomoCorePath } = await import('./dirs')
    for (const core of ['mihomo', 'mihomo-alpha', 'mihomo-smart', 'mihomo-specific', 'mihomomo']) {
      expect(mihomoCorePath(core)).toBe(path.join('/usr/bin', 'mihomomo'))
    }
  })

  it.each(['app', 'app.asar'])('resolves the bundled Windows core from %s', async (layout) => {
    packaged = true
    appPath = path.join(exeDir, 'resources', layout)
    const resources = path.join(exeDir, 'resources')
    platform('win32', resources)
    const { configureAppPaths, resourcesDir, mihomoCorePath } = await import('./dirs')
    configureAppPaths()
    expect(paths.userData).toBe(path.join(appDataDir, 'clash-momo'))
    expect(resourcesDir()).toBe(resources)
    expect(mihomoCorePath()).toBe(path.join(resources, 'sidecar', 'mihomomo.exe'))
  })

  it('keeps portable Windows settings and history beside the executable', async () => {
    packaged = true
    writeFixture(path.join(exeDir, 'PORTABLE'), '')
    platform('win32')
    const { configureAppPaths, dataDir, trafficUsageDatabasePath } = await import('./dirs')
    configureAppPaths()
    expect(dataDir()).toBe(path.join(exeDir, 'data'))
    expect(trafficUsageDatabasePath()).toBe(path.join(exeDir, 'data', 'traffic-usage.db'))
    expect(paths.sessionData).toBe(path.join(exeDir, 'data', 'cache'))
  })

  it('migrates legacy IndexedDB and Network into cache before setting sessionData', async () => {
    packaged = true
    const dataRoot = path.join(appDataDir, 'clash-momo')
    const legacyIdbSubpath = path.join('IndexedDB', 'file__0.indexeddb.leveldb', '000001.ldb')
    const legacyNetworkSubpath = path.join('Network', 'Cookies')
    writeFixture(path.join(dataRoot, legacyIdbSubpath), 'legacy-idb-data')
    writeFixture(path.join(dataRoot, legacyNetworkSubpath), 'legacy-cookie-data')

    const expectedCacheDir = path.join(dataRoot, 'cache')
    let migratedBeforeSetSessionData = false
    setPath.mockImplementation((name: string, value: string) => {
      if (name === 'sessionData') {
        migratedBeforeSetSessionData =
          existsSync(path.join(value, legacyIdbSubpath)) &&
          existsSync(path.join(value, legacyNetworkSubpath)) &&
          !existsSync(path.join(dataRoot, 'IndexedDB')) &&
          !existsSync(path.join(dataRoot, 'Network'))
      }
      paths[name] = value
    })

    const { configureAppPaths } = await import('./dirs')
    configureAppPaths()

    expect(setPath).toHaveBeenCalledWith('sessionData', expectedCacheDir)
    expect(migratedBeforeSetSessionData).toBe(true)
    expect(existsSync(path.join(dataRoot, 'IndexedDB'))).toBe(false)
    expect(existsSync(path.join(dataRoot, 'Network'))).toBe(false)
    expect(readFileSync(path.join(expectedCacheDir, legacyIdbSubpath), 'utf8')).toBe(
      'legacy-idb-data'
    )
    expect(readFileSync(path.join(expectedCacheDir, legacyNetworkSubpath), 'utf8')).toBe(
      'legacy-cookie-data'
    )
  })

  it('preserves existing cache IndexedDB and Network without overwriting', async () => {
    packaged = true
    const dataRoot = path.join(appDataDir, 'clash-momo')
    const cacheDir = path.join(dataRoot, 'cache')

    writeFixture(path.join(dataRoot, 'IndexedDB', 'legacy.txt'), 'legacy-idb')
    writeFixture(path.join(dataRoot, 'Network', 'Cookies'), 'legacy-cookies')
    writeFixture(path.join(cacheDir, 'IndexedDB', 'current.txt'), 'current-idb')
    writeFixture(path.join(cacheDir, 'Network', 'Cookies'), 'current-cookies')

    const { configureAppPaths } = await import('./dirs')
    configureAppPaths()

    expect(readFileSync(path.join(cacheDir, 'IndexedDB', 'current.txt'), 'utf8')).toBe(
      'current-idb'
    )
    expect(existsSync(path.join(cacheDir, 'IndexedDB', 'legacy.txt'))).toBe(false)
    expect(readFileSync(path.join(cacheDir, 'Network', 'Cookies'), 'utf8')).toBe('current-cookies')
    expect(readFileSync(path.join(dataRoot, 'IndexedDB', 'legacy.txt'), 'utf8')).toBe('legacy-idb')
    expect(readFileSync(path.join(dataRoot, 'Network', 'Cookies'), 'utf8')).toBe('legacy-cookies')
  })
})
