import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { scopeProjectSessions } from '../src/autoqsar/project-session-scope.js'

const root = fileURLToPath(new URL('../', import.meta.url))

function autoqsarProjectShell() {
  try { return window.parent !== window && window.location.origin !== 'null' && window.parent.location.origin === window.location.origin && ['/autoqsar', '/autoqsar/'].includes(window.parent.location.pathname) } catch { return false }
}

function autoqsarPathKey(value) {
  if (typeof value !== 'string') return null
  const normalized = /^(?:[a-z]:[\\/]|\\\\|\/\/)/i.test(value) ? value.replaceAll('\\', '/').toLowerCase() : value
  return normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized
}

// Function source is embedded into patched files; a checkout with CRLF line endings must not change it.
const lf = fn => fn.toString().replaceAll('\r\n', '\n')

function pinnedReplacement(source, original, replacement, label) {
  if (source.includes(replacement)) return source
  if (source.split(original).length !== 2) throw new Error(`The pinned ${label} changed; review the application adapter before upgrading.`)
  return source.replace(original, replacement)
}

/** Observe the official one-shot restore without guessing when its async connect ends. */
export function patchProjectRestoration(source) {
  source = source.replaceAll('\r\n', '\n')
  if (source.includes('autoqsarInitialSelection =') && !source.includes('autoqsarInitialSelection = createSnapshotStore({ ready: false });')) throw new Error('The pinned workspace restoration readiness changed; review the application adapter before upgrading.')
  source = pinnedReplacement(source,
    '\t\t\tinitialSelectionStarted = false;',
    '\t\t\tinitialSelectionStarted = false;\n\t\t\t/** Application-only readiness; navigation remains the official runtime policy. */\n\t\t\tautoqsarInitialSelection = createSnapshotStore({ ready: false });',
    'workspace restoration readiness store')
  source = pinnedReplacement(source,
    '\t\t\t\t\tif (current !== void 0 || target === void 0) {\n\t\t\t\t\t\tstate = "done";\n\t\t\t\t\t\treturn;',
    '\t\t\t\t\tif (current !== void 0 || target === void 0) {\n\t\t\t\t\t\tstate = "done";\n\t\t\t\t\t\tthis.autoqsarInitialSelection.set({ ready: true });\n\t\t\t\t\t\treturn;',
    'workspace restored selection readiness')
  source = pinnedReplacement(source,
    '\t\t\t\t\t\tif (this.sessions.list.getSnapshot().current === void 0) this.sessions.open(sessionId);\n\t\t\t\t\t\tstate = "done";',
    '\t\t\t\t\t\tif (this.sessions.list.getSnapshot().current === void 0) this.sessions.open(sessionId);\n\t\t\t\t\t\tstate = "done";\n\t\t\t\t\t\tthis.autoqsarInitialSelection.set({ ready: true });',
    'workspace initial connect readiness')
  return pinnedReplacement(source,
    '\t\t\t\t\t\tstate = "waiting";\n\t\t\t\t\t\tconsole.warn("initial workspace selection failed:", reason);',
    `\t\t\t\t\t\tconst applicationShell = (() => {
\t\t\t\t\t\t\ttry { return window.parent !== window && window.location.origin !== "null" && window.parent.location.origin === window.location.origin && ["/autoqsar", "/autoqsar/"].includes(window.parent.location.pathname); }
\t\t\t\t\t\t\tcatch { return false; }
\t\t\t\t\t\t})();
\t\t\t\t\t\t// A failed restored folder must not block an explicit application project choice.
\t\t\t\t\t\tstate = applicationShell ? "done" : "waiting";
\t\t\t\t\t\tif (applicationShell) this.autoqsarInitialSelection.set({ ready: true, error: String(reason?.message || "Could not restore the previous research workspace.") });
\t\t\t\t\t\tconsole.warn("initial workspace selection failed:", reason);`,
    'workspace initial selection failure recovery')
}

/** Keep each project's draft in its own session when the native picker is embedded. */
export function patchProjectWorkspacePicker(source) {
  source = source.replaceAll('\r\n', '\n')
  return pinnedReplacement(source,
    '\t\t\t\t\tselectWorkspace: async (workspaceId) => {\n\t\t\t\t\t\tconst nextId = await workspaces.connectWorkspace(workspaceId);',
    `\t\t\t\t\tselectWorkspace: async (workspaceId) => {
\t\t\t\t\t\tconst applicationShell = (() => {
\t\t\t\t\t\t\ttry { return window.parent !== window && window.location.origin !== "null" && window.parent.location.origin === window.location.origin && ["/autoqsar", "/autoqsar/"].includes(window.parent.location.pathname); }
\t\t\t\t\t\t\tcatch { return false; }
\t\t\t\t\t\t})();
\t\t\t\t\t\tif (applicationShell) {
\t\t\t\t\t\t\tconst bridge = window.__AUTOQSAR_PROJECT_BRIDGE__;
\t\t\t\t\t\t\tif (!bridge) throw new Error("Research project navigation is still loading.");
\t\t\t\t\t\t\treturn bridge.selectWorkspace(workspaceId);
\t\t\t\t\t\t}
\t\t\t\t\t\tconst nextId = await workspaces.connectWorkspace(workspaceId);`,
    'research workspace picker navigation')
}

/** Project selection belongs to the desktop; history/search show only that project's sessions. */
export function patchProjectSessionBrowser(source) {
  source = source.replaceAll('\r\n', '\n')
  const groups = '\t\tfunction deriveGroups(list, workspaces, archivedSessionIds, view) {'
  // Replace an earlier local helper revision as a unit. Never append duplicate
  // copies when this application's read-only scope policy changes.
  if (source.includes('function scopeProjectSessions(')) {
    const begin = source.indexOf('function autoqsarProjectShell() {')
    const end = source.indexOf(groups, begin)
    const guarded = `${groups}\n\t\t\tif (autoqsarProjectShell()) ({ list, workspaces } = scopeProjectSessions(list, workspaces));`
    if (begin < 0 || end < begin || !source.slice(begin, end).includes('function scopeProjectSessions(') || source.slice(end, end + guarded.length) !== guarded) throw new Error('The pinned project scope helper boundary changed; review the application adapter.')
    source = source.slice(0, begin) + groups + source.slice(end + guarded.length)
  }
  source = pinnedReplacement(source, groups, `${lf(autoqsarProjectShell)}\n${lf(scopeProjectSessions)}\n${groups}\n\t\t\tif (autoqsarProjectShell()) ({ list, workspaces } = scopeProjectSessions(list, workspaces));`, 'project-scoped session groups')
  source = pinnedReplacement(source,
    '\t\tfunction deriveSearchResults(list, workspaces, query, archivedSessionIds, content, limit) {',
    '\t\tfunction deriveSearchResults(list, workspaces, query, archivedSessionIds, content, limit) {\n\t\t\tif (autoqsarProjectShell()) ({ list, workspaces } = scopeProjectSessions(list, workspaces));', 'project-scoped conversation search')
  source = pinnedReplacement(source, '\t\tfunction deriveFlat(list, archivedSessionIds) {', '\t\tfunction deriveFlat(list, archivedSessionIds, workspaces = []) {\n\t\t\tif (autoqsarProjectShell()) ({ list } = scopeProjectSessions(list, workspaces));', 'project-scoped flat conversations')
  source = pinnedReplacement(source, 'function FlatList({ useSessions, open,', 'function FlatList({ workspaces, useSessions, open,', 'flat conversations workspace props')
  source = pinnedReplacement(source, '() => deriveFlat(list, archivedSessionIds), [list, archivedSessionIds]', '() => deriveFlat(list, archivedSessionIds, workspaces), [list, archivedSessionIds, workspaces]', 'flat conversations scope updates')
  source = pinnedReplacement(source, '(FlatList, {\n\t\t\t\t\t\t\tuseSessions,', '(FlatList, {\n\t\t\t\t\t\t\tworkspaces,\n\t\t\t\t\t\t\tuseSessions,', 'flat conversations workspace wiring')
  source = pinnedReplacement(source, 'const groupBy = useStore((s) => s.groupBy);', 'const savedGroupBy = useStore((s) => s.groupBy);\n\t\t\tconst groupBy = autoqsarProjectShell() ? "flat" : savedGroupBy;', 'single-project conversations layout')
  source = pinnedReplacement(source, 'children: [wide && (0, react_jsx_runtime.jsx)(ViewOptionsMenu, {', 'children: [wide && !autoqsarProjectShell() && (0, react_jsx_runtime.jsx)(ViewOptionsMenu, {', 'single-project history controls')
  // The pinned host's content search is global and limited before filtering.
  // In the project UI, use a complete local title search instead of returning
  // a misleading subset whose slots were occupied by another project's hits.
  source = pinnedReplacement(source, 'const searchSessions = async (query, signal) => {', 'const searchSessions = async (query, signal) => {\n\t\t\t\tif (autoqsarProjectShell()) return { items: [], hasMore: false };', 'project title search')
  source = pinnedReplacement(source, 'placeholder: t("search.placeholder"),', 'placeholder: autoqsarProjectShell() ? t("search.projectTitles") : t("search.placeholder"),', 'project title search label')
  source = pinnedReplacement(source, '"search.placeholder": "搜索会话…",', '"search.placeholder": "搜索会话…",\n\t\t\t"search.projectTitles": "搜索当前项目的会话标题…",', 'project title search Chinese')
  source = pinnedReplacement(source, '"search.placeholder": "Search sessions...",', '"search.placeholder": "Search sessions...",\n\t\t\t"search.projectTitles": "Search this project’s conversation titles...",', 'project title search English')
  return pinnedReplacement(source, '}), directoryFlowAvailable && (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Tooltip, {', '}), directoryFlowAvailable && !autoqsarProjectShell() && (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Tooltip, {', 'single project creation entrance')
}

