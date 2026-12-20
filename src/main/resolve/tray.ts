import { existsSync } from 'fs'
import { app, ipcMain, Menu, nativeImage, shell, Tray } from 'electron'
import { t } from 'i18next'
import { isLightweightMode, subscribeLightweightMode } from '../lightweight'
import {
  changeCurrentProfile,
  getAppConfig,
  getControledMihomoConfig,
  getProfileConfig,
  patchAppConfig,
  patchControledMihomoConfig
} from '../config'
import { DEFAULT_DELAY_TEST_CONCURRENCY, DEFAULT_MIHOMO_PORTS } from '../../shared/appConfig'
import pngIcon from '../../../resources/icon.png?asset'
import pngIconBlue from '../../../resources/icon_blue.png?asset'
import pngIconRed from '../../../resources/icon_red.png?asset'
import pngIconGreen from '../../../resources/icon_green.png?asset'
import templateIcon from '../../../resources/iconTemplate.png?asset'
import {
  mihomoChangeProxy,
  mihomoCloseAllConnections,
  mihomoGroups,
  mihomoProxyDelay,
  patchMihomoConfig,
  getTrayIconStatus,
  calculateTrayIconStatus
} from '../core/mihomoApi'
import { mainWindow, showMainWindow, triggerMainWindow } from '../window'
import { dataDir, logDir, mihomoCoreDir, mihomoWorkDir } from '../utils/dirs'
import { triggerSysProxy } from '../sys/sysproxy'
import { quitWithoutCore, checkMihomoCorePermissions, requestTunPermissions } from '../core/manager'
import { trayLogger } from '../utils/logger'
import { writeClipboardText } from '../utils/clipboard'
import { mapWithConcurrency } from '../utils/concurrency'
import { floatingWindow, triggerFloatingWindow } from './floatingWindow'
import { createLightweightMenuItem } from './lightweight-menu'

export let tray: Tray | null = null
let trayMenu: Menu | null = null

function refreshLightweightMenuState(): void {
  const item = trayMenu?.getMenuItemById('quitWithoutCore')
  if (!item || !tray || tray.isDestroyed()) return
  item.checked = isLightweightMode()
  // StatusNotifier menus need to be reapplied for checkbox changes to reach KDE.
  if (process.platform === 'linux') tray.setContextMenu(trayMenu)
}

subscribeLightweightMode(refreshLightweightMenuState)
type TrayIconStatus = 'white' | 'blue' | 'green' | 'red'
type TrayImage = Electron.NativeImage | string
type CustomTrayIconKey = keyof ICustomTrayIcons
const customTrayIconSize = 16
const customTrayIconScaleFactors = [1, 1.25, 1.5, 2, 2.5, 3]

// 内核的 /group/:name/delay 会把组内节点一次性全部发出去，无视"延迟测试并发数"设置，
// 校园网等限制并发连接的网络下会全部超时（#1507）。和代理组页面一样按并发数逐个节点测。
async function testGroupDelay(group: IMihomoMixedGroup): Promise<void> {
  const { delayTestConcurrency } = await getAppConfig()
  const concurrency =
    delayTestConcurrency && delayTestConcurrency > 0
      ? delayTestConcurrency
      : DEFAULT_DELAY_TEST_CONCURRENCY
  await mapWithConcurrency(group.all, concurrency, async (proxy) => {
    try {
      await mihomoProxyDelay(
        proxy.name,
        group.testUrl,
        'provider-name' in proxy ? proxy['provider-name'] : undefined
      )
    } catch {
      // 超时等失败由内核记进节点的延迟历史，不影响其余节点
    }
  })
}

