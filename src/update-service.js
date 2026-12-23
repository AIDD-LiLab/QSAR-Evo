/**
 * QSAR-Evo has no configured desktop release source.
 * Keep the update API inert so old preferences, native updater instances, or
 * direct calls cannot replace this custom application with upstream releases.
 * Re-enabling updates requires a separately reviewed QSAR-Evo release flow.
 */
export function createUpdateService({
  currentVersion,
  harnessVersion,
  locale = 'en',
  showMessageBox = async () => {},
  logger = console,
} = {}) {
  const chinese = /^zh(?:-|$)/i.test(locale)
  let stopped = false
  let showing = false
  const state = {
    enabled: false,
    reason: 'release-source-not-configured',
    busy: false,
    downloaded: false,
    autoCheck: false,
    autoDownload: false,
    canInstall: false,
  }

  return {
    getState: () => ({ ...state }),
    async check({ manual = true } = {}) {
      if (stopped || !manual || showing) return
      showing = true
      try {
        await showMessageBox({
          type: 'info',
          title: chinese ? 'QSAR-Evo 更新' : 'QSAR-Evo updates',
          message: chinese
            ? '定制版尚未配置更新源。'
            : 'This custom build has no configured update source.',
          detail: chinese
            ? `QSAR-Evo：${currentVersion}\n内置运行时：${harnessVersion}\n自动检查、下载和安装已关闭。请使用经过确认的 QSAR-Evo 安装包手动升级。`
            : `QSAR-Evo: ${currentVersion}\nBundled runtime: ${harnessVersion}\nUpdate checks, downloads and installation are disabled. Upgrade manually with a verified QSAR-Evo package.`,
          buttons: [chinese ? '确定' : 'OK'],
        })
      } catch (error) {
        logger.warn?.(`Desktop update notice: ${error instanceof Error ? error.message : String(error)}`)
      } finally {
        showing = false
      }
    },
    setAutoCheck: () => false,
    setAutoDownload: () => false,
    start() {},
    stop() { stopped = true },
  }
}