export function patchProjectConversationPicker(source) {
  const original = 'hero && heroWorkspaceRow,'
  return pinnedReplacement(source, original, `hero && !(${lf(autoqsarProjectShell)})() && heroWorkspaceRow,`, 'single project conversation picker')
}

/** Restored blank sessions can have a real cwd before workspace membership is rebuilt. */
export function patchProjectDraftWorkspace(source) {
  source = source.replaceAll('\r\n', '\n')
  const original = 'const chipTitle = pendingWorkspace?.title ?? (sessionId === void 0 ? void 0 : sessionWorkspace?.title ?? (workspaces.phase === "ready" || cwd === void 0 || cwd === "" ? void 0 : workspaceLabel(cwd)));'
  // This is display state only: the native session scope, input shell and send
  // binding stay unchanged. Never borrow the last selected workspace's path.
  const replacement = original.slice(0, -1) + ` ?? ((${lf(autoqsarProjectShell)})() && sessionId !== void 0 && typeof cwd === "string" && cwd.trim() !== "" ? workspaceLabel(cwd) : void 0);`
  return pinnedReplacement(source, original, replacement, 'restored project draft workspace')
}

/** Keep the official ordering policy, with a separate persistent account for each project. */
export function patchProjectSessionOrder(source) {
  source = source.replaceAll('\r\n', '\n')
  function autoqsarProjectOrderKey(list, workspaces = []) {
    const seen = new Set()
    let current = list.current
    while (current && !seen.has(current)) {
      seen.add(current)
      const session = list.byId[current]
      if (!session) break
      if (session.parentId) { current = session.parentId; continue }
      if (session.origin === 'subagent') break
      const workspace = workspaces.find(item => item.sessionIds.includes(session.id))
      let directory = workspace?.path ?? session.cwd
      if (typeof directory !== 'string' || !directory) break
      if (/^(?:[a-z]:[\\/]|\\\\|\/\/)/i.test(directory)) directory = directory.replaceAll('\\', '/').toLowerCase()
      directory = directory.replace(/\/+$/, '') || '/'
      return `__autoqsar_project_order__:${encodeURIComponent(directory)}`
    }
    // Pending restoration must never write into another project's or the standalone account.
    return '__autoqsar_project_order__:pending'
  }
  const marker = '// AutoQSAR project order adapter v1'
  const protectDrag = result => pinnedReplacement(result, '\t\t\t\tsetSessionOrder(orderAccountKey, nextOrder.map((id) => id));', '\t\t\t\tif (activeDrag.accountKey === orderAccountKey) setSessionOrder(orderAccountKey, nextOrder.map((id) => id));', 'project order drag ownership')
  if (source.includes(marker)) {
    if (!source.includes(lf(autoqsarProjectOrderKey)) || !source.includes('const orderAccountKey = autoqsarProjectShell() ? autoqsarProjectOrderKey(list, workspaces) : FLAT_SESSION_ORDER_KEY;') || !source.includes('projectOrderAccountKey')) throw new Error('The pinned project order adapter changed; review before upgrading.')
    return protectDrag(source)
  }
  source = pinnedReplacement(source, '\t\tfunction FlatList(', `${marker}\n${lf(autoqsarProjectOrderKey)}\n\t\tfunction FlatList(`, 'project order helper')
  const begin = source.indexOf('\t\tfunction FlatList(')
  const end = source.indexOf('\t\t/** Flat search body:', begin)
  if (begin < 0 || end < 0) throw new Error('The pinned flat conversation list changed; review before adapting project order.')
  let flat = source.slice(begin, end).replaceAll('FLAT_SESSION_ORDER_KEY', 'orderAccountKey').replace('sessionUpdatedAtByAccount["__flat_session_order__"]', 'sessionUpdatedAtByAccount[orderAccountKey]')
  flat = pinnedReplacement(flat, '\t\t\tconst list = useSessions((s) => s);', '\t\t\tconst list = useSessions((s) => s);\n\t\t\tconst orderAccountKey = autoqsarProjectShell() ? autoqsarProjectOrderKey(list, workspaces) : FLAT_SESSION_ORDER_KEY;', 'project order selection')
  flat = pinnedReplacement(flat, '\t\t\t\tlist,\n\t\t\t\torderBy,', '\t\t\t\tlist,\n\t\t\t\torderAccountKey,\n\t\t\t\torderBy,', 'project order synchronization dependencies')
  flat = pinnedReplacement(flat, '\t\t\t\tbaseRows,\n\t\t\t\tsessionOrderByAccount,', '\t\t\t\tbaseRows,\n\t\t\t\torderAccountKey,\n\t\t\t\tsessionOrderByAccount,', 'project order rendering dependencies')
  source = source.slice(0, begin) + flat + source.slice(end)
  source = pinnedReplacement(source, '\t\t\t\t\t\tconst retained = new Set(workspaceKeys);', '\t\t\t\t\t\t// Project order accounts remain available when another project or standalone view is active.\n\t\t\t\t\t\tconst retained = new Set([...workspaceKeys, ...Object.keys(d.sessionOrderByAccount).filter(key => key.startsWith("__autoqsar_project_order__:")), ...Object.keys(d.sessionUpdatedAtByAccount).filter(key => key.startsWith("__autoqsar_project_order__:"))]);', 'project order account retention')
  source = pinnedReplacement(source, '\t\t\tconst currentBlankAccount =', '\t\t\tconst projectOrderList = useSessions((state) => state);\n\t\t\tconst projectOrderAccountKey = autoqsarProjectShell() ? autoqsarProjectOrderKey(projectOrderList, workspaces) : FLAT_SESSION_ORDER_KEY;\n\t\t\tconst currentBlankAccount =', 'blank conversation project order selection')
  source = pinnedReplacement(source, 'promotedBlank.current.accountKey === currentBlankAccount) return;', 'promotedBlank.current.accountKey === currentBlankAccount && promotedBlank.current.projectOrderAccountKey === projectOrderAccountKey) return;', 'blank conversation project order guard')
  source = pinnedReplacement(source, '\t\t\t\t\taccountKey: currentBlankAccount\n', '\t\t\t\t\taccountKey: currentBlankAccount,\n\t\t\t\t\tprojectOrderAccountKey\n', 'blank conversation project order identity')
  source = pinnedReplacement(source, 'new Set([currentBlankAccount, FLAT_SESSION_ORDER_KEY])', 'new Set([currentBlankAccount, projectOrderAccountKey])', 'blank conversation project promotion')
  return protectDrag(pinnedReplacement(source, '\t\t\t\tcurrentBlankAccount,\n\t\t\t\tcurrentBlankSessionId,', '\t\t\t\tcurrentBlankAccount,\n\t\t\t\tprojectOrderAccountKey,\n\t\t\t\tcurrentBlankSessionId,', 'blank conversation project promotion dependencies'))
}