export const buildContextMenu = async (): Promise<Menu> => {
  // 添加调试日志
  await trayLogger.debug('Current translation for tray.showWindow', t('tray.showWindow'))
  await trayLogger.debug(
    'Current translation for tray.hideFloatingWindow',
    t('tray.hideFloatingWindow')
  )
  await trayLogger.debug(
    'Current translation for tray.showFloatingWindow',
    t('tray.showFloatingWindow')
  )

  const { mode, tun } = await getControledMihomoConfig()
  const {
    sysProxy,
    envType = process.platform === 'win32' ? ['powershell'] : ['bash'],
    autoCloseConnection,
    autoCloseConnectionOnlyGroup = false,
    proxyInTray = true,
    showCurrentProxyInTray = false,
    trayProxyGroupStyle = 'default',
    triggerSysProxyShortcut = '',
    showFloatingWindowShortcut = '',
    showWindowShortcut = '',
    triggerTunShortcut = '',
    ruleModeShortcut = '',
    globalModeShortcut = '',
    directModeShortcut = '',
    quitWithoutCoreShortcut = '',
    restartAppShortcut = ''
  } = await getAppConfig()
  let groupsMenu: Electron.MenuItemConstructorOptions[] = []
  if (proxyInTray && process.platform !== 'linux') {
    try {
      const groups = await mihomoGroups()
      const groupItems: Electron.MenuItemConstructorOptions[] = groups.map((group) => {
        const groupLabel = showCurrentProxyInTray ? `${group.name} | ${group.now}` : group.name

        return {
          id: group.name,
          label: groupLabel,
          type: 'submenu' as const,
          submenu: [
            {
              id: `${group.name}-delay-test`,
              label: t('tray.delayTest'),
              type: 'normal' as const,
              click: async (): Promise<void> => {
                try {
                  await testGroupDelay(group)
                  mainWindow?.webContents.send('groupsUpdated')
                } catch (error) {
                  await trayLogger.error(`Failed to test proxy group delay: ${group.name}`, error)
                }
              }
            },
            { type: 'separator' as const },
            ...group.all.map((proxy) => {
              const delay = proxy.history.length
                ? proxy.history[proxy.history.length - 1].delay
                : -1
              let displayDelay = `(${delay}ms)`
              if (delay === -1) {
                displayDelay = ''
              }
              if (delay === 0) {
                displayDelay = '(Timeout)'
              }
              return {
                id: proxy.name,
                label: `${proxy.name}   ${displayDelay}`,
                type: 'radio' as const,
                checked: proxy.name === group.now,
                click: async (): Promise<void> => {
                  await mihomoChangeProxy(group.name, proxy.name)
                  if (autoCloseConnection) {
                    await mihomoCloseAllConnections(
                      autoCloseConnectionOnlyGroup ? group.name : undefined
                    )
                  }
                }
              }
            })
          ]
        }
      })

      if (trayProxyGroupStyle === 'submenu') {
        groupsMenu = [
          { type: 'separator' },
          {
            id: 'proxy-groups',
            label: t('tray.proxyGroups'),
            type: 'submenu',
            submenu: groupItems
          }
        ]
      } else {
        groupsMenu = groupItems
        groupsMenu.unshift({ type: 'separator' })
      }
    } catch {
      // ignore
      // 避免出错时无法创建托盘菜单
    }
  }
  const { current, items = [] } = await getProfileConfig()

  const contextMenu = [
    {
      id: 'show',
      accelerator: showWindowShortcut,
      label: t('tray.showWindow'),
      type: 'normal',
      click: (): void => {
        showMainWindow()
      }
    },
    {
      id: 'show-floating',
      accelerator: showFloatingWindowShortcut,
      label: floatingWindow?.isVisible()
        ? t('tray.hideFloatingWindow')
        : t('tray.showFloatingWindow'),
      type: 'normal',
      click: async (): Promise<void> => {
        await triggerFloatingWindow()
      }
    },
    {
      id: 'rule',
      label: t('tray.ruleMode'),
      accelerator: ruleModeShortcut,
      type: 'radio',
      checked: mode === 'rule',
      click: async (): Promise<void> => {
        await patchControledMihomoConfig({ mode: 'rule' })
        await patchMihomoConfig({ mode: 'rule' })
        mainWindow?.webContents.send('controledMihomoConfigUpdated')
        mainWindow?.webContents.send('groupsUpdated')
        ipcMain.emit('updateTrayMenu')
        await updateTrayIcon()
      }
    },
    {
      id: 'global',
      label: t('tray.globalMode'),
      accelerator: globalModeShortcut,
      type: 'radio',
      checked: mode === 'global',
      click: async (): Promise<void> => {
        await patchControledMihomoConfig({ mode: 'global' })
        await patchMihomoConfig({ mode: 'global' })
        mainWindow?.webContents.send('controledMihomoConfigUpdated')
        mainWindow?.webContents.send('groupsUpdated')
        ipcMain.emit('updateTrayMenu')
        await updateTrayIcon()
      }
    },
    {
      id: 'direct',
      label: t('tray.directMode'),
      accelerator: directModeShortcut,
      type: 'radio',
      checked: mode === 'direct',
      click: async (): Promise<void> => {
        await patchControledMihomoConfig({ mode: 'direct' })
        await patchMihomoConfig({ mode: 'direct' })
        mainWindow?.webContents.send('controledMihomoConfigUpdated')
        mainWindow?.webContents.send('groupsUpdated')
        ipcMain.emit('updateTrayMenu')
        await updateTrayIcon()
      }
    },
    { type: 'separator' },
    {
      type: 'checkbox',
      label: t('tray.systemProxy'),
      accelerator: triggerSysProxyShortcut,
      checked: sysProxy.enable,
      click: async (item): Promise<void> => {
        const enable = item.checked
        try {
          await triggerSysProxy(enable)
          await patchAppConfig({ sysProxy: { enable } })
          mainWindow?.webContents.send('appConfigUpdated')
          floatingWindow?.webContents.send('appConfigUpdated')
        } catch {
          // ignore
        } finally {
          ipcMain.emit('updateTrayMenu')
          await updateTrayIcon()
        }
      }
    },
    {
      type: 'checkbox',
      label: t('tray.tun'),
      accelerator: triggerTunShortcut,
      checked: tun?.enable ?? false,
      click: async (item): Promise<void> => {
        const enable = item.checked
        try {
          if (enable) {
            // 检查权限
            try {
              const hasPermissions = await checkMihomoCorePermissions()

              if (!hasPermissions) {
                try {
                  await requestTunPermissions()
                } catch (error) {
                  await trayLogger.error('Failed to grant TUN permissions from tray', error)
                  item.checked = false
                  ipcMain.emit('updateTrayMenu')
                  return
                }
              }
            } catch (error) {
              await trayLogger.warn('Permission check failed in tray', error)
              item.checked = false
              ipcMain.emit('updateTrayMenu')
              return
            }

            await patchControledMihomoConfig({ tun: { enable }, dns: { enable: true } })
          } else {
            await patchControledMihomoConfig({ tun: { enable } })
          }
          mainWindow?.webContents.send('controledMihomoConfigUpdated')
          floatingWindow?.webContents.send('controledMihomoConfigUpdated')
        } catch {
          // ignore
        } finally {
          ipcMain.emit('updateTrayMenu')
          await updateTrayIcon()
        }
      }
    },
    ...groupsMenu,
    { type: 'separator' },
    {
      type: 'submenu',
      label: t('tray.profiles'),
      submenu: items.map((item) => {
        return {
          type: 'radio',
          label: item.name,
          checked: item.id === current,
          click: async (): Promise<void> => {
            if (item.id === current) return
            await changeCurrentProfile(item.id)
            mainWindow?.webContents.send('profileConfigUpdated')
            ipcMain.emit('updateTrayMenu')
            await updateTrayIcon()
          }
        }
      })
    },
    { type: 'separator' },
    {
      type: 'submenu',
      label: t('tray.openDirectories.title'),
      submenu: [
        {
          type: 'normal',
          label: t('tray.openDirectories.appDir'),
          click: (): Promise<string> => shell.openPath(dataDir())
        },
        {
          type: 'normal',
          label: t('tray.openDirectories.workDir'),
          click: (): Promise<string> => shell.openPath(mihomoWorkDir())
        },
        {
          type: 'normal',
          label: t('tray.openDirectories.coreDir'),
          click: (): Promise<string> => shell.openPath(mihomoCoreDir())
        },
        {
          type: 'normal',
          label: t('tray.openDirectories.logDir'),
          click: (): Promise<string> => shell.openPath(logDir())
        }
      ]
    },
    envType.length > 1
      ? {
          type: 'submenu',
          label: t('tray.copyEnv'),
          submenu: envType.map((type) => {
            return {
              id: type,
              label: type,
              type: 'normal',
              click: async (): Promise<void> => {
                await copyEnv(type)
              }
            }
          })
        }
      : {
          id: 'copyenv',
          label: t('tray.copyEnv'),
          type: 'normal',
          click: async (): Promise<void> => {
            await copyEnv(envType[0])
          }
        },
    { type: 'separator' },
    createLightweightMenuItem(t('actions.lightMode.button'), quitWithoutCoreShortcut, {
      isActive: isLightweightMode,
      enter: quitWithoutCore,
      leave: showMainWindow,
      refresh: refreshLightweightMenuState,
      onError: (error) => void trayLogger.error('Failed to toggle lightweight mode', error)
    }),
    {
      id: 'restart',
      label: t('actions.restartApp'),
      type: 'normal',
      accelerator: restartAppShortcut,
      click: (): void => {
        app.relaunch()
        app.quit()
      }
    },
    {
      id: 'quit',
      label: t('actions.quit.button'),
      type: 'normal',
      accelerator: 'CommandOrControl+Q',
      click: (): void => app.quit()
    }
  ] as Electron.MenuItemConstructorOptions[]
  return Menu.buildFromTemplate(contextMenu)
}

