import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { boot, installFailLoud, loadLayeredEnv, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { DSH_LAUNCH_ENVIRONMENT_KEY } from '@deepseek-ai/dsh-launch-environment'
import { provideCmdline } from '@deepseek-ai/dsh-cmdline'
import { autoqsarEnvironment, prepareAutoqsarHome, resolveAutoqsarHome } from '../src/autoqsar/bootstrap.js'
import { prepareExtensionsPatch } from '../src/autoqsar/extensions.js'
import { getResearchStore } from '../src/autoqsar/research-store.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const NAME = 'autoqsar-evo'

// The application owns the host composition. The generic DSH CLI also loads
// historical home/profile patches and profile manifests; those are intentionally
// outside this path. Ordinary settings, credentials, sessions and Skills remain
// in the same DSH_HOME, and explicit manual extensions still join this stack.
export function applicationPatchFiles(home, appRoot = root, platform = process.platform, { safeMode = false } = {}) {
  const { hostPatch } = prepareAutoqsarHome(home, appRoot)
  return [
    fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-base/cordis.patch.yml')),
    fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-web-app/cordis.patch.yml')),
    // The browse picker resolves from the application tree on every platform; the automatic picker imports its parts from the runtime home, where they do not exist.
    path.join(appRoot, 'config/windows-directory-picker.patch.yml'),
    ...(safeMode ? [] : [prepareExtensionsPatch(home)]),
    hostPatch,
  ]
}

export async function runAutoqsar({ home = resolveAutoqsarHome(), args = ['--host', '127.0.0.1', '--port', '0', '--no-open'] } = {}) {
  Object.assign(process.env, autoqsarEnvironment(process.env, home, root))
  // Persisted run budgets are history after a process restart, not permission
  // to resume queued research. Agent mounts and UI refreshes never invoke this.
  getResearchStore({ home }).pauseInterruptedLoops()
  const environment = loadLayeredEnv(NAME)
  // Temporary recovery: skip user MCP/local plugins without touching the saved
  // configuration. Settings, Skills, research memory and core roles stay active.
  const safeMode = process.env.AUTOQSAR_SAFE_MODE === '1'
  const directory = path.join(home, 'autoqsar', 'runtime')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const rootConfig = path.join(directory, 'host.cordis.yml')
  writeFileSync(rootConfig, '[]\n', { mode: 0o600 })
  const patches = applicationPatchFiles(home, root, process.platform, { safeMode }).flatMap(file => loadOverlayPatches(NAME, file))
  patches.push({ id: 'session-telemetry-otel', disabled: true })
  let ctx
  let pending
  let closing = false
  const dispose = () => ctx?.fiber.dispose()
  const removeFailLoud = installFailLoud(NAME, process, dispose)
  const shutdown = {
    shutdown(code = 0) {
      if (pending) return pending
      closing = true
      const timer = setTimeout(() => process.exit(code), 5_000)
      pending = Promise.resolve().then(dispose).finally(() => {
        clearTimeout(timer)
        removeFailLoud()
        process.off('SIGTERM', terminate)
        process.off('SIGINT', interrupt)
        process.exitCode = code
      })
      return pending
    },
  }
  const terminate = () => { if (closing) process.exit(0); else void shutdown.shutdown(0) }
  const interrupt = () => { if (closing) process.exit(130); else void shutdown.shutdown(130) }
  process.on('SIGTERM', terminate)
  process.on('SIGINT', interrupt)
  try {
    ctx = await boot(NAME, rootConfig, patches, hostCtx => {
      ctx = hostCtx
      // The Loader's import fallback alone does not fix package metadata lookup:
      // client-modules uses createRequire(ctx.baseUrl) to discover browser halves.
      // Give shipped DSH entries the installation anchor before construction,
      // preserving their real package names in the browser module graph.
      hostCtx.on('loader/patch-context', async (entry, next) => {
        await next()
        if (entry.options.name?.startsWith('@deepseek-ai/')) entry.ctx.baseUrl = new URL('../', import.meta.url).href
      })
      hostCtx.provide(DSH_LAUNCH_ENVIRONMENT_KEY, environment)
      provideCmdline(hostCtx, { args, exit: code => { void shutdown.shutdown(code) } })
    }, new URL('../', import.meta.url).href)
    if (ctx.get('autoqsarTrace')?.required !== true) throw new Error('Required Research Trace is unavailable. The research runtime cannot start without evidence capture.')
    if (ctx.get('autoqsarRecorder')?.required !== true) throw new Error('Required Recorder is unavailable. The research runtime cannot start without automatic memory organization.')
    return { ctx, shutdown, safeMode }
  } catch (error) {
    await shutdown.shutdown(1)
    throw error
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runAutoqsar({ args: process.argv.slice(2) })
}