export function patchProjectNewSession(source) {
  const original = 'startSession(workspaceId) {\n\t\t\t\tconst workspace = this.list.getSnapshot();\n\t\t\t\tconst current = this.sessions.list.getSnapshot().current;'
  const earlier = `startSession(workspaceId) {\n\t\t\t\tconst workspace = this.list.getSnapshot();\n\t\t\t\tconst sessionList = this.sessions.list.getSnapshot();\n\t\t\t\tlet current = sessionList.current;\n\t\t\t\tif ((${lf(autoqsarProjectShell)})()) {\n\t\t\t\t\tconst visited = new Set();\n\t\t\t\t\twhile (current && !visited.has(current) && sessionList.byId[current]?.parentId) { visited.add(current); current = sessionList.byId[current].parentId; }\n\t\t\t\t}`
  source = source.replace(earlier, original)
  const pendingPrefix = `startSession(workspaceId) {\n\t\t\t\tif ((${lf(autoqsarProjectShell)})()) {`
  if (source.includes(pendingPrefix)) {
    const begin = source.indexOf(pendingPrefix)
    const tail = '\n\t\t\t\tconst workspace = this.list.getSnapshot();\n\t\t\t\tconst current = this.sessions.list.getSnapshot().current;'
    const end = source.indexOf(tail, begin)
    if (end < begin || !source.slice(begin, end).includes('autoqsarNewSessionGeneration')) throw new Error('The pinned research new-session adapter boundary changed.')
    source = source.slice(0, begin) + original + source.slice(end + tail.length)
  }
  const replacement = `startSession(workspaceId) {
\t\t\t\tif ((${lf(autoqsarProjectShell)})()) {
\t\t\t\t\tconst initial = this.sessions.list.getSnapshot();
\t\t\t\t\tconst generation = this.autoqsarNewSessionGeneration = (this.autoqsarNewSessionGeneration ?? 0) + 1;
\t\t\t\t\tlet root = initial.byId[initial.current];
\t\t\t\t\tconst seen = new Set();
\t\t\t\t\twhile (root?.parentId && !seen.has(root.id)) { seen.add(root.id); root = initial.byId[root.parentId]; }
\t\t\t\t\tlet navigatedAway = false;
\t\t\t\t\tconst unsubscribe = this.sessions.list.subscribe(() => { if (this.sessions.list.getSnapshot().current !== initial.current) navigatedAway = true; });
\t\t\t\t\tconst stillCurrent = () => !navigatedAway && this.autoqsarNewSessionGeneration === generation && this.sessions.list.getSnapshot().current === initial.current;
\t\t\t\t\tconst key = ${lf(autoqsarPathKey)};
\t\t\t\t\tvoid (async () => {
\t\t\t\t\t\tif (!root || root.parentId || root.origin === "subagent") throw new Error("Select a research project before starting a conversation.");
\t\t\t\t\t\tconst items = this.list.getSnapshot().items;
\t\t\t\t\t\tlet workspace = workspaceId === undefined ? items.find(item => item.sessionIds.includes(root.id)) ?? items.find(item => key(item.path) === key(root.cwd) && root.cwd) : items.find(item => item.workspaceId === workspaceId);
\t\t\t\t\t\tif (!workspace && workspaceId === undefined && root.cwd) workspace = await this.create({ path: root.cwd });
\t\t\t\t\t\tif (!workspace) throw new Error("The selected research workspace is unavailable.");
\t\t\t\t\t\tif (!stillCurrent()) return;
\t\t\t\t\t\tconst sessionId = await this.connectWorkspace(workspace.workspaceId);
\t\t\t\t\t\tif (stillCurrent()) this.sessions.open(sessionId);
\t\t\t\t\t})().catch(reason => { console.warn("new research conversation failed:", reason); }).finally(unsubscribe);
\t\t\t\t\treturn;
\t\t\t\t}
\t\t\t\tconst workspace = this.list.getSnapshot();
\t\t\t\tconst current = this.sessions.list.getSnapshot().current;`
  return pinnedReplacement(source, original, replacement, 'new conversation retains root project')
}

/** Bind the existing SettingsRoot callbacks. Its public section ledger remains unchanged. */
export function patchSettingsBridge(source) {
  source = source.replaceAll('\r\n', '\n')
  source = pinnedReplacement(source,
    '\t\t\tconst { wide, useSections, useOnboardingSteps, useSessions, renderSlot } = props;',
    `\t\t\tconst { wide, useSections, useOnboardingSteps, useSessions, renderSlot } = props;
\t\t\t// Keep the native panel mounted, but give the application shell its only settings entrance.
\t\t\t// Detect the actual same-origin parent independently of a possibly late bridge handshake.
\t\t\tconst applicationShell = (() => {
\t\t\t\ttry {
\t\t\t\t\tif (window.parent === window || window.location.origin === "null") return false;
\t\t\t\t\tconst parentLocation = window.parent.location;
\t\t\t\t\treturn parentLocation.origin === window.location.origin && ["/autoqsar", "/autoqsar/"].includes(parentLocation.pathname);
\t\t\t\t} catch { return false; }
\t\t\t})();`,
    'settings application shell detection')
  source = pinnedReplacement(source,
    '\t\t\t\t(0, react_jsx_runtime.jsx)("button", {\n\t\t\t\t\ttype: "button",\n\t\t\t\t\tclassName: clsx(SettingsRoot_module_css_default.trigger, !wide && SettingsRoot_module_css_default.rail),',
    '\t\t\t\t!applicationShell && (0, react_jsx_runtime.jsx)("button", {\n\t\t\t\t\ttype: "button",\n\t\t\t\t\tclassName: clsx(SettingsRoot_module_css_default.trigger, !wide && SettingsRoot_module_css_default.rail),',
    'settings duplicate trigger visibility')
  source = pinnedReplacement(source,
    '\t\t\t\tsetOpen(false);\n\t\t\t\tsetActiveId(void 0);',
    '\t\t\t\tsetOpen(false);\n\t\t\t\tsetActiveId(void 0);\n\t\t\t\twindow.__AUTOQSAR_SETTINGS_BRIDGE__?.closed();',
    'settings close callback')
  source = pinnedReplacement(source,
    '\t\t\tconst rows = useSections((s) => s);',
    `\t\t\t// QSAR-Evo: bridge native viewing state to the single application shell.
\t\t\t(0, react.useEffect)(() => {
\t\t\t\tlet unbind;
\t\t\t\tconst bind = () => {
\t\t\t\t\tunbind?.();
\t\t\t\t\tunbind = window.__AUTOQSAR_SETTINGS_BRIDGE__?.bind({ openSection, close });
\t\t\t\t};
\t\t\t\twindow.addEventListener("autoqsar:settings-bridge", bind);
\t\t\t\tbind();
\t\t\t\treturn () => { window.removeEventListener("autoqsar:settings-bridge", bind); unbind?.(); };
\t\t\t}, [openSection, close]);
\t\t\tconst rows = useSections((s) => s);`,
    'settings section projection')
  source = pinnedReplacement(source,
    '\t\t\t\t\tonClick: () => {\n\t\t\t\t\t\tsetOpen(true);\n\t\t\t\t\t},\n\t\t\t\t\tchildren: renderSlot("settings.trigger", { wide })',
    '\t\t\t\t\tonClick: () => {\n\t\t\t\t\t\tif (!window.__AUTOQSAR_SETTINGS_BRIDGE__?.requestNavigation()) setOpen(true);\n\t\t\t\t\t},\n\t\t\t\t\tchildren: renderSlot("settings.trigger", { wide })',
    'settings trigger')
  source = pinnedReplacement(source,
    'onboardingStep !== void 0 && renderSlot("settings.onboarding", {',
    'onboardingStep !== void 0 && !open && renderSlot("settings.onboarding", {',
    'settings onboarding visibility')
  source = pinnedReplacement(source,
    'function SettingsPanel({ rows, renderSlot, activeId, onSelect, onClose }) {',
    'function SettingsPanel({ rows, renderSlot, activeId, onSelect, onClose, applicationShell = false }) {',
    'settings inline panel props')
  source = pinnedReplacement(source,
    '\t\t\t\topen && (0, react_jsx_runtime.jsx)(SettingsPanel, {\n\t\t\t\t\trows,',
    '\t\t\t\topen && (0, react_jsx_runtime.jsx)(SettingsPanel, {\n\t\t\t\t\tapplicationShell,\n\t\t\t\t\trows,',
    'settings inline panel composition')
  source = pinnedReplacement(source,
    '\t\t\t\tclassName: SettingsRoot_module_css_default.overlay,\n\t\t\t\trole: "presentation",\n\t\t\t\tchildren: [(0, react_jsx_runtime.jsx)("div", {',
    '\t\t\t\tclassName: SettingsRoot_module_css_default.overlay,\n\t\t\t\t"data-autoqsar-settings-inline": applicationShell ? "" : void 0,\n\t\t\t\trole: "presentation",\n\t\t\t\tchildren: [!applicationShell && (0, react_jsx_runtime.jsx)("div", {',
    'settings inline panel mask')
  source = pinnedReplacement(source,
    '\t\t\t\t\trole: "dialog",\n\t\t\t\t\t"aria-modal": "true",\n\t\t\t\t\t"aria-labelledby": titleId,',
    '\t\t\t\t\trole: applicationShell ? "region" : "dialog",\n\t\t\t\t\t"aria-modal": applicationShell ? void 0 : "true",\n\t\t\t\t\t"aria-labelledby": titleId,',
    'settings inline panel semantics')
  source = pinnedReplacement(source,
    'className: SettingsRoot_module_css_default.navTitle,\n\t\t\t\t\t\t\tid: titleId,',
    'className: clsx(SettingsRoot_module_css_default.navTitle, applicationShell && SettingsRoot_module_css_default.hiddenLabel),\n\t\t\t\t\t\t\tid: titleId,',
    'settings inline accessible title')
  source = pinnedReplacement(source,
    '\t\t\tconst titleId = (0, react.useId)();',
    `\t\t\tconst titleId = (0, react.useId)();
\t\t\tconst overlayRef = (0, react.useRef)(null);
\t\t\t(0, react.useLayoutEffect)(() => {
\t\t\t\tconst overlay = overlayRef.current;
\t\t\t\tif (!applicationShell || !overlay) return;
\t\t\t\tconst body = overlay.ownerDocument.body;
\t\t\t\tconst initialBodyChildren = new Set(body.children);
\t\t\t\tconst originalInert = new Map();
\t\t\t\tlet disposed = false;
\t\t\t\tconst isolate = () => {
\t\t\t\t\tif (disposed) return;
\t\t\t\t\tconst targets = new Set();
\t\t\t\t\tconst parents = new Set();
\t\t\t\t\tfor (let current = overlay; current && current !== body; current = current.parentElement) {
\t\t\t\t\t\tconst parent = current.parentElement;
\t\t\t\t\t\tif (!parent) break;
\t\t\t\t\t\tparents.add(parent);
\t\t\t\t\t\tfor (const sibling of parent.children) {
\t\t\t\t\t\t\t// Native settings menus and dialogs portal to body after opening.
\t\t\t\t\t\t\tif (sibling !== current && (parent !== body || initialBodyChildren.has(sibling))) targets.add(sibling);
\t\t\t\t\t\t}
\t\t\t\t\t}
\t\t\t\t\tfor (const [node, previous] of originalInert) if (!targets.has(node)) {
\t\t\t\t\t\tnode.inert = previous;
\t\t\t\t\t\toriginalInert.delete(node);
\t\t\t\t\t}
\t\t\t\t\tfor (const node of targets) {
\t\t\t\t\t\tif (!originalInert.has(node)) originalInert.set(node, node.inert);
\t\t\t\t\t\tnode.inert = true;
\t\t\t\t\t}
\t\t\t\t\tobserver.disconnect();
\t\t\t\t\tfor (const parent of parents) observer.observe(parent, { childList: true });
\t\t\t\t};
\t\t\t\tconst observer = new MutationObserver(isolate);
\t\t\t\tisolate();
\t\t\t\treturn () => {
\t\t\t\t\tdisposed = true;
\t\t\t\t\tobserver.disconnect();
\t\t\t\t\tfor (const [node, previous] of originalInert) node.inert = previous;
\t\t\t\t\toriginalInert.clear();
\t\t\t\t};
\t\t\t}, [applicationShell]);`,
    'settings inline focus isolation')
  source = pinnedReplacement(source,
    '\t\t\t\tclassName: SettingsRoot_module_css_default.overlay,',
    '\t\t\t\tref: overlayRef,\n\t\t\t\tclassName: SettingsRoot_module_css_default.overlay,',
    'settings inline overlay reference')
  const panelCssEnd = '.VOzbGW_hiddenLabel{clip:rect(0 0 0 0);white-space:nowrap;width:1px;height:1px;position:absolute;overflow:hidden}'
  const inlineCss = '.VOzbGW_overlay[data-autoqsar-settings-inline]{background:var(--dsw-alias-bg-layer-2);align-items:stretch;justify-content:stretch}.VOzbGW_overlay[data-autoqsar-settings-inline]>.VOzbGW_panel{width:100%;max-width:none;height:100%;min-height:0;border-radius:0;box-shadow:none}.VOzbGW_overlay[data-autoqsar-settings-inline] .VOzbGW_navTitle{padding:0}'
  source = pinnedReplacement(source, panelCssEnd, panelCssEnd + inlineCss, 'settings inline panel styles')
  const narrowInlineCss = '@media(max-width:600px){.VOzbGW_overlay[data-autoqsar-settings-inline]>.VOzbGW_panel{flex-direction:column}.VOzbGW_overlay[data-autoqsar-settings-inline] .VOzbGW_nav{width:auto;padding:8px 10px 0;gap:0}.VOzbGW_overlay[data-autoqsar-settings-inline] .VOzbGW_navList{flex-direction:row;flex-wrap:wrap}.VOzbGW_overlay[data-autoqsar-settings-inline] .VOzbGW_navCell{min-width:0;padding:8px 12px}.VOzbGW_overlay[data-autoqsar-settings-inline] .VOzbGW_content{min-height:0}.VOzbGW_overlay[data-autoqsar-settings-inline] .VOzbGW_header{height:42px;padding:6px 12px}.VOzbGW_overlay[data-autoqsar-settings-inline] .VOzbGW_options{padding:0 12px 16px}}'
  source = pinnedReplacement(source, inlineCss, inlineCss + narrowInlineCss, 'responsive inline model settings')
  return source
}

