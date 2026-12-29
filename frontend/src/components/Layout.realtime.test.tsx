// @vitest-environment jsdom
// 本分支有意保留自家静态 NAV_GROUPS 导航，未采纳上游 v0.5.4 的可配置 nav_layout
// 文件夹、EXT 标签、rail 弹层、页脚设置入口与信息栏迁移等特性；对应导航/布局用例
// 仅存在于 main_sns_v1 的同名测试。这里只保留与分支无关的实时行情开关与数据同步行为。
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Layout } from './Layout'
import { api, type Preferences } from '@/lib/api'
import { QK } from '@/lib/queryKeys'
import { toast } from '@/components/Toast'

const layoutMocks = vi.hoisted(() => ({
  desktop: true,
  prefs: {} as Partial<Preferences>,
}))

vi.mock('@/lib/api', () => ({ api: {
  dataSources: vi.fn(async () => ({
    builtin: [], custom: [], plugins: [{ name: 'fuyao', display_name: 'fuyao' }],
  })),
  analysisMenus: vi.fn(async () => ({ items: [] })),
  indexQuotes: vi.fn(async () => ({ rows: [] })),
  watchlistGroups: vi.fn(async () => ({ groups: [] })),
  watchlistList: vi.fn(async () => ({ symbols: [] })),
  watchlistEnriched: vi.fn(async () => ({ rows: [] })),
  pipelineJobs: vi.fn(async () => ({ active_id: null, items: [] })),
  dataIntegrity: vi.fn(async () => ({ report: null, blocking_assets: [], data_revisions: {} })),
  alertsList: vi.fn(async () => ({ total: 0 })),
  quoteStatus: vi.fn(),
  updateRealtimeQuotes: vi.fn(async (enabled: boolean) => ({
    realtime_quotes_enabled: enabled, realtime_allowed: true,
  })),
  miningRuns: vi.fn(async () => ({ items: [] })),
  intradayRefresh: vi.fn(async () => ({})),
} }))
vi.mock('@/lib/useSharedQueries', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/useSharedQueries')>(),
  useSettings: () => ({ data: { onboarding_completed: true } }),
  useCapabilityMatrix: () => ({ data: { capabilities: [] } }),
  usePreferences: () => ({ data: layoutMocks.prefs }),
  useVersion: () => ({ data: { version: '0.4.1' } }),
}))
vi.mock('@/lib/useQuoteStream', () => ({
  useQuoteStream: () => {}, useQuoteStreamStatus: () => 'connected',
}))
vi.mock('@/lib/updateCheck', () => ({
  useUpdateCheck: () => ({ status: 'latest', info: null }),
}))
vi.mock('@/lib/useMediaQuery', () => ({ useIsDesktop: () => layoutMocks.desktop }))
vi.mock('@/extensions/registry', () => ({ getFrontendExtensionNavigation: () => [] }))
vi.mock('@/extensions/ExtensionSlot', () => ({ ExtensionSlot: () => null }))
vi.mock('@/components/Toast', () => ({ ToastContainer: () => null, toast: vi.fn() }))
vi.mock('@/components/AlertToast', () => ({ AlertToastContainer: () => null }))
vi.mock('@/components/financials/AiAnalysisHost', () => ({ AiAnalysisHost: () => null }))
vi.mock('@/components/financials/AiReportBubble', () => ({ AiReportBubble: () => null }))
vi.mock('@/components/stock-analysis/StockAnalysisHost', () => ({ StockAnalysisHost: () => null }))
vi.mock('@/components/stock-analysis/StockAnalysisBubble', () => ({ StockAnalysisBubble: () => null }))

let host: HTMLDivElement
let root: Root
let client: QueryClient

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.clearAllMocks()
  layoutMocks.desktop = true
  layoutMocks.prefs = { realtime_data_provider: 'fuyao', realtime_quotes_enabled: false }
  vi.mocked(api.quoteStatus).mockResolvedValue({ enabled: false, running: false, paused: false,
    is_trading_hours: false, mode: 'none', realtime_allowed: false } as Awaited<ReturnType<typeof api.quoteStatus>>)
  localStorage.clear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  client = new QueryClient({ defaultOptions: { queries: {
    retry: false, staleTime: Infinity,
  } } })
})

async function mountLayout() {
  await act(async () => root.render(<MemoryRouter initialEntries={['/watchlist']}><QueryClientProvider client={client}>
    <Layout />
  </QueryClientProvider></MemoryRouter>))
}

afterEach(async () => {
  await act(async () => root.unmount())
  client.clear()
  host.remove()
})

