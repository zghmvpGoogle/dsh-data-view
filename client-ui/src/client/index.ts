/**
 * Data-analyst workbench, browser half. Registers into documented dsh Web
 * extension points only:
 *
 * - `tool.call.toolview` keys for every analysis tool (design doc §3.2):
 *   compact rows whose bodies open the full card;
 * - a Conversation Turn Definition plus a `conversation.chat.turnTail` entry
 *   that render the Turn's answer cards — the four-part reply of `render`, the
 *   health, import, diff, and export cards — beneath the closing prose;
 * - a right-Sidebar page type, 计算过程, opened from any tagged number;
 * - a `main` panel, 指标库, with its `sidebar.panellist` entry (order 5); it reads the
 *   Host's `dsaLibrary` Remote (see `remote.ts`);
 * - a `main` panel, 数据分析, with its `sidebar.panellist` entry (order 6);
 *   assessment results, reconciliations, and version impact;
 * - a `main` panel, 数据源, with its `sidebar.panellist` entry (order 7); it
 *   manages external PostgreSQL connections and reads only the primary one;
 * - a `conversation.session.header.actions` chip naming the scheme version
 *   and data batch;
 * - a `conversation.input.dock` row of starter questions on a blank session.
 *   A click fills the composer draft and focuses it; it does not send.
 *
 * No dsh package is modified. Every surface shares one workbench store for
 * library navigation and the analyst's decisions.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
// Type-only: Context merges for ctx.locale, ctx.slots, ctx.sidebarRight(Tabs), and the slot maps.
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
// Type-only: Context merge for ctx.sessions (the scope SessionInputResolver.for addresses).
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type { TraceTarget, WorkbenchInjected } from './contract.ts'
import { SchemeChip } from './header/SchemeChip.tsx'
import { AnalysisIcon } from './analysis/AnalysisIcon.tsx'
import { AnalysisPage } from './analysis/AnalysisPage.tsx'
import { DataSourceIcon } from './datasources/DataSourceIcon.tsx'
import { DataSourcesPage } from './datasources/DataSourcesPage.tsx'
import { LibraryIcon } from './header/LibraryIcon.tsx'
import { fillStarterDraft } from './starters/fill.ts'
import { StarterDock, type StartersInjected } from './starters/StarterDock.tsx'
import { LibraryPage } from './library/LibraryPage.tsx'
import { en, NS, zh, type DsaKey } from './locales.ts'
import { bindOpenDataSources, bindOpenMappings, bindStartChat } from './library/measures/ask.ts'
import { bindSendPrompt } from './proposals/actions.ts'
import { announce } from './results/announce.ts'
import { requestBoard } from './boards/nav.ts'
import { LegacyBoardPanel, LEGACY_BOARD_KIND, LEGACY_BOARD_TYPE_ID } from './results/LegacyBoard.tsx'
import { noteResult as tellPanel, resultsAddress } from './results/live.ts'
import { RESULTS_KIND, RESULTS_TYPE_ID, ResultPanel, ResultTitle } from './results/ResultPanel.tsx'
import { autoOff, setTabState, tabState } from './results/session-state.ts'
import { bindLibraryRemote, mountLibraryRemote } from './remote.ts'
import { createWorkbenchStore, type AnalysisTab, type LibraryTab } from './store.ts'
import { routeTrace } from './trace/page-trace.ts'
import { RUN_TRACE_KIND, RUN_TRACE_TYPE_ID, RunTracePanel, runTraceAddress } from './trace/RunTrace.tsx'
import { TRACE_KIND, TRACE_TYPE_ID, TracePanel, TraceTitle } from './trace/TracePanel.tsx'
import { DSA_TOOLS, DsaToolView } from './views/ToolView.tsx'
import { TurnCards } from './turn/TurnCards.tsx'
import { dsaTurnDefinition } from './turn/turn-cards.ts'
import './provenance.css'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Data-analyst workbench copy. */
    dsa: DsaKey
  }
}