/** Replace developer-preview onboarding copy, preserving all licensing files. */
export function patchResearchWelcome(source) {
  source = source.replaceAll('\r\n', '\n')
  const marker = 'const WELCOME_NOTICE_COPY = {'
  const start = source.indexOf(marker)
  const end = source.indexOf('\n\t\t};', start)
  if (start < 0 || end < 0) throw new Error('The pinned welcome notice changed; review the application adapter before upgrading.')
  const existing = source.slice(start, end + '\n\t\t};'.length)
  if (!existing.includes('DeepSeek Harness') && !existing.includes('Welcome to QSAR-Evo')) throw new Error('Unexpected welcome notice; review before replacing application copy.')
  const copy = {
    zh: { title: '欢迎使用 QSAR-Evo', body: '在研究对话中推进任务，在统一设置中配置模型、记录整理和工具。研究记录按工作目录保存；重要结论可查看来源并由你确认。', continueLabel: '开始使用' },
    en: { title: 'Welcome to QSAR-Evo', body: 'Continue your research in chat and configure models, research recording and tools in Settings. Research memory is organized by workspace, with sources you can inspect and findings you can confirm.', continueLabel: 'Get started' },
  }
  const formatted = JSON.stringify(copy, null, 2).split('\n').map((line, index) => index ? '\t\t' + line : line).join('\n')
  source = source.slice(0, start) + `const WELCOME_NOTICE_COPY = ${formatted};` + source.slice(end + '\n\t\t};'.length)
  source = pinnedReplacement(source, 'const WELCOME_NOTICE_VERSION = "2026-08-13.1";', 'const WELCOME_NOTICE_VERSION = "autoqsar-evo.1";', 'welcome notice version')
  return source
}

// Reuse the native settings/credential write paths. Only the product entry
// points and visibility change; no duplicate connection store is introduced.
function autoqsarConnectionOnboarding(props) {
  const { complete, controller, useModels, openSection, t } = props
  const state = useModels(snapshot => snapshot)
  const ready = state.status === 'ready' && state.rows.some(providerUsable)
  const unavailable = state.status === 'error' || (state.status === 'ready' && !state.writable)
  react.useEffect(() => { if (state.status === 'idle') controller.load() }, [controller, state.status])
  react.useEffect(() => { if (ready || unavailable) complete() }, [complete, ready, unavailable])
  if (ready || unavailable || state.status !== 'ready') return null
  return react_jsx_runtime.jsxs(OnboardingModal, {
    title: t('onboardingTitle'),
    children: [
      react_jsx_runtime.jsx('p', { className: DeepSeekOnboardingDialog_module_css_default.description, children: t('onboardingDescription') }),
      react_jsx_runtime.jsxs('div', {
        className: ModelsSection_module_css_default.addActions,
        children: [
          react_jsx_runtime.jsx('button', { type: 'button', className: ModelsSection_module_css_default.secondaryButton, onClick: complete, children: t('onboardingLater') }),
          react_jsx_runtime.jsx('button', {
            type: 'button', className: ModelsSection_module_css_default.primaryButton,
            onClick: () => {
              complete()
              if (window.__AUTOQSAR_SETTINGS_BRIDGE__?.requestNavigation() !== true) openSection('models')
            },
            children: t('onboardingConfigure'),
          }),
        ],
      }),
    ],
  })
}

/**
 * The composer's model picker lists whatever providers are configured, but gives no hint that
 * the user can bring their own API. Add one entry (root menu and model list) that opens the
 * unified models page, where the API address, key and model name are entered.
 */
