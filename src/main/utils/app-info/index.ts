import { getLinuxAppInfo } from './linux'

export function getAppInfo(
  metadata: Partial<IMihomoConnectionDetail['metadata']>
): Promise<IAppInfo> {
  return getLinuxAppInfo(metadata)
}