async function createTrayInternal(): Promise<void> {
  const { swapTrayClick = false } = await getAppConfig()
  tray = new Tray(pngIcon)
  trayMenu = await buildContextMenu()
  tray.setContextMenu(trayMenu)
  await updateTrayToolTip()
  tray?.setIgnoreDoubleClickEvents(true)

  await updateTrayIcon()

  tray.addListener('click', async () => {
    if (swapTrayClick) await updateTrayMenu()
    else triggerMainWindow()
  })
  ipcMain.removeAllListeners('updateTrayMenu')
  ipcMain.on('updateTrayMenu', async () => updateTrayMenu())
}

async function updateTrayMenu(): Promise<void> {
  trayMenu = await buildContextMenu()
  tray?.popUpContextMenu(trayMenu) // 弹出菜单
  if (process.platform === 'linux') {
    tray?.setContextMenu(trayMenu)
  }
}

export async function copyEnv(
  type: 'bash' | 'cmd' | 'powershell' | 'fish' | 'nushell'
): Promise<void> {
  const { 'mixed-port': mixedPort = DEFAULT_MIHOMO_PORTS.mixed } = await getControledMihomoConfig()
  const { sysProxy } = await getAppConfig()
  const { host } = sysProxy
  const proxyUrl = `http://${host || '127.0.0.1'}:${mixedPort}`

  let text: string
  switch (type) {
    case 'bash': {
      text = `export https_proxy=${proxyUrl} http_proxy=${proxyUrl} all_proxy=${proxyUrl}`
      break
    }
    case 'cmd': {
      text = `set http_proxy=${proxyUrl}\r\nset https_proxy=${proxyUrl}`
      break
    }
    case 'powershell': {
      text = `$env:HTTP_PROXY="${proxyUrl}"; $env:HTTPS_PROXY="${proxyUrl}"`
      break
    }
    case 'fish': {
      text = `set -x http_proxy ${proxyUrl}; set -x https_proxy ${proxyUrl}; set -x all_proxy ${proxyUrl}`
      break
    }
    case 'nushell': {
      text = `$env.HTTP_PROXY = "${proxyUrl}"; $env.HTTPS_PROXY = "${proxyUrl}"; $env.ALL_PROXY = "${proxyUrl}"`
      break
    }
  }

  await writeClipboardText(text)
}