export function patchModelSelection(source) {
  source = source.replaceAll('\r\n', '\n')
  const modelLabel = '\t\t\tconst modelLabel = currentChoice?.model.name ?? t("trigger.fallback");'
  source = pinnedReplacement(source, modelLabel, `\t\t\t// Application addition: reach the unified connection page (API address, key and model name) from the picker.
\t\t\tconst manageModels = () => {
\t\t\t\tif (window.__AUTOQSAR_SETTINGS_BRIDGE__?.requestNavigation?.() === true) close();
\t\t\t};
\t\t\tconst manageEntry = () => typeof window.__AUTOQSAR_SETTINGS_BRIDGE__?.requestNavigation !== "function" ? null : (0, react_jsx_runtime.jsx)("div", {
\t\t\t\t"data-autoqsar-model-connections": true,
\t\t\t\tstyle: { marginTop: 4, paddingTop: 4, borderTop: "1px solid var(--dsw-alias-border-l1)" },
\t\t\t\tchildren: (0, react_jsx_runtime.jsxs)("button", {
\t\t\t\t\tref: itemRef(),
\t\t\t\t\ttype: "button",
\t\t\t\t\trole: "menuitem",
\t\t\t\t\tclassName: ModelSelect_module_css_default.option,
\t\t\t\t\tonClick: manageModels,
\t\t\t\t\tchildren: [(0, react_jsx_runtime.jsxs)("span", {
\t\t\t\t\t\tclassName: ModelSelect_module_css_default.optionCopy,
\t\t\t\t\t\tchildren: [(0, react_jsx_runtime.jsx)("span", {
\t\t\t\t\t\t\tclassName: ModelSelect_module_css_default.modelName,
\t\t\t\t\t\t\tchildren: t("menu.manage")
\t\t\t\t\t\t}), (0, react_jsx_runtime.jsx)("span", {
\t\t\t\t\t\t\tclassName: ModelSelect_module_css_default.description,
\t\t\t\t\t\t\tchildren: t("menu.manageHint")
\t\t\t\t\t\t})]
\t\t\t\t\t}), (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconChevronRightOutline14, { className: ModelSelect_module_css_default.cellChevron })]
\t\t\t\t})
\t\t\t});
${modelLabel}`, 'model picker anchor')
  source = pinnedReplacement(source,
    '\t\t\t\t\t\t\t})] }),\n\t\t\t\t\t\t\tpane === "model" &&',
    '\t\t\t\t\t\t\t}), manageEntry()] }),\n\t\t\t\t\t\t\tpane === "model" &&',
    'model picker root menu')
  source = pinnedReplacement(source,
    '\t\t\t\t\t\t\t\t\tchildren: t("empty.models")\n\t\t\t\t\t\t\t\t})\n\t\t\t\t\t\t\t] }),',
    '\t\t\t\t\t\t\t\t\tchildren: t("empty.models")\n\t\t\t\t\t\t\t\t}),\n\t\t\t\t\t\t\t\tmanageEntry()\n\t\t\t\t\t\t\t] }),',
    'model picker list')
  source = pinnedReplacement(source,
    '"menu.effort": "推理等级",',
    '"menu.effort": "推理等级",\n\t\t\t"menu.manage": "添加自己的 API 与模型…",\n\t\t\t"menu.manageHint": "填写 API 地址、Key 和模型名称",',
    'model picker Chinese copy')
  return pinnedReplacement(source,
    '"menu.effort": "Effort",',
    '"menu.effort": "Effort",\n\t\t\t"menu.manage": "Add your own API & model…",\n\t\t\t"menu.manageHint": "Enter an API address, key and model name",',
    'model picker English copy')
}

function autoqsarConnectionFailure(node) {
  if (!autoqsarProjectShell()) return null
  let zh = false
  try { zh = window.parent.document.documentElement.lang.startsWith('zh') } catch {}
  const value = `${node?.code ?? ''} ${node?.message ?? ''}`.slice(0, 4000)
  let words
  if (/MISSING_CREDENTIAL/i.test(value)) words = ['所选模型还没有 API Key。请在模型设置中填写连接信息。', 'The selected model has no API key. Add its connection information in Models settings.']
  else if (/INVALID_CREDENTIAL|\b401\b|unauthori[sz]ed|authentication|invalid.{0,12}(api.?key|token)/i.test(value)) words = ['模型服务拒绝了连接凭据。请检查 API Key 是否正确，以及是否属于当前 API 地址。', 'The model service rejected the credentials. Check the API key and that it belongs to the selected API address.']
  else if (/\b402\b|insufficient.{0,20}(quota|balance|credit)|quota.{0,15}exceed|billing|credit.{0,12}exhaust/i.test(value)) words = ['模型服务的额度或余额不足。请向服务提供方或实验室管理员确认后再试。', 'The model service has insufficient credit or quota. Check with your provider or laboratory administrator before retrying.']
  else if (/\b429\b|rate.?limit/i.test(value)) words = ['模型服务暂时限制了请求频率，请稍后重试。', 'The model service is limiting requests. Please try again later.']
  else if (/network|fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|timed? ?out|timeout|\b50[234]\b/i.test(value)) words = ['暂时无法连接模型服务。请检查 API 地址和网络，稍后重试。', 'The model service could not be reached. Check the API address and network, then try again.']
  if (!words) return null
  return { message: words[zh ? 0 : 1], settings: zh ? '打开模型设置' : 'Open model settings' }
}

async function autoqsarCheckModelConnection(controller, session, signal, submit) {
  if (!autoqsarProjectShell()) return submit(() => {})
  const zh = window.parent.document.documentElement.lang.startsWith('zh')
  const list = controller.requireSessions().list
  let changed = false
  const request = new AbortController()
  const contextError = () => new Error(zh ? '当前研究对话已切换，请在目标对话中重新发送。' : 'The research conversation changed. Send again from the intended conversation.')
  const assertCurrent = () => {
    if (changed || list.getSnapshot().current !== session.sessionId) throw contextError()
    signal?.throwIfAborted()
  }
  const unsubscribe = list.subscribe(() => {
    if (list.getSnapshot().current !== session.sessionId) { changed = true; request.abort() }
  })
  const abort = () => request.abort(signal.reason)
  signal?.addEventListener('abort', abort, { once: true })
  try {
    assertCurrent()
    let status
    try {
      const response = await fetch(`/autoqsar/api/model-readiness?sessionId=${encodeURIComponent(session.sessionId)}`, { headers: { 'X-AutoQSAR-Request': '1' }, credentials: 'same-origin', signal: request.signal })
      status = response.ok ? await response.json() : null
    } catch (error) {
      assertCurrent()
    }
    assertCurrent()
    if (status?.state === 'configured') return await submit(assertCurrent)
    window.parent.postMessage({ channel: 'autoqsar.model.v1', sessionId: session.sessionId, reason: status?.reason ?? 'check-unavailable' }, window.location.origin)
    throw new Error(zh ? '研究请求尚未发送。请先检查模型连接设置。' : 'The research request was not sent. Check the model connection in Settings first.')
  } finally {
    unsubscribe()
    signal?.removeEventListener('abort', abort)
  }
}

/** Check each real composer send without reading keys, changing routes or treating saved settings as a network test. */
export function patchModelConnectionChecks(source) {
  source = source.replaceAll('\r\n', '\n')
  // Upgrade the earlier application adapter before applying its scoped wrapper.
  source = source.replace('\n\t\t\t\tconst checkedSession = this.scopedSession("send");\n\t\t\t\tawait autoqsarCheckModelConnection(checkedSession);', '')
    .replace('\n\t\t\t\tawait autoqsarCheckModelConnection(this.scopedSession("send"));', '')
    .replace('\n\t\t\t\tawait autoqsarCheckModelConnection(session, signal);', '')
  if (!source.includes('return autoqsarCheckModelConnection(this, checkedSession')) source = source.replace('const result = await checkedSession.prompt(', 'const result = await this.scopedSession("send").prompt(')
  const methods = [
    ['async send(text)', 'const result = await this.scopedSession("send").prompt(', 'const checkedSession = this.scopedSession("send");\n\t\t\t\treturn autoqsarCheckModelConnection(this, checkedSession, undefined, async (assertCurrent) => {\n\t\t\t\t\tassertCurrent();', 'const result = await checkedSession.prompt(', 'conversation model preflight'],
    ['async sendSession(session, text, imageIds, mode, signal)', 'const attachments = this.draftImages(imageIds);', 'return autoqsarCheckModelConnection(this, session, signal, async (assertCurrent) => {', 'const attachments = this.draftImages(imageIds);', 'composer model preflight'],
  ]
  for (const [signature, anchor, opening, replacement, label] of methods) {
    const begin = source.indexOf(`\t\t\t${signature} {`), end = source.indexOf('\n\t\t\t/**', begin)
    if (begin < 0 || end < 0) throw new Error(`The pinned ${label} changed; review the application adapter.`)
    let method = source.slice(begin, end)
    if (!method.includes('return autoqsarCheckModelConnection(this,')) {
      method = pinnedReplacement(method, anchor, `${opening}\n\t\t\t\t${replacement}`, label)
      if (signature.startsWith('async sendSession')) method = pinnedReplacement(method, 'if (!(await session.prompt(content, mode, signal)).ok)', 'assertCurrent();\n\t\t\t\tif (!(await session.prompt(content, mode, signal)).ok)', 'checked composer target')
      const closing = method.lastIndexOf('\n\t\t\t}')
      if (closing < 0) throw new Error(`The pinned ${label} closing changed.`)
      method = method.slice(0, closing) + '\n\t\t\t\t});' + method.slice(closing)
    }
    source = source.slice(0, begin) + method + source.slice(end)
  }
  const errorStart = '\t\tfunction TurnErrorItem({ node, t }) {'
  const existing = source.indexOf('\nfunction autoqsarConnectionFailure(node) {')
  if (existing >= 0) {
    const end = source.indexOf(errorStart, existing)
    const declared = source.lastIndexOf('\nfunction autoqsarProjectShell() {', existing)
    const start = declared >= 0 && source.slice(declared, existing).trim() === lf(autoqsarProjectShell) ? declared : existing
    if (end < 0 || !source.slice(existing, end).includes('async function autoqsarCheckModelConnection(')) throw new Error('The pinned model check helpers changed.')
    source = source.slice(0, start + 1) + source.slice(end)
  }
  const errorAnchor = `${errorStart}\n\t\t\tconst connectionFailure = autoqsarConnectionFailure(node);`
  source = pinnedReplacement(source, errorStart, errorAnchor, 'friendly model error state')
  source = pinnedReplacement(source, errorAnchor, `${lf(autoqsarProjectShell)}\n${lf(autoqsarConnectionFailure)}\n${lf(autoqsarCheckModelConnection)}\n${errorAnchor}`, 'friendly model errors')
  const start = source.indexOf(errorStart), end = source.indexOf('\n\t\tfunction ', start + errorStart.length)
  if (start < 0 || end < 0) throw new Error('The pinned conversation error view changed.')
  const section = source.slice(start, end)
  const friendly = pinnedReplacement(section, 'children: node.message', 'children: connectionFailure?.message ?? node.message', 'model error message')
  const patched = pinnedReplacement(friendly, 'node.code !== void 0 &&', '!connectionFailure && node.code !== void 0 &&', 'model error code')
  source = source.slice(0, start) + patched + source.slice(end)
  return source
}