async function toggleWithCachedPermission(cachedAllowed: boolean, currentAllowed: boolean) {
  const status = (allowed: boolean) => ({
    enabled: false, running: false, paused: false, is_trading_hours: false,
    mode: allowed ? 'full_market' : 'none', realtime_allowed: allowed,
  }) as Awaited<ReturnType<typeof api.quoteStatus>>
  client.setQueryData(QK.quoteStatus, status(cachedAllowed))
  vi.mocked(api.quoteStatus).mockResolvedValue(status(currentAllowed))
  await act(async () => root.render(
    <MemoryRouter><QueryClientProvider client={client}><Layout /></QueryClientProvider></MemoryRouter>,
  ))
  const button = host.querySelector<HTMLButtonElement>('button[aria-label="开启实时行情"]')
  expect(button).not.toBeNull()
  await act(async () => button!.click())
  // Query/mutation observer notifications are batched on a timer tick.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

it('切到 fuyao 后开启时重新校验权限, 不复用 TickFlow 的旧不可用状态', async () => {
  await toggleWithCachedPermission(false, true)
  expect(api.quoteStatus).toHaveBeenCalled()
  expect(api.updateRealtimeQuotes).toHaveBeenCalledWith(true)
  expect(toast).not.toHaveBeenCalled()
})

it('当前源已不可用时不复用旧可用状态开启', async () => {
  await toggleWithCachedPermission(true, false)
  expect(api.quoteStatus).toHaveBeenCalled()
  expect(api.updateRealtimeQuotes).not.toHaveBeenCalled()
  expect(toast).toHaveBeenCalledWith(expect.stringContaining('数据源'), 'error')
})

it('名单同步失败只提示一次，且不显示成功勾选', async () => {
  const key = QK.pipelineJobsList(1)
  const error = '股票名单同步失败，深市（SZ）返回空名单，已重试 2 次。已保留原名单。'
  const job = { id: 'sync', status: 'failed', stage: 'sync_instruments', error, finished_at: new Date().toISOString() }
  client.setQueryData(key, { active_id: null, jobs: [{ ...job, id: 'old' }] })
  await mountLayout()
  expect(toast).not.toHaveBeenCalled()

  async function update(active_id: string | null, latest: object) {
    await act(async () => {
      client.setQueryData(key, { active_id, jobs: [latest] })
      await new Promise(r => setTimeout(r, 10))
    })
  }
  await update('sync', { id: 'sync', status: 'running', stage: 'sync_instruments' })
  await update(null, job)
  expect(toast).toHaveBeenCalledWith(error, 'error')
  expect(host.querySelector('[aria-label="同步完成"]')).toBeNull()
  await update(null, { ...job, duration_s: 5 })
  expect(toast).toHaveBeenCalledTimes(1)
  // 快速失败的任务可能在两次轮询之间启动并结束。
  await update(null, { ...job, id: 'retry' })
  expect(toast).toHaveBeenCalledTimes(2)
  await update(null, { ...job, id: 'other', stage: 'done', error: '其他步骤失败' })
  expect(toast).toHaveBeenCalledTimes(2)
})

it.each(['succeeded', 'failed'] as const)('离开数据页后, 分钟补拉 %s 仍刷新体检和分钟缓存', async status => {
  vi.mocked(api.pipelineJobs).mockResolvedValue({ active_id: null, jobs: [{
    id: 'repair-job', status, stage: status === 'succeeded' ? 'done' : 'sync_minute', progress: 100,
    stage_pct: 100, started_at: null, finished_at: null, duration_s: 1,
    result: status === 'succeeded' ? { minute_rows: 480, universe_size: 2 } : null,
    error: status === 'failed' ? '部分补拉失败' : null,
  }] })
  const keys = [QK.minuteGaps, QK.minuteBatch(), QK.klineMinute('600000.SH', '2026-10-20'), QK.klineMinuteRange('600000.SH', 10)]
  keys.forEach(key => client.setQueryData(key, {}))
  const unaffected = QK.indexMinute('000001.SH', '2026-10-20')
  client.setQueryData(unaffected, {})
  await act(async () => root.render(
    <MemoryRouter><QueryClientProvider client={client}><Layout /></QueryClientProvider></MemoryRouter>,
  ))
  await act(async () => { await new Promise(r => setTimeout(r, 20)) })
  expect(client.getQueryData(QK.minuteBatch())).toBeUndefined()
  keys.filter(key => key[0] !== 'minute-batch').forEach(key => expect(client.getQueryState(key)?.isInvalidated).toBe(true))
  expect(client.getQueryState(unaffected)?.isInvalidated).toBe(false)
})
