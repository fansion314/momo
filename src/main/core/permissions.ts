import { execFile } from 'child_process'
import { promisify } from 'util'
import { dialog, ipcMain } from 'electron'
import { getControledMihomoConfig, patchControledMihomoConfig } from '../config'
import { mihomoCorePath } from '../utils/dirs'
import { managerLogger } from '../utils/logger'
import i18next from '../../shared/i18n'

const execFilePromise = promisify(execFile)

// 内核名称白名单
const ALLOWED_CORES = ['mihomomo'] as const
type AllowedCore = (typeof ALLOWED_CORES)[number]
export function setStopCoreBeforeAdminRestart(_stopCore: unknown): void {
  void _stopCore
}

export function isValidCoreName(core: string): core is AllowedCore {
  return ALLOWED_CORES.includes(core as AllowedCore)
}

export function validateCorePath(corePath: string): void {
  if (corePath !== mihomoCorePath()) {
    throw new Error(`Invalid core path: only ${mihomoCorePath()} is supported`)
  }
}

export const KERNEL_PERMISSIONS_MESSAGE =
  'The mihomomo package must install cap_net_admin, cap_net_raw and cap_net_bind_service on /usr/bin/mihomomo. Reinstall it with sudo pacman -S mihomomo. Clash Momo must run as your normal user.'

export function hasLinuxTunCapabilities(output: string): boolean {
  const prefix = '/usr/bin/mihomomo '
  const line = output.trim()
  if (!line.startsWith(prefix)) return false
  const capabilities = new Set<string>()
  for (const group of line.slice(prefix.length).trim().split(/\s+/)) {
    const match = group.match(/^((?:cap_[a-z_]+)(?:,cap_[a-z_]+)*)=([eip]+)$/)
    if (!match || !match[2].includes('e') || !match[2].includes('p')) continue
    for (const name of match[1].split(',')) capabilities.add(name)
  }
  return ['cap_net_admin', 'cap_net_raw', 'cap_net_bind_service'].every((capability) =>
    capabilities.has(capability)
  )
}

// 会话管理员状态缓存
let sessionAdminStatus: boolean | null = null

export async function initAdminStatus(): Promise<void> {
  if (sessionAdminStatus === null) sessionAdminStatus = true
}

export function getSessionAdminStatus(): boolean {
  return sessionAdminStatus ?? true
}

export async function checkMihomoCorePermissions(): Promise<boolean> {
  try {
    const { stdout } = await execFilePromise('/usr/bin/getcap', [mihomoCorePath()], {
      timeout: 3000
    })
    return hasLinuxTunCapabilities(stdout)
  } catch {
    return false
  }
}

export async function checkHighPrivilegeCore(): Promise<boolean> {
  return false
}

// File ownership and capabilities belong to pacman, never the Electron runtime.
export async function grantTunPermissions(): Promise<void> {
  if (await checkMihomoCorePermissions()) return
  throw new Error(KERNEL_PERMISSIONS_MESSAGE)
}

export async function restartAsAdmin(_forTun = true): Promise<void> {
  throw new Error('Administrator restart is unavailable on Linux')
}

export async function requestTunPermissions(): Promise<void> {
  const hasPermissions = await checkMihomoCorePermissions()
  if (!hasPermissions) {
    await grantTunPermissions()
  }
}

export async function showTunPermissionDialog(): Promise<boolean> {
  managerLogger.info('Preparing TUN permission dialog...')

  const title = 'mihomomo package permissions'
  const message = KERNEL_PERMISSIONS_MESSAGE
  const confirmText = i18next.t('common.confirm') || '确认'
  const cancelText = i18next.t('common.cancel') || '取消'

  const choice = dialog.showMessageBoxSync({
    type: 'warning',
    title,
    message,
    buttons: [confirmText, cancelText],
    defaultId: 0,
    cancelId: 1
  })

  managerLogger.info(`TUN permission dialog choice: ${choice}`)
  return choice === 0
}

export async function showErrorDialog(title: string, message: string): Promise<void> {
  const okText = i18next.t('common.confirm') || '确认'

  dialog.showMessageBoxSync({
    type: 'error',
    title,
    message,
    buttons: [okText],
    defaultId: 0
  })
}

export async function validateTunPermissionsOnStartup(
  _restartCore: () => Promise<void>
): Promise<void> {
  const { tun } = await getControledMihomoConfig()

  if (!tun?.enable) {
    return
  }

  const hasPermissions = await checkMihomoCorePermissions()

  if (!hasPermissions) {
    // 启动时没有权限，静默禁用 TUN，不弹窗打扰用户
    managerLogger.warn(KERNEL_PERMISSIONS_MESSAGE)
    await patchControledMihomoConfig({ tun: { enable: false } })

    const { mainWindow } = await import('../index')
    mainWindow?.webContents.send('controledMihomoConfigUpdated')
    ipcMain.emit('updateTrayMenu')

    managerLogger.info('TUN auto-disabled due to insufficient permissions on startup')
  } else {
    managerLogger.info('TUN permissions validated successfully')
  }
}

export async function checkAdminRestartForTun(restartCore: () => Promise<void>): Promise<void> {
  await validateTunPermissionsOnStartup(restartCore)
}

export function checkTunPermissions(): Promise<boolean> {
  return checkMihomoCorePermissions()
}

export function manualGrantCorePermition(): Promise<void> {
  return grantTunPermissions()
}
