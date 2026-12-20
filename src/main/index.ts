import { electronApp, optimizer } from '@electron-toolkit/utils'
import { app, ipcMain } from 'electron'
import { initI18n } from '../shared/i18n'
import { registerIpcMainHandlers } from './utils/ipc'
import { getAppConfig, patchAppConfig } from './config'
import {
  beginCoreInitialization,
  completeCoreInitialization,
  startCoreForStartup,
  checkAdminRestartForTun,
  initAdminStatus,
  initCoreWatcher
} from './core/manager'
import { createTray } from './resolve/tray'
import {
  init,
  initBasic,
  safeShowErrorBox,
  showErrorBoxAsync,
  startSubStoreServices
} from './utils/init'
import { initShortcut } from './resolve/shortcut'
import { initProfileUpdater } from './core/profileUpdater'
import { startMonitor } from './resolve/trafficMonitor'
import { showFloatingWindow } from './resolve/floatingWindow'
import { logger, createLogger } from './utils/logger'
import { initWebdavBackupScheduler } from './resolve/backup'
import {
  createWindow,
  mainWindow,
  markInitialRendererReady,
  showMainWindow,
  triggerMainWindow,
  closeMainWindow
} from './window'
import { findDeepLink, handleDeepLink } from './deeplink'
import { findPluginFile, readPluginFile } from './resolve/plugin/file'
import {
  applyHardwareAccelerationConfig,
  fixUserDataPermissions,
  setupPlatformSpecifics,
  setupAppLifecycle,
  getSystemLanguage
} from './lifecycle'
import { configureAppPaths } from './utils/dirs'
import { subscribeAppConfig } from './config/app'
import { stopMcpServer, syncMcpServer } from './mcp'

configureAppPaths()

const mainLogger = createLogger('Main')
subscribeAppConfig((config) => {
  if (app.isReady()) {
    void syncMcpServer(config).catch((error) => mainLogger.warn('Failed to sync MCP server', error))
  }
})

export { mainWindow, showMainWindow, triggerMainWindow, closeMainWindow }

const gotTheLock = app.requestSingleInstanceLock()
if (!gotTheLock) {
  app.quit()
}

async function initApp(): Promise<void> {
  await fixUserDataPermissions()
}

initApp().catch((e) => {
  safeShowErrorBox('common.error.initFailed', `${e}`)
  app.quit()
})

setupPlatformSpecifics()

try {
  applyHardwareAccelerationConfig()
} catch (e) {
  mainLogger.warn('Failed to read hardware acceleration config', e)
}
setupAppLifecycle()

type LaunchTarget = { type: 'deep-link' | 'plugin-file'; value: string }

let launchTargetsReady = false
let pendingLaunchTargets: LaunchTarget[] = []
let launchTargetChain = Promise.resolve()

function queueLaunchTarget(target: LaunchTarget): void {
  if (!launchTargetsReady) {
    const duplicate = pendingLaunchTargets.some(
      (pending) => pending.type === target.type && pending.value === target.value
    )
    if (!duplicate) pendingLaunchTargets.push(target)
    return
  }

  launchTargetChain = launchTargetChain
    .then(async () => {
      if (target.type === 'deep-link') {
        showMainWindow()
        await handleDeepLink(target.value)
        return
      }

      try {
        await createWindow()
        const window = mainWindow
        if (!window || window.isDestroyed()) throw new Error('Main window is unavailable')
        const rendererReady =
          window.webContents.isLoadingMainFrame() || window.webContents.getURL() === ''
            ? new Promise<void>((resolve) => window.webContents.once('did-finish-load', resolve))
            : Promise.resolve()
        showMainWindow()
        const payload = await readPluginFile(target.value)
        await rendererReady
        window.webContents.send('openPluginFile', payload)
      } catch (e) {
        showErrorBoxAsync('plugins.previewFailed', `${e}`)
      }
    })
    .catch((e) => showErrorBoxAsync('common.error.default', `${e}`))
}

interface RendererFirstContentWaiter {
  promise: Promise<void>
  startTimeout: () => void
  dispose: () => void
}

function createRendererFirstContentWaiter(timeout = 10000): RendererFirstContentWaiter {
  let timeoutId: NodeJS.Timeout | undefined
  let settled = false
  let resolvePromise!: () => void

  const finish = (): void => {
    if (settled) return
    settled = true
    ipcMain.removeListener('rendererFirstContentReady', finish)
    if (timeoutId) clearTimeout(timeoutId)
    resolvePromise()
  }

  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve
  })
  ipcMain.once('rendererFirstContentReady', finish)

  return {
    promise,
    startTimeout: () => {
      if (!settled && !timeoutId) timeoutId = setTimeout(finish, timeout)
    },
    dispose: finish
  }
}

app.on('second-instance', (_event, commandline) => {
  const url = findDeepLink(commandline)
  if (url) {
    queueLaunchTarget({ type: 'deep-link', value: url })
    return
  }
  const pluginFile = findPluginFile(commandline)
  if (pluginFile) queueLaunchTarget({ type: 'plugin-file', value: pluginFile })
  else showMainWindow()
})

app.on('open-url', (_event, url) => {
  queueLaunchTarget({ type: 'deep-link', value: url })
})

app.on('open-file', (event, filePath) => {
  event.preventDefault()
  const pluginFile = findPluginFile([filePath])
  if (pluginFile) queueLaunchTarget({ type: 'plugin-file', value: pluginFile })
})