/** The id shared by the sidebar entry and the library panel it opens. */
const PANEL_ID = 'dsa-metrics' as MainPanelId

/** The id shared by the sidebar entry and the analysis panel it opens. */
const ANALYSIS_PANEL_ID = 'dsa-analysis' as MainPanelId

/** The id shared by the sidebar entry and the data-source panel it opens. */
const SOURCES_PANEL_ID = 'dsa-datasources' as MainPanelId

/**
 * Services: dictionaries, slot registry, layout, and the right Sidebar; `remote`
 * carries the Host's `dsaLibrary` namespace, read lazily so a late mount is tolerated.
 * `conversation` is the input registry (`SessionInputResolver`); `sessions` borrows
 * the retained Agent scope that `input.for` addresses.
 */
export const inject = ['slots', 'locale', 'layout', 'sidebarRight', 'sidebarRightTabs', 'uiConversation', 'remote', 'conversation', 'sessions', 'uiWorkspace']

/**
 * Client plugin body: mount the `dsaLibrary` Remote, then register the surfaces.
 * @param ctx - client root context.
 * @returns the Remote's disposer.
 */
export async function apply(ctx: ClientContext): Promise<() => Promise<void>> {
  const unmount = await mountLibraryRemote(ctx)
  register(ctx)
  return unmount
}