let trayCreation: Promise<void> | null = null

export function createTray(): Promise<void> {
  if (tray) return Promise.resolve()
  if (!trayCreation) {
    trayCreation = createTrayInternal().finally(() => {
      trayCreation = null
    })
  }
  return trayCreation
}

export async function showTrayIcon(): Promise<void> {
  await createTray()
}

export async function closeTrayIcon(): Promise<void> {
  if (trayCreation) await trayCreation
  if (isLightweightMode()) return
  if (tray) {
    tray.destroy()
  }
  tray = null
  trayMenu = null
}

// macOS 的 Dock 图标显隐都是异步生效的，而且 Electron 的 Browser::DockHide 会在上一次 DockShow
// 之后 1 秒内直接 return（规避 TransformProcessType 留下多个 Dock 图标的系统 bug）。
// 快速点击托盘时 show/hide 交替出现，hide 被静默丢弃，Dock 图标就留在原地不再隐藏（#1867）。
// 这里把显隐串行化，并在 Electron 的抑制窗口内推迟 hide，同时用期望状态做合并，避免过期操作生效。
const DOCK_HIDE_SUPPRESSION = 1100
let dockIconChain: Promise<void> = Promise.resolve()
let desiredDockVisible: boolean | null = null
let lastDockShowAt = 0