export function patchModelConnections(source) {
  source = source.replaceAll('\r\n', '\n')
  const customStart = source.indexOf('function CustomProviderCard(props) {')
  const customEnd = source.indexOf('\n\t\t//#endregion', customStart)
  if (customStart < 0 || customEnd < 0) throw new Error('The pinned custom provider card changed.')
  let custom = pinnedReplacement(source.slice(customStart, customEnd),
    'props.onClose(true);\n\t\t\t\t} catch (error) {',
    'props.onClose(true, { provider: route, displayName: displayName || route });\n\t\t\t\t} catch (error) {',
    'custom model save notice')
  // A cancelled partial save must reload its profile without announcing that
  // the missing credential succeeded. Only the full-success path has a target.
  custom = custom.replace('props.onClose(committed, { provider: route, displayName: displayName || route });', 'props.onClose(committed);')
  custom = pinnedReplacement(custom, 'const [models, setModels] = (0, react.useState)([]);', 'const [models, setModels] = (0, react.useState)([{ id: "" }]);', 'initial custom model field')
  source = source.slice(0, customStart) + custom + source.slice(customEnd)
  const feedbackOriginal = 'onClose: (changed) => {\n\t\t\t\t\t\t\t\t\tsetDeclaring(false);\n\t\t\t\t\t\t\t\t\tif (changed) controller.load();'
  const feedbackEarlier = 'onClose: (changed, target) => {\n\t\t\t\t\t\t\t\t\tsetDeclaring(false);\n\t\t\t\t\t\t\t\t\tif (changed) announceSaved(target);'
  source = pinnedReplacement(source,
    source.includes(feedbackEarlier) ? feedbackEarlier : feedbackOriginal,
    'onClose: (changed, target) => {\n\t\t\t\t\t\t\t\t\tsetDeclaring(false);\n\t\t\t\t\t\t\t\t\tif (changed) { if (target) announceSaved(target); else controller.load(); }',
    'custom model save feedback')
  source = pinnedReplacement(source,
    'const byId = new Map(models.map((model) => [textOf(model, "id"), model]));',
    `const emptyRows = picked.size ? models.flatMap((model, index) => {
                  const untouched = Object.values(model).every(value => value === undefined || value === "") && ![...editing].some(([key, value]) => key.startsWith(String(index) + ":") && String(value).trim());
                  return untouched ? [index] : [];
                }) : [];
                for (const index of [...emptyRows].reverse()) {
                  setEditing(current => reindexOnRemove(current, index));
                  setExpanded(current => new Set([...current].filter(value => value !== index).map(value => value > index ? value - 1 : value)));
                }
                const byId = new Map(models.filter((_model, index) => !emptyRows.includes(index)).map((model) => [textOf(model, "id"), model]));`,
    'empty custom model placeholder after discovery')
  const optionLabel = 'children: ({ "openai-completions": "Chat Completions", "openai-responses": "Responses", "anthropic-messages": "Anthropic Messages" })[choice] ?? choice'
  if (!source.includes(optionLabel)) {
    if (source.split('children: choice\n').length !== 3) throw new Error('The pinned model protocol choices changed.')
    source = source.replaceAll('children: choice\n', `${optionLabel}\n`)
  }
  source = pinnedReplacement(source,
    'props.credentialOnly === true ? null : (0, react_jsx_runtime.jsxs)("details", {\n\t\t\t\t\tclassName: ModelsSection_module_css_default["customized"],\n\t\t\t\t\tchildren: [(0, react_jsx_runtime.jsx)("summary", {\n\t\t\t\t\t\tclassName: ModelsSection_module_css_default["customizedSummary"],',
    'props.credentialOnly === true ? null : (0, react_jsx_runtime.jsxs)("section", {\n\t\t\t\t\tclassName: ModelsSection_module_css_default["customized"],\n\t\t\t\t\tchildren: [(0, react_jsx_runtime.jsx)("h3", {\n\t\t\t\t\t\tclassName: ModelsSection_module_css_default["fieldLabel"],',
    'visible model connection fields')
  source = pinnedReplacement(source,
    'className: ModelsSection_module_css_default["addButton"],\n\t\t\t\t\t\t\t\tdisabled: protocols.length === 0 || !state.writable,',
    'className: ModelsSection_module_css_default["primaryButton"],\n\t\t\t\t\t\t\t\tdisabled: protocols.length === 0 || !state.writable,',
    'custom connection action')
  const begin = source.indexOf('function Loaded({ injected }) {')
  const end = source.indexOf('\n\t\t//#endregion', begin)
  if (begin < 0 || end < 0) throw new Error('The pinned model settings layout changed.')
  let section = source.slice(begin, end)
  if (!section.includes('"data-autoqsar-model-actions": true')) {
    const startMarker = '\t\t\t\t\t(0, react_jsx_runtime.jsx)("div", {\n\t\t\t\t\t\tclassName: ModelsSection_module_css_default["addBlock"],'
    const start = section.indexOf(startMarker)
    const finish = section.indexOf('\t\t\t\t\t(0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Modal, {', start)
    const rowsMarker = '\t\t\t\t\t(0, react_jsx_runtime.jsx)("ul", {'
    if (start < 0 || finish < 0 || !section.includes(rowsMarker)) throw new Error('The pinned model connection actions changed.')
    const actions = section.slice(start, finish).replace('className: ModelsSection_module_css_default["addBlock"],', 'className: ModelsSection_module_css_default["addBlock"],\n\t\t\t\t\t\t"data-autoqsar-model-actions": true,')
    section = section.slice(0, start) + section.slice(finish)
    section = section.replace(rowsMarker, actions + rowsMarker)
    source = source.slice(0, begin) + section + source.slice(end)
  }
  const onboardingStart = source.indexOf('function DeepSeekOnboardingDialog(props) {')
  const onboardingEnd = source.indexOf('\n\t\t//#endregion', onboardingStart)
  if (onboardingStart < 0 || onboardingEnd < 0) throw new Error('The pinned model connection onboarding changed.')
  const previous = source.slice(onboardingStart, onboardingEnd)
  if (!previous.includes('const readiness = onboardingReadiness(state);') && !previous.includes("const ready = state.status === 'ready'")) throw new Error('Unexpected model onboarding implementation.')
  source = source.slice(0, onboardingStart) + lf(autoqsarConnectionOnboarding).replace('function autoqsarConnectionOnboarding', 'function DeepSeekOnboardingDialog') + source.slice(onboardingEnd)
  source = pinnedReplacement(source, 'id: "deepseek-official",\n\t\t\t\torder: 0,\n\t\t\t\tinject: deepSeekOnboardingInjected', 'id: "autoqsar-model-connection",\n\t\t\t\torder: 0,\n\t\t\t\tinject: deepSeekOnboardingInjected', 'model connection onboarding identity')
  // Upgrade the earlier application wording without duplicating its action
  // label. Fresh upstream bundles still take the ordinary copy patches below.
  for (const [previous, neutral] of [
    ['Use DeepSeek or add a compatible model connection with your own API address, key and model ID. Configure it in Settings, then select it in research chat.', 'Enter an API address, API key and model ID to add a compatible connection. Configure it in Settings, then select the model in research chat.'],
    ['可以使用 DeepSeek，也可以填写自己的 API 地址、API Key 和模型 ID，添加兼容连接。在设置中配置后，到研究对话选择该模型。', '填写 API 地址、API Key 和模型 ID，添加兼容连接。在设置中配置后，到研究对话选择该模型。'],
  ]) if (source.includes(previous)) source = pinnedReplacement(source, previous, neutral, 'neutral model onboarding upgrade')
  const setupHelp = [
    ['Configure an API address, API key and model ID. Custom connections support OpenAI Chat Completions, OpenAI Responses and Anthropic Messages. Select the saved model in the research chat to use it.', 'Get the API address, API key and model ID from your model service provider or laboratory administrator. Select the saved model in research chat. A model name in the chat does not mean its connection is ready. Custom connections support OpenAI Chat Completions, OpenAI Responses and Anthropic Messages.'],
    ['配置 API 地址、API Key 和模型 ID。自定义连接支持 OpenAI Chat Completions、OpenAI Responses 和 Anthropic Messages；保存后在研究对话中选择要使用的模型。', '向你的模型服务提供方或实验室管理员获取 API 地址、API Key 和模型 ID；保存后在研究对话中选择该模型。聊天中显示模型名称，不代表已经配置好连接。自定义连接支持 OpenAI Chat Completions、OpenAI Responses 和 Anthropic Messages。'],
  ]
  for (const [previous, replacement] of setupHelp) if (source.includes(previous)) source = source.replace(previous, replacement)
  const copy = [
    ['intro: "Enter your API keys to use models from the following providers."', 'intro: "Configure an API address, API key and model ID. Custom connections support OpenAI Chat Completions, OpenAI Responses and Anthropic Messages. Select the saved model in the research chat to use it."'],
    ['intro: "填入各提供方的 API 密钥即可使用其模型。"', 'intro: "配置 API 地址、API Key 和模型 ID。自定义连接支持 OpenAI Chat Completions、OpenAI Responses 和 Anthropic Messages；保存后在研究对话中选择要使用的模型。"'],
    ['customized: "Customized settings"', 'customized: "API address and models"'],
    ['customized: "自定义设置"', 'customized: "API 地址与模型"'],
    ['customAdd: "Add a custom provider"', 'customAdd: "Add custom connection"'],
    ['customAdd: "添加自定义提供方"', 'customAdd: "添加自定义连接"'],
    ['customTitle: "Custom provider"', 'customTitle: "Custom model connection"'],
    ['customTitle: "自定义提供方"', 'customTitle: "自定义模型连接"'],
    ['customRoute: "Provider ID",\n\t\t\tcustomRouteHint: "Lowercase identifier, starting with a letter, that uniquely names this provider in requests and as its credential name."', 'customRoute: "Connection ID",\n\t\t\tcustomRouteHint: "A short lowercase name such as my-lab-api. This identifies the connection, not the model."'],
    ['customRoute: "Provider ID",\n\t\t\tcustomRouteHint: "以小写字母开头的标识，在请求中唯一标识该提供方，并用于派生凭据名。"', 'customRoute: "连接标识",\n\t\t\tcustomRouteHint: "以小写字母开头，例如 my-lab-api。这是连接的名称，不是模型名。"'],
    ['create: "Create provider"', 'create: "Save connection"'],
    ['create: "创建提供方"', 'create: "保存连接"'],
    ['customNeedsModels: "A custom provider needs at least one model."', 'customNeedsModels: "Enter at least one model ID supplied by this API service."'],
    ['customNeedsModels: "自定义提供方至少需要一个模型。"', 'customNeedsModels: "请填写至少一个此 API 服务提供的模型 ID。"'],
    ['baseUrl: "Base URL"', 'baseUrl: "API base URL"'],
    ['savedProvider: "Saved {provider}."', 'savedProvider: "Saved {provider}. Select a model from this connection in research chat to use it."'],
    ['savedProvider: "已保存 {provider}。"', 'savedProvider: "已保存 {provider}。请在研究对话的模型选择器中选择此连接下的模型。"'],
    ['add: "Add provider"', 'add: "Add catalog connection"'],
    ['add: "添加提供方"', 'add: "添加已有品牌连接"'],
    ['onboardingTitle: "Add an API key to get started"', 'onboardingTitle: "Connect your research model"'],
    ['onboardingTitle: "添加一个 API Key 开始使用"', 'onboardingTitle: "连接你的研究模型"'],
    ['onboardingDescription: "Configure the official DeepSeek provider to start building."', 'onboardingDescription: "Enter an API address, API key and model ID to add a compatible connection. Configure it in Settings, then select the model in research chat.",\n\t\t\tonboardingConfigure: "Configure model connection"'],
    ['onboardingDescription: "配置 DeepSeek 官方模型，即可开始使用。"', 'onboardingDescription: "填写 API 地址、API Key 和模型 ID，添加兼容连接。在设置中配置后，到研究对话选择该模型。",\n\t\t\tonboardingConfigure: "配置模型连接"'],
  ]
  for (const [old, replacement] of copy) {
    const updated = setupHelp.reduce((text, [previous, next]) => text.replace(previous, next), replacement)
    source = pinnedReplacement(source, old, updated, `model connection copy ${old.split(':')[0]}`)
  }
  return source
}
export function patchResearchHeadlines(source) {
  const pairs = [
    [['"hero.headline": "探索未至之境"', '"hero.headline": "从问题走向可复用的发现"', '"hero.headline": "今天想研究什么？"'], '"hero.headline": "从分子数据到可靠预测"'],
    [['"hero.headline": "Into the Unknown"', '"hero.headline": "From questions to reusable findings"', '"hero.headline": "What would you like to explore?"'], '"hero.headline": "From molecular data to reliable predictions"'],
    [['"placeholder.hero": "描述你想要构建的内容"'], '"placeholder.hero": "描述你的研究问题"'],
    [['"placeholder.hero": "Describe what you want to build"'], '"placeholder.hero": "Describe your research question"'],
  ]
  for (const [previous, replacement] of pairs) {
    const old = previous.find(value => source.includes(value))
    if (old) source = source.replace(old, replacement)
    else if (!source.includes(replacement)) throw new Error('The pinned conversation copy changed; review the application adapter before upgrading.')
  }
  return source
}