function register(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsa-ui: dictionaries')
  const t = ctx.locale.bind(NS)
  // A mounted namespace is the service `remote.dsaLibrary`: `ctx.remote.dsaLibrary` throws for a plugin that does not inject it, `ctx.get` returns undefined until mounted.
  bindLibraryRemote(() => (ctx as unknown as { get: (key: string) => unknown }).get('remote.dsaLibrary'))

  // The confirm button of a proposal card sends its confirmation into the conversation (see proposals/actions.ts).
  bindSendPrompt(async (sessionId, text) => {
    const session = (ctx as unknown as { get: (key: string) => { prompt?: (request: unknown) => Promise<{ ok?: boolean; error?: { message?: string } }> } | undefined }).get('remote.session')
    if (!session?.prompt) throw new Error('会话服务不可用，无法发送确认')
    const result = await session.prompt({ requestId: globalThis.crypto.randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text }] })
    if (result.ok === false) throw new Error(result.error?.message ?? '确认消息发送失败')
  })

  // 让助手映射: a new conversation, then the first message, then open it. Missing services surface on the button.
  bindStartChat(async (text) => {
    const get = (ctx as unknown as { get?: (key: string) => unknown }).get?.bind(ctx)
    const sessions = ctx.sessions
    const remoteSession = get?.('remote.session') as { prompt?: (request: unknown) => Promise<{ ok?: boolean; error?: { message?: string } } | undefined> } | undefined
    const workspace = (ctx as unknown as { uiWorkspace?: { openSession?: (id: string) => void } }).uiWorkspace
      ?? get?.('uiWorkspace') as { openSession?: (id: string) => void } | undefined
    if (!sessions?.create || !remoteSession?.prompt || !workspace?.openSession) throw new Error('会话服务不可用，无法新开对话')
    const id = await sessions.create()
    const result = await remoteSession.prompt({ requestId: globalThis.crypto.randomUUID(), sessionId: id, mode: 'queue', content: [{ type: 'text', text }] })
    if (result?.ok === false) throw new Error(result.error?.message ?? '消息发送失败')
    workspace.openSession(id)
  })
  bindOpenDataSources(() => { ctx.layout.selectPanel(SOURCES_PANEL_ID) })

  // One store instance for every workbench surface: the library page reads
  // the navigation and decisions the tool cards write. The slot runtime binds
  // one handle to one scope, so the root page and the Session-scoped cards get
  // separate handles over the same instance.
  const handle = createWorkbenchStore(), instance = handle.create()
  const rootStore: typeof handle = { ...handle, create: () => instance }
  const sessionStore: typeof handle = { ...handle, create: () => instance }

  const openAnalysis = (tab?: AnalysisTab) => {
    if (tab !== undefined) instance.actions.setAnalysisTab(tab)
    ctx.layout.selectPanel(ANALYSIS_PANEL_ID)
  }
  // A turn that already opened the 结果 tab does not expand it again after the user collapsed the column (§4.3).
  const openedAt = new Map<string, number>()
  const TURN_MS = 5 * 60_000
  const workbench: WorkbenchInjected = {
    // A trace of a stored run opens as a resource tab whose address names it, so it survives a reload;
    // a fixture trace record travels in the page tab's parameters.
    // Without a conversation on screen (数据分析, 指标库) the right column throws; the page drawer shows it (F0.2).
    openTrace: (target: TraceTarget) => {
      routeTrace(target, x => {
        if ('runId' in x) ctx.sidebarRight.openResource(runTraceAddress(x.runId, x.traceId))
        else ctx.sidebarRight.openTab(TRACE_KIND, { params: { trace: x } })
      })
    },
    openLibrary: (tab?: LibraryTab, metric?: string) => {
      // Old cards and links that opened 考核结果 now land on 数据分析.
      if (tab === 'results') {
        openAnalysis('results')
        return
      }
      if (tab !== undefined) instance.actions.focus(tab, metric)
      ctx.layout.selectPanel(PANEL_ID)
    },
    openAnalysis,
    openBoardPage: (boardId) => {
      if (boardId) requestBoard(boardId)
      openAnalysis('boards')
    },
    openResult: (sessionId, ref) => {
      setTabState(sessionId, { dismissed: false, ...(ref ? { active: ref } : {}) })
      ctx.sidebarRight.openResource(resultsAddress(sessionId))
      tellPanel(sessionId, ref ?? '')
    },
    noteResult: (sessionId, ref, live) => {
      const state = tabState(sessionId)
      const decision = announce({
        live, dismissed: state.dismissed, autoOff: autoOff(), pinned: state.pinned,
        expanded: ctx.sidebarRight.isExpanded(), onResults: ctx.sidebarRight.active()?.kind === RESULTS_KIND,
        openedThisTurn: Date.now() - (openedAt.get(sessionId) ?? 0) < TURN_MS,
      })
      if (decision === 'none') return
      if (decision === 'open' || decision === 'switch') setTabState(sessionId, { active: ref })
      if (decision === 'open') {
        openedAt.set(sessionId, Date.now())
        try { ctx.sidebarRight.openResource(resultsAddress(sessionId)) } catch { /* the conversation left the screen meanwhile */ }
      }
      tellPanel(sessionId, ref)
    },
  }

  // Analysis tool cards, keyed by wire Tool name.
  ctx.slots.inject('tool.call.toolview', function* () {
    for (const tool of DSA_TOOLS) {
      yield ctx.slots.register({
        name: 'tool.call.toolview', key: tool, locale: NS, store: sessionStore,
        inject: (sessionId: string): WorkbenchInjected => ({ ...workbench, sessionId }),
      }, DsaToolView)
    }
  })

  bindOpenMappings(() => { workbench.openLibrary('measures') })

  // Turn-level answers: a Turn Definition collects the result cards and the
  // Turn tail renders them beneath the closing prose.
  ctx.effect(() => ctx.uiConversation.events.register(dsaTurnDefinition), 'dsa-ui: turn cards definition')
  ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
    name: 'conversation.chat.turnTail', id: 'dsa-cards', order: 5, locale: NS, store: sessionStore,
    inject: (sessionId: string): WorkbenchInjected => ({ ...workbench, sessionId }),
  }, TurnCards))

  // 计算过程: a right-Sidebar page opened from any tagged number.
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: TRACE_TYPE_ID, kind: TRACE_KIND, priority: 'extension', title: () => t('trace.tab'),
  }), 'dsa-ui: trace tab type')
  ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab', key: TRACE_TYPE_ID, locale: NS,
  }, TracePanel))
  ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab.title', key: TRACE_TYPE_ID, locale: NS,
  }, TraceTitle))
  // The same tab for a trace of a stored engine run, a resource type so that dsh restores it from its address.
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: RUN_TRACE_TYPE_ID, kind: RUN_TRACE_KIND, patterns: ['dsh-resource://dsa-trace/**'], priority: 'extension', title: () => t('trace.tab'),
  }), 'dsa-ui: run trace tab type')
  ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab', key: RUN_TRACE_TYPE_ID, locale: NS,
    inject: (): WorkbenchInjected => workbench,
  }, RunTracePanel))
  ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab.title', key: RUN_TRACE_TYPE_ID, locale: NS,
  }, TraceTitle))

  // 结果: a conversation's results, one resource tab per conversation so dsh restores it from its address (§4.1).
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: RESULTS_TYPE_ID, kind: RESULTS_KIND, patterns: ['dsh-resource://dsa-results/**'], priority: 'extension', title: () => t('result.tab'),
  }), 'dsa-ui: results tab type')
  ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab', key: RESULTS_TYPE_ID, locale: NS,
    inject: (): WorkbenchInjected => workbench,
  }, ResultPanel))
  ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab.title', key: RESULTS_TYPE_ID, locale: NS,
  }, ResultTitle))
  // Closing the tab means: stop opening it by itself in this conversation (a click on 在右侧查看 undoes it).
  ctx.effect(() => {
    const controller = ctx.sidebarRight as unknown as { registerCloseHandler?: (kind: string, handler: (sessionId: string) => void) => () => void }
    return controller.registerCloseHandler?.(RESULTS_KIND, sessionId => { setTabState(sessionId, { dismissed: true }) }) ?? (() => {})
  }, 'dsa-ui: results tab close')
  // The tab of the first version (dsa-board) may still be in saved layouts: it says where the results went.
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: LEGACY_BOARD_TYPE_ID, kind: LEGACY_BOARD_KIND, priority: 'extension', title: () => t('result.tab'),
  }), 'dsa-ui: legacy board tab type')
  ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab', key: LEGACY_BOARD_TYPE_ID, locale: NS,
  }, LegacyBoardPanel))
  ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab.title', key: LEGACY_BOARD_TYPE_ID, locale: NS,
  }, ResultTitle))

  // 指标库: a global main panel with its left-sidebar entry.
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: PANEL_ID, locale: NS, store: rootStore,
    inject: (): WorkbenchInjected => workbench,
  }, LibraryPage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 5, locale: NS, label: () => t('library.panel'),
  }, LibraryIcon))

  // 数据分析: results, reconciliations, and version impact. Same version as 指标库.
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: ANALYSIS_PANEL_ID, locale: NS, store: rootStore,
    inject: (): WorkbenchInjected => workbench,
  }, AnalysisPage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: ANALYSIS_PANEL_ID, order: 6, locale: NS, label: () => t('analysis.panel'),
  }, AnalysisIcon))

  // 数据源: a global main panel beside 数据分析. Every read uses the primary connection.
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: SOURCES_PANEL_ID, locale: NS,
  }, DataSourcesPage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: SOURCES_PANEL_ID, order: 7, locale: NS, label: () => t('datasources.panel'),
  }, DataSourceIcon))

  // Scheme version and data batch beside the Session title.
  ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
    name: 'conversation.session.header.actions', id: 'dsa-scheme', order: 10, locale: NS,
    inject: (): WorkbenchInjected => workbench,
  }, SchemeChip))

  // Blank-session questions above the composer. Fill the draft; do not send.
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'dsa-starters', order: 40, locale: NS,
    inject: (sessionId): StartersInjected => ({
      fillDraft: (text) => {
        // sessions.scope borrows the retained Agent context; conversation.input is the resolver.
        const actx = ctx.sessions.scope(sessionId)
        if (actx === undefined) throw new Error(`dsa starters: session "${sessionId}" resolved no scope`)
        fillStarterDraft(ctx.conversation.input.for(actx), text)
      },
    }),
  }, StarterDock))
}