function setDockIconVisible(visible: boolean): Promise<void> {
  const dock = app.dock
  if (process.platform !== 'darwin' || !dock) return Promise.resolve()

  desiredDockVisible = visible
  dockIconChain = dockIconChain
    .then(async () => {
      // 排队期间期望状态被改写，说明这次操作已经过期
      if (desiredDockVisible !== visible) return
      if (visible) {
        if (dock.isVisible()) return
        lastDockShowAt = Date.now()
        await dock.show()
        return
      }
      const suppressed = DOCK_HIDE_SUPPRESSION - (Date.now() - lastDockShowAt)
      if (suppressed > 0) {
        await new Promise((resolve) => setTimeout(resolve, suppressed))
        if (desiredDockVisible !== visible) return
      }
      // 不能用 isVisible() 提前返回：hide 被抑制时激活策略仍是 regular，必须真的再调一次
      dock.hide()
    })
    .catch(() => {})

  return dockIconChain
}

export async function showDockIcon(): Promise<void> {
  await setDockIconVisible(true)
}

export async function hideDockIcon(): Promise<void> {
  await setDockIconVisible(false)
}

const getIconPaths = (): Record<TrayIconStatus, string> => {
  return {
    white: pngIcon,
    blue: pngIconBlue,
    green: pngIconGreen,
    red: pngIconRed
  }
}

// macOS 打开“在状态栏显示网速”后，托盘图标改由渲染进程把图标和文字合成一张图，主进程只负责显示。
// 合成图此前一律按 template image 处理，macOS 只取 alpha 通道，系统代理/虚拟网卡的状态色全部丢失，
// 也就是“显示网速时图标颜色无效”（#1143）。这里把该用哪张图、文字用什么颜色告诉渲染进程，
// 由它连状态色一起画进去；不带状态色时保持原样，继续走 template image。
export async function getTrayTrafficStyle(): Promise<ITrayTrafficStyle> {
  const { disableTrayIconColor = false, trayTrafficTextColor = 'auto' } = await getAppConfig()
  const status = await getTrayIconStatus()
  const colored = !disableTrayIconColor && status !== 'white'
  const source = nativeImage.createFromPath(colored ? getIconPaths()[status] : templateIcon)
  // 只缩不放：状态图标是 512px，直接丢给渲染进程既浪费又要一次性缩到 36px；模板图标本身只有 64px
  const icon =
    source.getSize().height > customTrayIconSize * 8
      ? source.resize({ height: customTrayIconSize * 8, quality: 'best' })
      : source
  const textColor =
    trayTrafficTextColor === 'white'
      ? '#ffffff'
      : trayTrafficTextColor === 'black'
        ? '#000000'
        : '#000000'

  return {
    icon: icon.isEmpty() ? '' : icon.toDataURL(),
    colored,
    textColor
  }
}

function resizeTrayImageForScale(
  icon: Electron.NativeImage,
  scaleFactor: number
): Electron.NativeImage {
  const targetHeight = Math.round(customTrayIconSize * scaleFactor)

  return icon.resize({ height: targetHeight, quality: 'best' })
}

function createMultiScaleTrayImage(icon: Electron.NativeImage): Electron.NativeImage {
  const trayImage = nativeImage.createEmpty()

  for (const scaleFactor of customTrayIconScaleFactors) {
    const resizedIcon = resizeTrayImageForScale(icon, scaleFactor)
    if (resizedIcon.isEmpty()) continue

    trayImage.addRepresentation({
      scaleFactor,
      buffer: resizedIcon.toPNG()
    })
  }

  if (!trayImage.isEmpty()) {
    if (process.platform === 'darwin') {
      trayImage.setTemplateImage(true)
    }
    return trayImage
  }

  const fallback = resizeTrayImageForScale(icon, 1)
  if (process.platform === 'darwin') {
    fallback.setTemplateImage(true)
  }
  return fallback
}

function createCustomTrayImage(customTrayIcon: string): TrayImage | null {
  if (!customTrayIcon) return null

  if (customTrayIcon.startsWith('data:image/')) {
    const icon = nativeImage.createFromDataURL(customTrayIcon)
    if (icon.isEmpty()) return null

    return createMultiScaleTrayImage(icon)
  }

  if (!existsSync(customTrayIcon)) return null

  const icon = nativeImage.createFromPath(customTrayIcon)
  if (icon.isEmpty()) return null
  if (process.platform === 'linux') {
    return customTrayIcon
  }

  return createMultiScaleTrayImage(icon)
}

function hasCustomTrayIcons(customTrayIcons?: ICustomTrayIcons): boolean {
  return Boolean(customTrayIcons && Object.values(customTrayIcons).some(Boolean))
}

