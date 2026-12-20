import { spawn } from 'child_process'
import { readFileSync } from 'fs'
import { app, powerMonitor } from 'electron'
import { stopCoreForExit, cleanupCoreWatcher } from './core/manager'
import { disableSysProxySync } from './sys/sysproxy'
import { stopSSIDCheck } from './sys/ssid'
import { stopMonitor } from './resolve/trafficMonitor'
import { appConfigPath } from './utils/dirs'
import { parse } from './utils/yaml'
import { saveMainWindowState } from './window'

export function customRelaunch(): void {
  const script = `while kill -0 ${process.pid} 2>/dev/null; do
  sleep 0.1
done
${process.argv.join(' ')} & disown
exit
`
  spawn('sh', ['-c', script], {
    detached: true,
    stdio: 'ignore'
  })
}

export async function fixUserDataPermissions(): Promise<void> {
  return
}

export function setupPlatformSpecifics(): void {
  if (process.platform === 'linux') {
    app.relaunch = customRelaunch
  }
}

// app.disableHardwareAcceleration() 只在 ready 之前有效。配置的异步初始化（initBasic、getAppConfig）
// 有几十次文件操作，等它们结束时 ready 通常已经触发，调用只会抛错，开关不生效。
// 所以在启动的同步阶段直接读一次配置文件。
export function applyHardwareAccelerationConfig(): void {
  let content: string
  try {
    content = readFileSync(appConfigPath(), 'utf-8')
  } catch (e) {
    // 首次启动还没有配置文件，保持默认（不关闭）
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return
    throw e
  }
  const config = parse<Partial<IAppConfig>>(content)
  if (config.disableHardwareAcceleration === true) {
    app.disableHardwareAcceleration()
  }
}

export function setupAppLifecycle(): void {
  let sysProxyDisabled = false
  let cleanupPromise: Promise<void> | null = null

  const withTimeout = async (promise: Promise<void>, timeout: number): Promise<void> => {
    let timeoutId: NodeJS.Timeout | null = null

    try {
      await Promise.race([
        promise,
        new Promise<void>((resolve) => {
          timeoutId = setTimeout(resolve, timeout)
        })
      ])
    } finally {
      if (timeoutId) clearTimeout(timeoutId)
    }
  }

  const cleanupBeforeExit = (): Promise<void> => {
    if (cleanupPromise) return cleanupPromise

    cleanupPromise = (async () => {
      saveMainWindowState() // 硬退出补一次落盘

      cleanupCoreWatcher()
      stopSSIDCheck()

      disableSysProxySync()
      sysProxyDisabled = true

      const cleanupTasks: Promise<unknown>[] = [stopCoreForExit(), stopMonitor()]

      // The native history writer has up to five seconds to drain on SIGINT.
      // Allow the normal six-second core shutdown budget and its SIGKILL
      // fallback to finish before ending the main process.
      await withTimeout(
        Promise.allSettled(cleanupTasks).then(() => {}),
        14000
      )
    })()

    return cleanupPromise
  }

  app.on('window-all-closed', () => {
    // Keep the app and tray alive when lightweight tray mode destroys the renderer window.
  })

  app.on('before-quit', async (e) => {
    e.preventDefault()
    await cleanupBeforeExit()
    app.exit()
  })

  powerMonitor.on('shutdown', async () => {
    await cleanupBeforeExit()
    app.exit()
  })

  // 唤醒后的恢复统一由 sys/resume.ts 的 initResumeRecovery() 处理：等网络回来后
  // 按实际故障分别处置（内核失联则重启、TUN 网卡消失则重建、其余情况热重载配置），
  // 并重新下发系统代理。此处不再单独注册监听器，否则多个 resume 处理器会互相叠加。

  app.on('will-quit', () => {
    if (!sysProxyDisabled) {
      disableSysProxySync()
    }
  })
}

export function getSystemLanguage(): 'zh-CN' | 'en-US' {
  const locale = app.getLocale()
  return locale.startsWith('zh') ? 'zh-CN' : 'en-US'
}