/** The outer application owns product identity; the conversation hero needs one heading. */
export function patchResearchHero(source) {
  source = source.replaceAll('\r\n', '\n')
  const mark = `\t\t\t\t\t\t\t(0, react_jsx_runtime.jsx)("span", {
\t\t\t\t\t\t\t\tclassName: HeroShell_module_css_default.fishHitbox,
\t\t\t\t\t\t\t\tchildren: renderSlot("conversation.hero.brand.mark", {
\t\t\t\t\t\t\t\t\tsize: 34,
\t\t\t\t\t\t\t\t\tclassName: HeroShell_module_css_default.fish
\t\t\t\t\t\t\t\t}, { fallback: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.FishLogo, {
\t\t\t\t\t\t\t\t\tsize: 34,
\t\t\t\t\t\t\t\t\tclassName: HeroShell_module_css_default.fish
\t\t\t\t\t\t\t\t}) })
\t\t\t\t\t\t\t}),`
  source = pinnedReplacement(source, mark, '\t\t\t\t\t\t\tnull /* QSAR-Evo: no duplicate hero mark. */,', 'conversation hero mark')
  const badge = `\t\t\t\t\t\t\t(0, react_jsx_runtime.jsx)("span", {
\t\t\t\t\t\t\t\tclassName: HeroShell_module_css_default.previewBadge,
\t\t\t\t\t\t\t\tchildren: t("hero.preview")
\t\t\t\t\t\t\t})`
  return pinnedReplacement(source, badge, '\t\t\t\t\t\t\tnull /* QSAR-Evo: no duplicate product badge. */', 'conversation hero badge')
}

/** Declare an application-owned hero seat on the official slot registry. */
export function patchQsarHero(source) {
  source = source.replaceAll('\r\n', '\n')
  const taskDeclaration = '"conversation.hero.tasks": {\n\t\t\t\t\t\tkind: "single",\n\t\t\t\t\t\tscope: "session-maybe"\n\t\t\t\t\t}'
  const declarations = source.split('"conversation.hero.tasks":').length - 1
  if (declarations > 1 || declarations === 1 && !source.includes(taskDeclaration)) throw new Error('The pinned QSAR hero slot declaration changed; review the application adapter before upgrading.')
  source = pinnedReplacement(source,
    '\t\t\t\t\t"conversation.hero.brand.mark": {\n\t\t\t\t\t\tkind: "single",',
    '\t\t\t\t\t"conversation.hero.tasks": {\n\t\t\t\t\t\tkind: "single",\n\t\t\t\t\t\tscope: "session-maybe"\n\t\t\t\t\t},\n\t\t\t\t\t"conversation.hero.brand.mark": {\n\t\t\t\t\t\tkind: "single",',
    'QSAR hero slot declaration')
  source = pinnedReplacement(source,
    '\t\t\t\t\tzone !== void 0 && renderSlot("conversation.input.dock", zone),\n\t\t\t\t\tinputBar',
    '\t\t\t\t\tzone !== void 0 && renderSlot("conversation.input.dock", zone),\n\t\t\t\t\tinputBar,\n\t\t\t\t\thero && renderSlot("conversation.hero.tasks", { session, input: inputState, disabled: inert })',
    'QSAR hero task render site')
  for (const [headline, subtitle] of [
    ['从分子数据到可靠预测', '围绕目标端点、分子表征与可靠评估，推进你的 QSAR 研究。'],
    ['From molecular data to reliable predictions', 'Define endpoints, explore molecular representations and evaluate QSAR models reliably.'],
  ]) source = pinnedReplacement(source, `"hero.headline": "${headline}"`, `"hero.headline": "${headline}",\n\t\t\t"hero.subtitle": "${subtitle}"`, 'QSAR hero subtitle locale')
  source = pinnedReplacement(source,
    '(0, react_jsx_runtime.jsx)("div", { className: HeroShell_module_css_default.body })',
    '(0, react_jsx_runtime.jsx)("p", { className: "aq-qsar-subtitle", children: t("hero.subtitle") })',
    'QSAR hero subtitle')
  const headlineCss = '.pXSMma_headline{color:var(--dsw-alias-label-primary);grid-template-columns:34px auto auto;justify-content:center;align-items:center;column-gap:10px;font-size:26px;font-weight:500;line-height:32px;display:grid}'
  const qsarHeadlineCss = '.pXSMma_headline{color:var(--dsw-alias-label-primary);text-align:center;text-wrap:balance;font-size:clamp(22px,3.2vw,28px);font-weight:500;line-height:1.25;display:block}'
  source = pinnedReplacement(source, headlineCss, qsarHeadlineCss, 'QSAR hero heading layout')
  source = pinnedReplacement(source,
    '.wSkVaW_root[data-phase=hero] .wSkVaW_scrollBody{justify-content:center;overflow-y:auto}',
    '.wSkVaW_root[data-phase=hero] .wSkVaW_scrollBody{justify-content:safe center;overflow-y:auto}',
    'QSAR hero short-window scroll alignment')
  const anchorCss = '.pXSMma_modalAction{min-width:72px}'
  const taskCss = '.aq-qsar-subtitle{margin:0;color:var(--dsw-alias-label-secondary);text-align:center;font-size:13px;line-height:20px;text-wrap:balance}.aq-qsar-starters{box-sizing:border-box;width:100%;min-width:0;padding:4px 16px 0}.aq-qsar-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.aq-qsar-task{box-sizing:border-box;display:flex;flex-direction:column;align-items:flex-start;gap:3px;min-width:0;min-height:66px;padding:11px 13px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);text-align:left;font-family:inherit;cursor:pointer;overflow-wrap:anywhere}.aq-qsar-task:not(:disabled):hover{background:var(--dsw-alias-interactive-bg-hover)}.aq-qsar-task:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}.aq-qsar-task:disabled{cursor:default;opacity:.58}.aq-qsar-task-title{font-size:13px;font-weight:600;line-height:19px}.aq-qsar-task-detail{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:17px}.aq-qsar-task-hint{min-height:18px;margin:7px 2px 0;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:18px;overflow-wrap:anywhere}@media(max-width:480px){.aq-qsar-grid{grid-template-columns:minmax(0,1fr)}.aq-qsar-task{min-height:56px;padding:9px 11px}}'
  return pinnedReplacement(source, anchorCss, anchorCss + taskCss, 'QSAR hero task styles')
}

