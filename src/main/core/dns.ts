import { execFile } from 'child_process'
import { promisify } from 'util'
interface DNSOperationOptions {
  force?: boolean
  timeout?: number
}
export async function getDefaultDevice(): Promise<string> {
  const { stdout } = await promisify(execFile)('/sbin/route', ['-n', 'get', 'default'], {
    timeout: 3000
  })
  const device = stdout
    .split('\n')
    .find((line) => line.includes('interface:'))
    ?.trim()
    .split(/\s+/)[1]
  if (!device) throw new Error('Get device failed')
  return device
}
export async function setPublicDNS(): Promise<void> {
  return
}
export async function recoverDNS(options: DNSOperationOptions = {}): Promise<void> {
  void options
}