const initPromise = (async () => {
  await initBasic()

  const adminPromise: Promise<boolean> = Promise.resolve(true)

  const appConfigPromise = (async () => {
    try {
      const cfg = await getAppConfig()
      if (!cfg.language) {
        const systemLanguage = getSystemLanguage()
        await patchAppConfig({ language: systemLanguage })
        cfg.language = systemLanguage
      }
      await initI18n({ lng: cfg.language })
      return cfg
    } catch (e) {
      safeShowErrorBox('common.error.initFailed', `${e}`)
      app.quit()
      throw e
    }
  })()

  return { appConfig: await appConfigPromise, adminPromise }
})()

app
  .whenReady()
  .then(async () => {
    electronApp.setAppUserModelId('world.fansionia.clash-momo')

    const { appConfig, adminPromise } = await initPromise
    beginCoreInitialization()

    // 安全检查尽早并行执行，但只用一个布尔 gate 控制核心启动。
    const startupSafetyPromise = (async (): Promise<boolean> => {
      await adminPromise
      await initAdminStatus()
      return true
    })().catch((error) => {
      mainLogger.error('Startup safety checks failed', error)
      return false
    })

    const rendererFirstContentWaiter = createRendererFirstContentWaiter()

    app.on('browser-window-created', (_, window) => {
      optimizer.watchWindowShortcuts(window)
    })

    registerIpcMainHandlers()
    void syncMcpServer(appConfig).catch((error) =>
      mainLogger.warn('Failed to start MCP server', error)
    )
    app.once('will-quit', () => {
      void stopMcpServer()
    })

    try {
      await createWindow()
    } catch (error) {
      rendererFirstContentWaiter.dispose()
      completeCoreInitialization(false)
      throw error
    }

    // loadURL/loadFile 成功后才开始兜底计时；加载重试不会提前耗尽首屏预算。
    rendererFirstContentWaiter.startTimeout()
    await rendererFirstContentWaiter.promise
    markInitialRendererReady()

    // 首窗完成加载后再启动磁盘和子进程密集型任务，避免与 renderer 抢占冷启动资源。
    const runtimeInitPromise = startupSafetyPromise
      .then(async (canContinue) => {
        if (!canContinue) return
        await init()
      })
      .catch((error) => {
        mainLogger.error('Failed to initialize background services', error)
      })

    let coreStarted = false
    const coreStartPromise = (async (): Promise<void> => {
      if (!(await startupSafetyPromise)) {
        completeCoreInitialization(false)
        return
      }

      try {
        initCoreWatcher()
        const startPromises = await startCoreForStartup()
        void Promise.allSettled(startPromises)
          .then(async () => {
            await Promise.allSettled([
              initProfileUpdater().catch((e) =>
                mainLogger.warn('Failed to init profile updater', e)
              ),
              initWebdavBackupScheduler().catch((e) =>
                mainLogger.warn('Failed to init webdav backup scheduler', e)
              ),
              checkAdminRestartForTun().catch((e) =>
                mainLogger.warn('Failed admin-restart-for-tun follow-up', e)
              )
            ])
          })
          .catch((e) => mainLogger.warn('Failed post-core startup tasks', e))
        coreStarted = true
      } catch (e) {
        showErrorBoxAsync('mihomo.error.coreStartFailed', `${e}`)
      } finally {
        // 安全检查通过后，即使自动启动失败，也允许用户手动重试。
        completeCoreInitialization(true)
      }
    })()

    const monitorPromise = (async (): Promise<void> => {
      try {
        if (!(await startupSafetyPromise)) return
        await startMonitor()
      } catch {
        // ignore
      }
    })()

    const initialDeepLink = findDeepLink(process.argv)
    if (initialDeepLink) {
      queueLaunchTarget({ type: 'deep-link', value: initialDeepLink })
    } else {
      const initialPluginFile = findPluginFile(process.argv)
      if (initialPluginFile) {
        queueLaunchTarget({ type: 'plugin-file', value: initialPluginFile })
      }
    }
    launchTargetsReady = true
    const queuedLaunchTargets = pendingLaunchTargets
    pendingLaunchTargets = []
    queuedLaunchTargets.forEach(queueLaunchTarget)

    void startupSafetyPromise
      .then(async (canContinue) => {
        if (canContinue) await startSubStoreServices()
      })
      .catch((e) => mainLogger.warn('Failed to start sub-store services', e))

    const { showFloatingWindow: showFloating = false, disableTray = false } = appConfig
    const uiTasks: Promise<void>[] = [initShortcut()]

    if (showFloating) {
      uiTasks.push(
        (async () => {
          try {
            await showFloatingWindow()
          } catch (error) {
            await logger.error('Failed to create floating window on startup', error)
          }
        })()
      )
    }

    if (!disableTray) {
      uiTasks.push(createTray())
    }

    await Promise.all(uiTasks)
    void runtimeInitPromise
    await Promise.all([coreStartPromise, monitorPromise])

    if (coreStarted) {
      mainWindow?.webContents.send('core-started')
    }

    app.on('activate', () => {
      showMainWindow()
    })
  })
  .catch((error) => {
    mainLogger.error('Application startup failed', error)
    safeShowErrorBox('common.error.initFailed', `${error}`)
    app.quit()
  })