/** Adjust the native layout's own geometry, keeping drag handles and grid tracks aligned. */
/** The chat names the component that injected context; show its short name instead of the upstream package scope. */
export function patchContextSourceLabel(source) {
  return pinnedReplacement(source,
    '\t\t\t\t\t\t"data-context-source": true,\n\t\t\t\t\t\tchildren: provenance.label\n',
    '\t\t\t\t\t\t"data-context-source": true,\n\t\t\t\t\t\tchildren: String(provenance.label).replace(/^@[a-z0-9-]+\\/dsh-/, "")\n',
    'context source label')
}

export function patchCompactSidebar(source) {
  const pairs = [
    ['clampWidth(sidebar, 264, 420)', 'clampWidth(sidebar, 232, 420)'],
    ['panels.sidebar === 0 ? 280 : panels.sidebar', 'panels.sidebar === 0 ? 232 : panels.sidebar'],
    ['sidebar: 280,', 'sidebar: 232,'],
    ['clampWidth(px, 264, 420)', 'clampWidth(px, 232, 420)'],
    ['d.sidebar = d.sidebar === 0 ? 280 : 0;', 'd.sidebar = d.sidebar === 0 ? 232 : 0;'],
  ]
  for (const [previous, replacement] of pairs) source = pinnedReplacement(source, previous, replacement, 'sidebar geometry')
  return source
}

export function prepareBranding(appRoot = root) {
  const brand = path.join(appRoot, 'node_modules/@deepseek-ai/dsh-client-ui-brand-official/lib/client.js')
  const current = readFileSync(brand, 'utf8')
  if (!current.includes('sidebar.brand.mark') || !current.includes('@deepseek-ai/dsh-client-ui-brand-official')) throw new Error('Unexpected Harness brand module; review before adapting.')
  const branded = readFileSync(path.join(appRoot, 'src/autoqsar/harness-brand-client.js'), 'utf8')
  if (current !== branded) writeFileSync(brand, branded)
  const conversation = path.join(appRoot, 'node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js')
  const source = readFileSync(conversation, 'utf8')
  const patched = patchContextSourceLabel(patchModelConnectionChecks(patchProjectDraftWorkspace(patchProjectConversationPicker(patchProjectWorkspacePicker(patchQsarHero(patchResearchHero(patchResearchHeadlines(source))))))))
  if (patched !== source) writeFileSync(conversation, patched)
  const runtime = path.join(appRoot, 'node_modules/@deepseek-ai/dsh-client-runtime/lib/client.js')
  const runtimeSource = readFileSync(runtime, 'utf8')
  const runtimePatched = patchProjectNewSession(patchProjectRestoration(runtimeSource))
  if (runtimePatched !== runtimeSource) writeFileSync(runtime, runtimePatched)
  const workspaceBrowser = path.join(appRoot, 'node_modules/@deepseek-ai/dsh-client-ui-workspace/lib/client.js')
  const workspaceSource = readFileSync(workspaceBrowser, 'utf8')
  const workspacePatched = patchProjectSessionOrder(patchProjectSessionBrowser(workspaceSource))
  if (workspacePatched !== workspaceSource) writeFileSync(workspaceBrowser, workspacePatched)
  const layout = path.join(appRoot, 'node_modules/@deepseek-ai/dsh-client-ui-layout/lib/client.js')
  const layoutSource = readFileSync(layout, 'utf8')
  const layoutPatched = patchCompactSidebar(layoutSource)
  if (layoutPatched !== layoutSource) writeFileSync(layout, layoutPatched)
  const nativeSettings = path.join(appRoot, 'node_modules/@deepseek-ai/dsh-client-ui-settings-general/lib/client.js')
  const settingsSource = readFileSync(nativeSettings, 'utf8')
  const settingsPatched = patchSettingsBridge(settingsSource)
  if (settingsPatched !== settingsSource) writeFileSync(nativeSettings, settingsPatched)
  const modelsSettings = path.join(appRoot, 'node_modules/@deepseek-ai/dsh-client-ui-settings-models/lib/client.js')
  const modelsSource = readFileSync(modelsSettings, 'utf8')
  const modelsPatched = patchModelConnections(patchResearchWelcome(modelsSource))
  if (modelsPatched !== modelsSource) writeFileSync(modelsSettings, modelsPatched)
  const modelSelection = path.join(appRoot, 'node_modules/@deepseek-ai/dsh-client-ui-model-selection/lib/client.js')
  const selectionSource = readFileSync(modelSelection, 'utf8')
  const selectionPatched = patchModelSelection(selectionSource)
  if (selectionPatched !== selectionSource) writeFileSync(modelSelection, selectionPatched)
  const renderer = path.join(appRoot, 'node_modules/@deepseek-ai/dsh-client-ui-renderer/lib/client.js')
  const rendererSource = readFileSync(renderer, 'utf8')
  const originalTitle = 'const productTitle = "DeepSeek Harness";'
  const appTitle = 'const productTitle = "QSAR-Evo";'
  if (!rendererSource.includes(originalTitle) && !rendererSource.includes(appTitle)) throw new Error('The pinned Harness title changed; review the branding adapter before upgrading.')
  if (rendererSource.includes(originalTitle)) writeFileSync(renderer, rendererSource.replace(originalTitle, appTitle))
  const frontend = path.join(appRoot, 'node_modules/@deepseek-ai/dsh-web-frontend/dist')
  const shell = path.join(frontend, 'index.html')
  const shellSource = readFileSync(shell, 'utf8')
  const shellPatched = shellSource.replace('<title>DeepSeek Harness</title>', '<title>QSAR-Evo</title>')
    .replace('type="image/svg+xml" href="/favicon.svg"', 'type="image/png" href="/autoqsar/icon.png"')
  if (!shellPatched.includes('<title>QSAR-Evo</title>')) throw new Error('The pinned Harness HTML title changed; review before adapting.')
  if (shellPatched !== shellSource) writeFileSync(shell, shellPatched)
  const manifestFile = path.join(frontend, 'manifest.webmanifest')
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'))
  Object.assign(manifest, { name: 'QSAR-Evo', short_name: 'QSAR-Evo', start_url: '/autoqsar', icons: [{ src: '/autoqsar/icon.png', sizes: 'any', type: 'image/png', purpose: 'any' }] })
  writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n')
  const scriptMatch = shellSource.match(/src="\/assets\/([^"/]+\.js)"/)
  if (!scriptMatch) throw new Error('The pinned Harness HTML entry changed; review before adapting.')
  const shellBundle = path.join(frontend, 'assets', scriptMatch[1])
  const bundleSource = readFileSync(shellBundle, 'utf8')
  const oldWordmark = 'Gt.wordmark,"HARNESS"'
  const appWordmark = 'Gt.wordmark,"QSAR-Evo"'
  if (!bundleSource.includes(oldWordmark) && !bundleSource.includes(appWordmark)) throw new Error('The pinned Harness loading mark changed; review before adapting.')
  if (bundleSource.includes(oldWordmark)) writeFileSync(shellBundle, bundleSource.replace(oldWordmark, appWordmark))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) prepareBranding()