function getCustomTrayIconKey(status: TrayIconStatus): CustomTrayIconKey {
  switch (status) {
    case 'blue':
      return 'sysProxy'
    case 'green':
      return 'tun'
    case 'red':
      return 'tun'
    case 'white':
    default:
      return 'off'
  }
}

function getCustomTrayIconForStatus(
  appConfig: IAppConfig,
  status: TrayIconStatus
): string | undefined {
  const { customTrayIcon = '', customTrayIcons = {} } = appConfig
  const iconKey = getCustomTrayIconKey(status)

  if (customTrayIcons[iconKey]) return customTrayIcons[iconKey]

  if (status === 'red') {
    return customTrayIcons.sysProxy || customTrayIcon
  }

  return customTrayIcon
}

function createCustomTrayImageForStatus(
  appConfig: IAppConfig,
  status: TrayIconStatus
): TrayImage | null {
  return createCustomTrayImage(getCustomTrayIconForStatus(appConfig, status) || '')
}

async function updateTrayToolTip(
  sysProxyEnabled?: boolean,
  tunEnabled?: boolean,
  customIconEnabled?: boolean
): Promise<void> {
  if (!tray) return

  const [{ mode, tun }, appConfig] = await Promise.all([getControledMihomoConfig(), getAppConfig()])
  const sysProxy = sysProxyEnabled ?? appConfig.sysProxy.enable
  const tunStatus = tunEnabled ?? tun?.enable === true
  const isCustomIcon =
    customIconEnabled ??
    Boolean(appConfig.customTrayIcon || hasCustomTrayIcons(appConfig.customTrayIcons))

  const modeLabel =
    mode === 'global'
      ? t('tray.globalMode')
      : mode === 'direct'
        ? t('tray.directMode')
        : t('tray.ruleMode')
  const status = [
    `${t('tray.tooltip.mode')}: ${modeLabel}`,
    `${t('tray.systemProxy')}: ${sysProxy ? t('tray.tooltip.enabled') : t('tray.tooltip.disabled')}`,
    `${t('tray.tun')}: ${tunStatus ? t('tray.tooltip.enabled') : t('tray.tooltip.disabled')}`
  ]

  if (isCustomIcon) {
    status.push(t('tray.tooltip.customIcon'))
  }

  tray.setToolTip(['Clash Momo', ...status].join('\n'))
}

function setTrayImage(iconPath: string): void {
  if (!tray) return

  if (process.platform === 'darwin') {
    const icon = nativeImage.createFromPath(iconPath).resize({ height: 16 })
    tray.setImage(icon)
  } else if (process.platform === 'win32') {
    tray.setImage(iconPath)
  } else if (process.platform === 'linux') {
    tray.setImage(iconPath)
  }
}

export function updateTrayIconImmediate(sysProxyEnabled: boolean, tunEnabled: boolean): void {
  if (!tray) return

  const status = calculateTrayIconStatus(sysProxyEnabled, tunEnabled)
  const iconPaths = getIconPaths()

  getAppConfig().then(async (appConfig) => {
    if (!tray) return
    try {
      const { disableTrayIconColor = false } = appConfig
      const customIcon = createCustomTrayImageForStatus(appConfig, status)
      if (customIcon) {
        tray.setImage(customIcon)
        await updateTrayToolTip(sysProxyEnabled, tunEnabled, true)
        return
      }
      const iconPath = disableTrayIconColor ? iconPaths.white : iconPaths[status]
      setTrayImage(iconPath)
      await updateTrayToolTip(sysProxyEnabled, tunEnabled, false)
    } catch {
      // Failed to update tray icon
    }
  })
}

export async function updateTrayIcon(): Promise<void> {
  if (!tray) return

  const appConfig = await getAppConfig()
  const { disableTrayIconColor = false } = appConfig
  const status = await getTrayIconStatus()
  const iconPaths = getIconPaths()

  try {
    const customIcon = createCustomTrayImageForStatus(appConfig, status)
    if (customIcon) {
      tray.setImage(customIcon)
      await updateTrayToolTip(undefined, undefined, true)
      return
    }
    const iconPath = disableTrayIconColor ? iconPaths.white : iconPaths[status]
    setTrayImage(iconPath)
    await updateTrayToolTip(undefined, undefined, false)
  } catch {
    // Failed to update tray icon
  }
}
