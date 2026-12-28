import { useEffect, useLayoutEffect, useMemo, useRef, useState, Suspense, type ReactNode } from 'react'
import { NavLink, Outlet, useNavigate, useLocation } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { motion } from 'framer-motion'
import { useQuoteStream, useQuoteStreamStatus } from '@/lib/useQuoteStream'
import { ToastContainer, toast } from '@/components/Toast'
import { AlertToastContainer } from '@/components/AlertToast'
import { AiAnalysisHost } from '@/components/financials/AiAnalysisHost'
import { AiReportBubble } from '@/components/financials/AiReportBubble'
import { DailyDataHealthNotice } from '@/components/data/DailyDataHealthNotice'
import { StockAnalysisHost } from '@/components/stock-analysis/StockAnalysisHost'
import { StockAnalysisBubble } from '@/components/stock-analysis/StockAnalysisBubble'
import {
  useCapabilityMatrix,
  useSettings,
  usePreferences,
  useQuoteStatus,
  useVersion,
} from '@/lib/useSharedQueries'
import { useUpdateCheck } from '@/lib/updateCheck'
import {
  useToggleRealtimeQuotes,
} from '@/lib/useSharedMutations'
import { QK, MINUTE_DATA_QUERY_PREFIXES } from '@/lib/queryKeys'
import { setUiPref } from '@/lib/uiPrefs'
import { getPageScale } from '@/lib/pageZoom'
import { setKlineBatchLimits } from '@/lib/klineBatchLimits'
import { compareByDefaultNav, defaultNavIndex, seedHiddenForNewUser } from '@/lib/navOrder'
import {
  Settings,
  DatabaseZap,
  Loader2,
  Tags,
  BarChart3,
  Sparkles,
  CheckCircle2,
  ChevronRight,
  ChevronDown,
  Sun,
  Moon,
  X,
  WifiOff,
  Menu,
  PanelLeft,
  PanelLeftClose,
  PanelLeftOpen,
LogOut,
  User,
} from 'lucide-react'
import {
  type BrandIconProps,
} from './BrandIcons'
import { NAV_GROUPS, NAV_ITEMS, ASSISTANT_OPEN_EVENT, type NavConfigItem, type NavGroupKey } from '@/lib/navConfig'
import logoUrl from '@/assets/logo.png'
import { api, type CapabilityMatrix, type IndexQuote } from '@/lib/api'
import { cn } from '@/lib/cn'
import { useIsDesktop } from '@/lib/useMediaQuery'
import { useDialogBackdrop } from '@/lib/useDialogBackdrop'
import { resolveWatchlistGroupColor } from '@/lib/watchlist-group-colors'
import { computeGroupPcts, groupPctColor, groupPctTitle } from '@/lib/watchlistGroupStats'
import { fmtPct } from '@/lib/format'
import { findDataSource } from '@/lib/dataSources'
import { toggleTheme, useTheme } from '@/lib/theme'
import { setCurrentTotal as setAlertTotal, useUnreadAlerts } from '@/lib/monitorBadge'
import { usePerm, useAuth, clearAuthMeSnapshot } from '@/lib/useAuth'
import type { AuthIdentity } from '@/lib/api'
import { ExtensionSlot } from '@/extensions/ExtensionSlot'
import { getFrontendExtensionNavigation } from '@/extensions/registry'

// 核心四只指数 — 与后端 index_const.py 单一权威对齐 (前端展示层固定清单;
// SectorRotationCard 等组件引用 + 侧栏底部指数条)。
export const CORE_INDEXES = [
  { symbol: '000001.SH', name: '上证指数' },
  { symbol: '399001.SZ', name: '深证成指' },
  { symbol: '399006.SZ', name: '创业板指' },
  { symbol: '000680.SH', name: '科创综指' },
] as const

type CoreIndex = (typeof CORE_INDEXES)[number]

// v4 IA 重构 (第 46 轮): 导航分组与条目配置外置 lib/navConfig (单一事实来源,
// 结构由 navConfig.test 锁定); 本文件只负责渲染与合并 (分析菜单/扩展导航)。
// pinned 项 (当前仅 AI 投研助手动作型入口) 不参与用户自定义排序/隐藏。
/** 亮/暗主题切换 — 状态存 localStorage, 生效见 lib/theme.ts */
function ThemeToggle() {
  const theme = useTheme()
  const dark = theme === 'dark'
  return (
    <button
      onClick={() => toggleTheme()}
      className="flex items-center justify-center rounded-btn p-2 text-foreground/80 transition-colors duration-150 ease-smooth hover:bg-elevated hover:text-foreground cursor-pointer"
      title={dark ? '切换到亮色模式' : '切换到暗色模式'}
    >
      {dark ? <Sun className="h-4 w-4 shrink-0" /> : <Moon className="h-4 w-4 shrink-0" />}
    </button>
  )
}

/**
 * 用户菜单内的「数据源能力」行 — hover 向左侧弹悬浮卡 (逐能力: 名称+供数源+可用状态)。
 * 菜单位于屏幕右上角, 弹窗向左弹出; X/Y 双向钳制进视口 (窄屏不溢出)。
 */
function DataSourceCapabilityRow({ matrix, onNavigate }: { matrix: CapabilityMatrix | undefined; onNavigate: () => void }) {
  const caps = matrix?.capabilities ?? []
  const loading = caps.length === 0
  const usableCount = caps.filter(c => c.usable).length
  const down = caps.filter(c => !c.usable)
  const level = loading
    ? 'loading'
    : down.length === 0 ? 'ok' : down.some(c => c.id === 'daily') ? 'danger' : 'warn'
  const countCls = level === 'ok' ? 'text-accent/80'
    : level === 'danger' ? 'text-danger'
    : level === 'warn' ? 'text-warning'
    : 'text-muted'

  const rowRef = useRef<HTMLButtonElement>(null)
  const popRef = useRef<HTMLDivElement>(null)
  const closeTimer = useRef<number | undefined>(undefined)
  const [popPos, setPopPos] = useState<{ right: number; top: number } | null>(null)
  const openPop = () => {
    window.clearTimeout(closeTimer.current)
    const rect = rowRef.current?.getBoundingClientRect()
    // rect 是视觉坐标, fixed 定位值是布局坐标 — 页面缩放层 (main 修复) 下需 /scale 换算
    if (rect) {
      const z = getPageScale()
      setPopPos({ right: (window.innerWidth - rect.left) / z + 8, top: (rect.top + rect.height / 2) / z })
    }
  }
  const closePop = () => {
    closeTimer.current = window.setTimeout(() => setPopPos(null), 80)
  }
  useEffect(() => () => window.clearTimeout(closeTimer.current), [])
  useLayoutEffect(() => {
    if (!popPos || !popRef.current) return
    const h = popRef.current.offsetHeight
    const margin = 8
    const minCenter = margin + h / 2
    const maxCenter = window.innerHeight / getPageScale() - margin - h / 2
    const clampedTop = Math.min(maxCenter, Math.max(minCenter, popPos.top))
    const maxRight = window.innerWidth / getPageScale() - margin
    const clampedRight = Math.min(maxRight, popPos.right)
    if (clampedTop !== popPos.top || clampedRight !== popPos.right) {
      setPopPos({ ...popPos, top: clampedTop, right: clampedRight })
    }
  }, [popPos])

  return (
    <>
      <button
        ref={rowRef}
        onClick={onNavigate}
        onMouseEnter={openPop}
        onMouseLeave={closePop}
        onFocus={openPop}
        onBlur={closePop}
        onKeyDown={e => { if (e.key === 'Escape') setPopPos(null) }}
        className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-foreground/85 transition-colors hover:bg-elevated hover:text-foreground"
        aria-label={`数据源能力 ${usableCount}/${caps.length || 5} 可用, 点击前往数据源配置`}
      >
        <DatabaseZap className="h-3.5 w-3.5 shrink-0 text-muted" />
        <span className="shrink-0 font-medium">数据源能力</span>
        {/* 能力方格 (按注册顺序), 与悬浮卡逐格同色对应 */}
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {loading
            ? Array.from({ length: 5 }, (_, i) => (
                <span key={i} className="h-1.5 w-1.5 rounded-[2px] bg-muted animate-pulse" />
              ))
            : caps.map(c => (
                <span key={c.id} className={`h-1.5 w-1.5 rounded-[2px] ${capSquareCls(c)}`} />
              ))}
        </span>
        <span className={`shrink-0 font-mono text-[10px] font-bold leading-none ${countCls}`}>
          {loading ? '--' : `${usableCount}/${caps.length}`}
        </span>
      </button>
      {popPos && (
        <div
          ref={popRef}
          className="fixed z-50 -translate-y-1/2 pr-3"
          style={{ right: popPos.right, top: popPos.top }}
          onMouseEnter={() => window.clearTimeout(closeTimer.current)}
          onMouseLeave={closePop}
        >
          <motion.div
            initial={{ opacity: 0, x: 6 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.15, ease: [0.16, 1, 0.3, 1] }}
            className="w-64 rounded-md border border-border bg-surface py-2.5 pl-3 pr-3.5 shadow-2xl shadow-black/40"
          >
            <div className="mb-2 flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <DatabaseZap className="h-3.5 w-3.5 text-accent" />
                数据源能力
              </span>
              <span className={`text-[10px] font-mono font-bold ${countCls}`}>
                {loading ? '获取中…' : `${usableCount}/${caps.length} 可用`}
              </span>
            </div>
            <div className="space-y-1.5 border-t border-border/60 pt-2">
              {loading ? (
                <div className="py-0.5 text-[11px] text-muted">正在获取能力路由状态…</div>
              ) : caps.map(c => (
                <div key={c.id} className="flex min-w-0 items-center gap-2">
                  <span className={`h-2 w-2 shrink-0 rounded-[2px] ${capSquareCls(c)}`} />
                  <span className="shrink-0 text-xs font-medium text-secondary">{c.label}</span>
                  <span className="ml-auto flex min-w-0 shrink items-center gap-1.5">
                    {c.usable ? (
                      <>
                        <span className="truncate text-[11px] text-muted">{c.effective_display}</span>
                        <CheckCircle2 className="h-3 w-3 shrink-0 text-accent" />
                      </>
                    ) : (
                      <span className="text-[11px] text-muted/70">未接入</span>
                    )}
                  </span>
                </div>
              ))}
            </div>
            {/* 分时有分钟K功能替身 (intraday_monitor_support 三路可达), 不单独占能力格, 在此备注 */}
            <div className="mt-1.5 text-[10px] leading-relaxed text-muted/70">
              分时信号监控可由分钟 K 数据驱动，不单独设能力格
            </div>
            <div className="mt-2 flex items-center gap-1 border-t border-border/60 pt-1.5 text-[10px] text-muted">
              点击前往数据源配置
              <ChevronRight className="h-3 w-3" />
            </div>
          </motion.div>
        </div>
      )}
    </>
  )
}

/**
 * 右上角用户菜单 — 点击头像/用户名弹出下拉。
 * 互通形态显示身份; 单密码形态 (identity=null) 只显示登录按钮占位。
 * 顶栏内联展示角色徽标(多角色取最高等级)。
 * 下拉融合: 账号 / 配置入口组(数据源能力·AI 模型·设置, 需 settings:read 权限) / 退出登录。
 */
function UserMenu({
  identity,
  onLogout,
  matrix,
  aiState,
  version,
  canViewSettings,
  navigate,
  hasUpdate,
  updateInfo,
}: {
  identity: AuthIdentity | null
  onLogout: () => void
  matrix: CapabilityMatrix | undefined
  aiState: { configured: boolean; model?: string } | undefined
  version?: string
  canViewSettings: boolean
  navigate: (to: string) => void
  hasUpdate?: boolean
  updateInfo?: { latest: string; url: string } | null
}) {
  const [open, setOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  // 点击外部关闭
  useEffect(() => {
    if (!open) return
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [open])

  const displayName = identity?.nick_name || identity?.user_name || ''
  const roleLabel = identity?.effective_role?.label || ''
  const aiConfigured = !!(aiState?.configured)
  const aiLabel = aiState?.model || (aiConfigured ? '已接入模型' : 'AI 未配置')

  return (
    <div className="relative shrink-0" ref={menuRef}>
      <button
        onClick={() => setOpen(o => !o)}
        className="flex items-center gap-1.5 rounded-btn px-1.5 py-1 text-foreground/80 transition-colors duration-150 hover:bg-elevated hover:text-foreground cursor-pointer"
        title={identity ? (displayName || '用户') : '未登录'}
        aria-expanded={open}
      >
        <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-accent/15 text-accent">
          <User className="h-3.5 w-3.5" />
        </span>
        {identity && (
          <>
            <span className="hidden max-w-[120px] truncate text-xs font-medium md:inline">
              {displayName}
            </span>
            {roleLabel && (
              <span className="hidden shrink-0 rounded-sm bg-accent/10 px-1.5 py-px text-[10px] font-medium leading-[16px] text-accent md:inline">
                {roleLabel}
              </span>
            )}
          </>
        )}
        <ChevronDown className={`h-3 w-3 shrink-0 text-muted transition-transform duration-150 ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} aria-hidden="true" />
          <div className="absolute right-0 top-full z-50 mt-1.5 w-56 overflow-hidden rounded-xl border border-border bg-surface shadow-2xl shadow-black/30">
            {identity ? (
              <>
                {/* 身份信息头: 头像 + 账号标签 + 账号 */}
                <div className="flex items-center gap-2.5 px-3 py-2.5">
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent/15 text-accent">
                    <User className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1 leading-tight">
                    <div className="text-[10px] uppercase tracking-wide text-muted">账号</div>
                    <div
                      className="truncate text-sm font-semibold text-foreground"
                      title={identity.user_name}
                    >
                      {identity.user_name}
                    </div>
                  </div>
                </div>
                {canViewSettings && (
                  <div className="border-t border-border/60 p-1.5">
                    {/* 配置入口组: 数据源能力 (hover 弹悬浮卡) / AI 模型 / 设置 */}
                    <DataSourceCapabilityRow
                      matrix={matrix}
                      onNavigate={() => { setOpen(false); navigate('/settings?tab=data-sources') }}
                    />
                    <button
                      onClick={() => { setOpen(false); navigate('/settings?tab=ai') }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-foreground/85 transition-colors hover:bg-elevated hover:text-foreground"
                      title={aiConfigured ? '已接入 AI 模型，点击前往配置' : '尚未接入 AI 模型，点击前往配置'}
                    >
                      <Sparkles className="h-3.5 w-3.5 shrink-0 text-muted" />
                      <span className="truncate font-medium">{aiLabel}</span>
                      <span className={`ml-auto h-1.5 w-1.5 shrink-0 rounded-full ${aiConfigured ? 'bg-bear' : 'bg-warning'}`} />
                    </button>
                    <button
                      onClick={() => { setOpen(false); navigate('/settings') }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-foreground/85 transition-colors hover:bg-elevated hover:text-foreground"
                    >
                      <Settings className="h-3.5 w-3.5 shrink-0 text-muted" />
                      <span className="font-medium">设置</span>
                      {version && (
                        <span className="ml-auto flex items-center gap-1 font-mono text-[10px] text-muted/70 select-none">
                          {version}
                          {hasUpdate && updateInfo && (
                            <span
                              role="button"
                              tabIndex={0}
                              title={`发现新版本 ${updateInfo.latest}，点击前往检查更新`}
                              onClick={(e) => {
                                e.preventDefault()
                                e.stopPropagation()
                                navigate('/settings?tab=system')
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault()
                                  e.stopPropagation()
navigate('/settings?tab=system&autoupdate=1')
                                }
                              }}
                              className="inline-flex items-center rounded bg-accent/15 px-1 py-0.5 text-[9px] font-semibold text-accent cursor-pointer hover:bg-accent/25"
                            >
                              NEW
                            </span>
                          )}
                        </span>
                      )}
                    </button>
                  </div>
                )}
                <div className="border-t border-border/60 p-1.5">
                  <button
                    onClick={() => { setOpen(false); onLogout() }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-danger transition-colors hover:bg-danger/10"
                  >
                    <LogOut className="h-3.5 w-3.5 shrink-0" />
                    退出登录
                  </button>
                </div>
              </>
            ) : (
              <div className="px-3.5 py-3 text-xs text-muted">当前为本地单密码模式</div>
            )}
          </div>
        </>
      )}
    </div>
  )
}

function fmtIndexValue(v: number | null | undefined) {
  if (v == null || Number.isNaN(Number(v))) return '--'
  return Number(v).toFixed(2)
}

function fmtIndexPct(v: number | null | undefined) {
  if (v == null || Number.isNaN(Number(v))) return '--'
  return `${Number(v) >= 0 ? '+' : ''}${Number(v).toFixed(2)}%`
}

function indexPctClass(v: number | null | undefined) {
  if (v == null || Number.isNaN(Number(v))) return 'text-muted'
  const n = Number(v)
  if (n === 0) return 'text-foreground'
  return n > 0 ? 'text-bull' : 'text-bear'
}

/** 监控中心未读徽标 — 仅在非监控页且有未读时显示。 */
function MonitorBadge({ active }: { active: boolean }) {
  const unread = useUnreadAlerts()
  // 尊重用户设置: 可在菜单设置里关闭数字提示
  const badgeEnabled = (() => {
    try { return localStorage.getItem('monitor_badge_enabled') !== '0' } catch { return true }
  })()
  if (active || unread <= 0 || !badgeEnabled) return null
  return (
    <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[9px] font-bold text-white animate-pulse">
      {unread > 99 ? '99+' : unread}
    </span>
  )
}

function SidebarIndexQuotes({ rows, items }: { rows: IndexQuote[] | undefined; items: readonly CoreIndex[] }) {
  if (items.length === 0) return null
  const quoteBySymbol = new Map((rows ?? []).map(q => [q.symbol, q]))
  return (
    <div className="mt-2 grid grid-cols-2 gap-1.5 border-t border-border/60 pt-2">
      {items.map(item => {
        const q = quoteBySymbol.get(item.symbol)
        const value = q?.last_price ?? q?.close
        const pct = q?.change_pct
        return (
          <NavLink
            key={item.symbol}
            to={`/indices?symbol=${encodeURIComponent(item.symbol)}`}
            className="block rounded bg-elevated/60 px-1.5 py-1.5 transition-colors hover:bg-elevated"
            title={`${item.name} ${item.symbol}`}
          >
            {/* 名称不换行 + 涨跌幅不压缩: 两列布局下单卡内容区仅 85px,
                「上证指数」41px + 涨跌幅 36px 已接近占满, 任其收缩或换行会把
                指数名折成两行 (曾出现「上证指/数」)。px-1.5 是为此留出的余量。 */}
            <div className="flex items-center justify-between gap-1">
              <span className="min-w-0 truncate text-[10px] text-secondary">{item.name}</span>
              <span className={`shrink-0 text-[10px] font-mono ${indexPctClass(pct)}`}>{fmtIndexPct(pct)}</span>
            </div>
            <div className={`mt-0.5 truncate font-mono text-[10px] text-muted`}>
              {fmtIndexValue(value)}
            </div>
          </NavLink>
        )
      })}
    </div>
  )
}

// ===== 数据源能力 =====
// 能力路由架构: 回答「各能力当前是否都有源在供」(五个能力各自路由, 拿日K的源
// 代表全局是随意的)。档位/订阅信息归设置页 TickFlow 介绍卡。
// 单能力方格: 可用=绿 / 日K缺失=红 / 其他缺失=琥珀 (与用户菜单悬浮卡同色, 一眼对应)
function capSquareCls(c: { id: string; usable: boolean }) {
  return c.usable ? 'bg-accent' : c.id === 'daily' ? 'bg-danger' : 'bg-warning/80'
}


// 侧边栏桌面三态: expanded(14rem) / rail(3.5rem 图标条) / hidden(0 + 左缘悬浮按钮)。
// 移动端 (<768px) 不参与三态 — aside 以抽屉呈现 (见 Layout 内 drawerOpen)。
type NavState = 'expanded' | 'rail' | 'hidden'

export function Layout() {
  // ===== 共享 hooks (替代内联 useQuery) =====
  const { data: settingsState } = useSettings()
  const { data: matrix } = useCapabilityMatrix()
  const { data: versionData } = useVersion()
  // 更新检查 (单例 store): 启动静默查一次 GitHub Releases, 供左下角版本号徽标
  const update = useUpdateCheck()
  const hasUpdate = update.status === 'found'
  const { data: prefs } = usePreferences()
  // 批量端点单请求上限 = 前端分块大小 (与后端校验同源, 见 lib/klineBatchLimits)。
  // 在渲染期写入而非 effect: 分块助手在子组件 queryFn 内调用, 而 queryFn 早于
  // 父组件 effect 触发 —— 用 effect 会让首轮请求仍按默认值分块。幂等, 无状态更新。
  setKlineBatchLimits({
    daily: prefs?.daily_batch_symbols,
    minute: prefs?.minute_batch_symbols,
  })
  // 数据源列表 (用于实时行情状态显示当前数据源名称)
  const { data: dataSources } = useQuery({
    queryKey: QK.dataSources,
    queryFn: api.dataSources,
    staleTime: 60_000,
  })
  // poll=true: 全局唯一开启条件轮询 (非交易时段 60s 兜底, 交易时段靠 SSE)
  const { data: quoteStatus } = useQuoteStatus({ poll: true })
  const { data: analysisMenus } = useQuery({
    queryKey: QK.analysisMenus,
    queryFn: api.analysisMenus,
  })

  // 自选分组 — 仅当用户开启「显示在侧边栏」时拉取
  const groupsInNav = prefs?.watchlist_groups_in_nav ?? false
  const location = useLocation()
  const { data: watchlistGroupsData } = useQuery({
    queryKey: QK.watchlistGroups,
    queryFn: api.watchlistGroups,
    enabled: groupsInNav,
    staleTime: 60_000,
  })
  const watchlistGroups = watchlistGroupsData?.groups ?? []
  // 自选二级菜单展开状态 — 默认当前在自选页时展开
  const [watchlistNavExpanded, setWatchlistNavExpanded] = useState(location.pathname === '/watchlist')

  // 侧边栏三态 — expanded(14rem) / rail(3.5rem 图标条) / hidden(0, 左缘悬浮按钮唤出)。
  // 仅桌面 (≥768px) 参与三态; 移动端 aside 以抽屉呈现, 由 drawerOpen 控制, 恒渲染完整形态。
  // 持久化到 localStorage; 迁移旧两态键 tf-nav-collapsed (收起 → 图标条)。
  const [navState, setNavState] = useState<NavState>(() => {
    try {
      // 两态导航: expanded(14rem) / rail(3.5rem 图标条)。历史三态版本的 'hidden' 归一为展开
      const v = localStorage.getItem('tf-nav-state')
      if (v === 'expanded' || v === 'rail') return v
      return localStorage.getItem('tf-nav-collapsed') === '1' ? 'rail' : 'expanded'
    } catch { return 'expanded' }
  })
  const [drawerOpen, setDrawerOpen] = useState(false)
  const isDesktop = useIsDesktop()
  // 桌面 hidden 态的左缘悬浮按钮: hover 1s 以 overlay 预览 (不挤压主区), 点击固定展开 (push)
  const [overlayPreview, setOverlayPreview] = useState(false)
  const overlayTimer = useRef<number | undefined>(undefined)
  const setNavStatePersist = (s: NavState) => {
    setNavState(s)
    try { setUiPref('tf-nav-state', s) } catch {}
  }
  // 图标条形态仅桌面 rail 态成立 (移动端抽屉与 overlay 预览恒为完整形态)
  const railMode = isDesktop && navState === 'rail'
  // 路由跳转/切回桌面时关抽屉; ESC 同样关闭
  useEffect(() => { setDrawerOpen(false) }, [location.pathname, isDesktop])
  useEffect(() => {
    if (!drawerOpen) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setDrawerOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [drawerOpen])

  // 分组等权平均涨跌幅 — 复用 watchlist/enriched 查询缓存(与自选页同 key,
  // 盘中随 SSE 刷新)。可见性门控: 子菜单实际可见(桌面展开 + 二级菜单展开, 或
  // 移动端抽屉打开) 时才拉取, 收起/隐藏/抽屉关闭下不为隐藏 UI 发请求。
  const sidebarFullyVisible = navState === 'expanded' && (isDesktop || drawerOpen)
  const navGroupPctVisible = groupsInNav && sidebarFullyVisible && watchlistNavExpanded
  const { data: navWatchlist } = useQuery({
    queryKey: QK.watchlist,
    queryFn: api.watchlistList,
    enabled: navGroupPctVisible,
    staleTime: 60_000,
  })
  const { data: navEnriched } = useQuery({
    // 无参 → key 归一为 ['watchlist-enriched', ''], 与自选页 (无 ext 列时) 共享缓存,
    // 消除侧栏与自选页各拉一份整表的双份内存
    queryKey: QK.watchlistEnriched(),
    queryFn: () => api.watchlistEnriched(),
    enabled: navGroupPctVisible,
    staleTime: 60_000,
  })
  const navGroupPcts = useMemo(
    () => computeGroupPcts(
      navWatchlist?.symbols ?? [],
      new Map((navEnriched?.rows ?? []).map((r: any) => [r.symbol as string, r])),
    ),
    [navWatchlist, navEnriched],
  )

  // 数据同步状态轮询: 有活跃 job 时「数据」菜单项显示转圈。
  // 标签页隐藏时 TanStack 默认暂停轮询 — 转圈提示只在页面可见时有意义, 不再强制后台轮询
  const { data: pipelineJobs } = useQuery({
    queryKey: QK.pipelineJobsList(1),
    queryFn: () => api.pipelineJobs(1),
    refetchInterval: (query) => (query.state.data?.active_id ? 2000 : 15000),
  })
  const isDataSyncing = !!pipelineJobs?.active_id
  const hasJobList = !!pipelineJobs
  const latestDataJob = pipelineJobs?.jobs?.[0]

  // 初次加载不重放历史提示。名单失败可能在两次轮询之间发生，按任务 ID 去重。
  const [dataSyncJustDone, setDataSyncJustDone] = useState(false)
  const previousSync = useRef<{ active: boolean; id?: string } | null>(null)
  useEffect(() => {
    if (!hasJobList) return
    const previous = previousSync.current
    previousSync.current = { active: isDataSyncing, id: latestDataJob?.id }
    if (isDataSyncing || !previous || !latestDataJob) {
      setDataSyncJustDone(false)
      return
    }
    if (previous.active && latestDataJob.status === 'succeeded') {
      setDataSyncJustDone(true)
      const t = setTimeout(() => setDataSyncJustDone(false), 3000)
      return () => clearTimeout(t)
    }
    setDataSyncJustDone(false)
    if ((previous.active || previous.id !== latestDataJob.id) && latestDataJob.status === 'failed'
      && latestDataJob.stage === 'sync_instruments' && latestDataJob.error) {
      toast(latestDataJob.error, 'error')
    }
  }, [hasJobList, isDataSyncing, latestDataJob])

  const qc = useQueryClient()
  const refreshedMinuteJob = useRef<string | null>(null)
  useEffect(() => {
    if (!latestDataJob || !['succeeded', 'failed'].includes(latestDataJob.status)) return
    if (latestDataJob.result?.minute_rows == null && !['sync_minute', 'extend_minute'].includes(latestDataJob.stage)) return
    if (refreshedMinuteJob.current === latestDataJob.id) return
    refreshedMinuteJob.current = latestDataJob.id
    // 复用常驻的任务轮询, 离开数据页后补拉结束也会刷新; 取消/失败可能已写入部分数据。
    // 清掉列表增量游标，让下一次查询也能读回上次末根之前补入的早盘。
    qc.resetQueries({ queryKey: QK.minuteBatch() })
    qc.invalidateQueries({ predicate: q => q.queryKey[0] !== QK.minuteBatch()[0] && MINUTE_DATA_QUERY_PREFIXES.has(String(q.queryKey[0])) })
    qc.invalidateQueries({ queryKey: QK.dataStatus })
  }, [latestDataJob?.id, latestDataJob?.status, qc])
  const navigate = useNavigate()
  const version = versionData?.version
  const realtimeEnabled = prefs?.realtime_quotes_enabled ?? false
  const handleLogout = async () => {
    // 未互通(单密码)形态也需可登出: /api/auth/logout 撤销会话 token + 删 cookie
    // 互通形态走 /identity/logout; 两者后端均幂等, 未互通时 identity 接口返回 404 也不影响
    try {
      if (identity) {
        await api.identityLogout()
      } else {
        await api.authLogout()
      }
    } catch { /* 后端不可达也继续本地退出 */ }
    // 清身份快照: qc.clear 只清 query 缓存, localStorage 快照不清理的话
    // 登出后刷新会闪一个「假登录态」(initialData) 再被 401 重定向
    clearAuthMeSnapshot()
    qc.clear()
    window.location.href = '/login'
  }
  // 自选实时模式限制提示: 可手动关闭, 不持久化 (刷新后恢复显示)
  const [dismissFreeHint, setDismissFreeHint] = useState(false)
  // 开启实时行情时若存在排队中的挖掘任务 → 确认弹窗 (实时落盘会让排队任务开跑即失败)
  const [miningQueuedWarning, setMiningQueuedWarning] = useState<number | null>(null)
  const miningWarnBackdrop = useDialogBackdrop(() => setMiningQueuedWarning(null))
  // 两态切换 (仅桌面): 展开 <-> 图标条
  const toggleNavCollapsed = () => {
    setNavStatePersist(navState === 'expanded' ? 'rail' : 'expanded')
  }

  // 指数条: 固定核心四只 (产品契约, 不再可配置), 常驻显示
  const sidebarIndexes = CORE_INDEXES
  const { data: sidebarIndexQuotes } = useQuery({
    queryKey: [...QK.indexQuotes, 'sidebar', 'core'] as const,
    queryFn: () => api.indexQuotes(sidebarIndexes.map(p => p.symbol)),
    enabled: sidebarIndexes.length > 0,
    placeholderData: (prev) => prev,
  })
  const hasMinuteCap = Boolean(matrix?.capabilities?.find(c => c.id === 'minute')?.usable)
  const sidebarIndexItems = useMemo(() => {
    const bySymbol = new Map((sidebarIndexQuotes?.rows ?? []).map(q => [q.symbol, q]))
    return sidebarIndexes.map(item => ({
      symbol: item.symbol,
      name: item.name,
      quote: bySymbol.get(item.symbol) ?? null,
    }))
  }, [sidebarIndexes, sidebarIndexQuotes?.rows])

  // SSE: 行情更新时自动刷新相关 queries + 告警通知
  useQuoteStream(realtimeEnabled, prefs?.sse_refresh_pages)
  // 实时 SSE 连接状态 — 断开时底部显示提示, 提示可能漏策略告警
  const streamStatus = useQuoteStreamStatus()

  const toggleQuote = useToggleRealtimeQuotes()
  const isRunning = quoteStatus?.running ?? false
  const isTrading = quoteStatus?.is_trading_hours ?? false
  // 管道/数据修正运行期间实时行情被临时暂停 — 此时禁止开启
  const isPaused = quoteStatus?.paused ?? false
  // 实时模式以 quote_status 为准 (数据源无关): none=不可用 / watchlist=自选实时 / full_market=全市场
  const quoteMode = quoteStatus?.mode ?? 'none'
  const realtimeUnavailable = quoteMode === 'none'
  const isWatchlistMode = quoteMode === 'watchlist'
  const realtimeModeLabel = isWatchlistMode ? '自选' : '全市场'
  // 当前实时行情数据源名称 (插件/自定义源显示源名, tickflow 不显示)
  const realtimeProvider = prefs?.realtime_data_provider
  const realtimeProviderName = realtimeProvider && realtimeProvider !== 'tickflow'
    ? (findDataSource(dataSources, realtimeProvider)?.display_name || realtimeProvider)
    : null
  const realtimeToggleDisabled = toggleQuote.isPending || isPaused
  const realtimeActive = realtimeEnabled && isRunning && isTrading
  const realtimeStatusLabel = toggleQuote.isPending
    ? '正在更新'
    : isPaused
      ? '同步期间暂停'
      : realtimeActive
        ? '运行中'
        : realtimeEnabled
          ? (isTrading ? '正在连接' : '等待交易时段')
          : '已关闭'
  // v3.2.2 状态语义四态: 运行=品牌蓝脉冲 / 待机(已启用未交易)=半亮蓝 / 同步暂停=琥珀(真异常) / 已关闭=灰
  // (修正: 旧版把「等待交易时段」常态误用警示琥珀, 违反警示色语义)
  const realtimeStatusClass = realtimeActive
    ? 'text-accent'
    : isPaused
      ? 'text-warning/80'
      : realtimeEnabled
        ? 'text-accent/70'
        : 'text-muted'
  const realtimeIndicatorClass = realtimeActive
    ? 'bg-accent animate-pulse'
    : isPaused
      ? 'bg-warning/70'
      : realtimeEnabled
        ? 'bg-accent/40'
        : 'bg-muted'
  const realtimeToggleTitle = isPaused
    ? '数据同步运行中，实时行情已临时暂停'
    : toggleQuote.isPending
      ? '正在更新实时行情设置'
      : realtimeEnabled
        ? '关闭实时行情'
        : '开启实时行情'

  // 轮询触发记录总数 → 更新监控中心徽标 (每 15 秒; 后台标签页由 SSE 事件驱动, 不轮询)。
  // 非交易时段无新告警, 降为 2 分钟兜底
  const alertsTotalQuery = useQuery({
    queryKey: ['alerts-total'],
    queryFn: () => api.alertsList({ days: 7, limit: 1 }),
    refetchInterval: () => (isTrading ? 15000 : 120000),
    select: (data) => data.total,
  })
  // 只在拿到真实总数时同步徽标 (避免 data=undefined 时传 0 重置 lastSeen)
  const alertsTotal = alertsTotalQuery.data
  useEffect(() => {
    if (alertsTotal != null) setAlertTotal(alertsTotal)
  }, [alertsTotal])

  // 合并内置页面 + 可见的扩展分析菜单
  type NavIcon = (props: BrandIconProps) => ReactNode
  // v4: 内置条目配置见 lib/navConfig (NavConfigItem: group/perm/action/pinned);
  // 分析菜单归「市场研究」, 二开扩展页面兑底「账户与系统」
  type NavItem = {
    to: string; label: string; icon: NavIcon; badge?: string
    group?: NavGroupKey; perm?: string
    action?: NavConfigItem['action']; pinned?: boolean
  }
  // 权限过滤 (M3-4): 互通形态下无权限的菜单不显示; 单密码形态恒放行
  const { hasPerm, ready } = usePerm()
  const { identity } = useAuth()
  const analysisNav: NavItem[] = (analysisMenus?.items ?? [])
    .filter(m => m.visible)
    .map(m => ({ to: `/analysis/${m.id}`, label: m.label, icon: m.icon === 'tags' ? Tags : BarChart3, group: 'market' as const }))
    .filter(n => !n.to.startsWith('/analysis/') || hasPerm('stick:analysis:read'))
  const extensionNav: NavItem[] = getFrontendExtensionNavigation().map(item => ({
    to: item.route.path,
    label: item.label,
    icon: item.icon,
    badge: item.badge,
    group: 'system' as const,
  }))

  // 权限过滤: 内置 nav 带 perm 的按 hasPerm 过滤; 单密码形态恒放行;
  // 探测中 (ready=false) hasPerm 保守 false → 仅渲染无门槛的「市场看板」+
  // AI 投研助手入口 (无权限点), 防止登录后 auth-me 未返回瞬间闪现全部菜单
  // (产品面泄露)。
  const filteredNav: NavItem[] = NAV_ITEMS.filter(n => !n.perm || hasPerm(n.perm))
  // 右上角用户菜单配置入口: 需 settings 读权限 (兜底在 account 中, 可移除)
  const canViewSettings = ready && hasPerm('stick:settings:read')
  // v4 修复: 内置与扩展导航同路径去重 (paper 扩展注册 /paper, NAV_ITEMS 亦含)。
  // 先出现者胜 (内置优先, 保留 v4 分组归属与 perm); 原实现无保存排序分支
  // [...allNav].sort 会把 /paper 双份渲染给新装用户。
  const mergedByTo = new Map<string, NavItem>()
  for (const item of [...filteredNav, ...analysisNav, ...extensionNav]) {
    if (!mergedByTo.has(item.to)) mergedByTo.set(item.to, item)
  }
  const allNav: NavItem[] = [...mergedByTo.values()]
  // v4: pinned 项 (AI 投研助手动作型入口, r46d 起设置入口已移除) 是导航骨架,
  // 不参与
  // 用户自定义排序/隐藏 — 排序与 hidden 过滤只作用于内容页条目。
  const pinnedNav = allNav.filter(n => n.pinned)
  const sortableNav = allNav.filter(n => !n.pinned)
  const savedOrder = prefs?.nav_order ?? []

  const navItems = savedOrder.length > 0
    ? (() => {
        const byTo = new Map(sortableNav.map(n => [n.to, n]))
        const ordered = (savedOrder
          .map(id => byTo.get(id) ?? byTo.get(`/analysis/${id}`))
          .filter(Boolean)) as typeof sortableNav
        const seen = new Set(ordered.map(n => n.to))
        const merged = [...ordered]
        for (const item of sortableNav) {
          if (seen.has(item.to)) continue
          // 未保存过排序的新条目: 默认基准内的路径插回默认位置(排在已出现的
          // 最近默认前驱之后), 分析菜单/未知扩展追加到末尾。基准含迁移到
          // custom/ 的扩展域页面, 保证老用户升级无感 (lib/navOrder)。
          const di = defaultNavIndex(item.to)
          let anchor = -1
          if (Number.isFinite(di) && di > 0) {
            for (let i = di - 1; i >= 0 && anchor < 0; i -= 1) {
              anchor = merged.findIndex(n => defaultNavIndex(n.to) === i)
            }
          }
          if (anchor >= 0) merged.splice(anchor + 1, 0, item)
          else if (di === 0) merged.unshift(item)
          else merged.push(item)
        }
        return merged
      })()
    // 无保存排序 (新装/从未调整过菜单): 按默认基准排序, 扩展域页面
    // 不沉底; 未知路径稳定追加在后。
    : [...sortableNav].sort((a, b) => compareByDefaultNav(a.to, b.to))

  const hiddenIds = new Set(prefs?.nav_hidden ?? [])
  // v4: pinned 项豁免隐藏过滤 (导航骨架不可隐藏); 内容页条目按 nav_hidden 过滤
  const visibleNavItems = [
    ...navItems.filter(n => !hiddenIds.has(n.to) && !hiddenIds.has(n.to.replace(/^\/analysis\//, ''))),
    ...pinnedNav,
  ]

  // 新装用户一次性种子: 扩展域页面默认隐藏, 菜单设置里可逐个开启。
  // 老用户 (升级前已完成 onboarding) 只写标记不动偏好, 升级前后侧栏一致。
  // 种子标记存 localStorage (每设备一次, 保存成功后才写); 隐藏偏好本体持久化在后端 nav_hidden。
  const extSeedRef = useRef(false)
  useEffect(() => {
    if (!prefs || !settingsState || extSeedRef.current) return
    let seeded = false
    try { seeded = localStorage.getItem('tf-ext-pages-seed') === '1' } catch { return }
    if (seeded) { extSeedRef.current = true; return }
    const next = seedHiddenForNewUser(settingsState.onboarding_completed, prefs.nav_hidden)
    if (!next) {
      extSeedRef.current = true
      try { localStorage.setItem('tf-ext-pages-seed', '1') } catch {}
      return
    }
    extSeedRef.current = true
    api.saveNavHidden(next)
      .then(() => { try { localStorage.setItem('tf-ext-pages-seed', '1') } catch {} })
      .then(() => qc.invalidateQueries({ queryKey: QK.preferences }))
      .catch(() => { /* 保存失败不写标记, 下次启动重试; 结果集幂等, 重复触发无害 */ })
  }, [prefs, settingsState, qc])

  // v4: 按业务域分组渲染; 无 group 的项(异常情况)兑底到「账户与系统」组尾
  const navItemsByGroup = useMemo(() => {
    const map = new Map<NavGroupKey, NavItem[]>(NAV_GROUPS.map(g => [g.key, []]))
    for (const item of visibleNavItems) {
      const key = (item.group ?? 'system') as NavGroupKey
      map.get(key)?.push(item)
    }
    return map
  }, [visibleNavItems])

  // v3.2.2: 自选二级菜单选中态用 URLSearchParams 解析 (中文分组 id 经 URL 编码后字符串比较会失效)
  const watchlistUrlGroup = new URLSearchParams(location.search).get('group')

  const doEnableRealtime = async () => {
    await toggleQuote.mutateAsync(true)
    // 仅在交易时段立即获取一次行情
    if (isTrading) {
      api.intradayRefresh().catch(() => {})
    }
  }

  const handleToggle = async (enabled: boolean) => {
    // 开启时重新校验实时权限 (以 quote_status 的数据源无关判定为准)
    if (!enabled) {
      await toggleQuote.mutateAsync(false)
      return
    }
    const fresh = await qc.fetchQuery({
      queryKey: QK.quoteStatus,
      queryFn: api.quoteStatus,
      // 刚切换到 fuyao 等源时, 全局 staleTime 内仍可能缓存旧源的权限。
      staleTime: 0,
    })
    if (!fresh.realtime_allowed) {
      toast('当前数据源无实时行情能力, 请先配置数据源', 'error')
      return
    }
    // 有排队中的挖掘任务时确认: 实时落盘会让排队任务开跑即失败
    // (data generation changed); 运行中的任务会自动跟随新数据, 不受影响。
    try {
      const runs = await qc.fetchQuery({
        queryKey: QK.miningRuns,
        queryFn: api.miningRuns,
        staleTime: 5_000,
      })
      const queued = (runs?.items ?? []).filter(r => r.status === 'queued').length
      if (queued > 0) {
        setMiningQueuedWarning(queued)
        return
      }
    } catch {
      // 挖掘运行历史查询失败不阻塞开关实时行情
    }
    await doEnableRealtime()
  }

  return (
    <div
      className="sn-workstation h-full grid bg-base text-foreground overflow-hidden transition-[grid-template-columns] duration-200 ease-smooth"
      style={{
        gridTemplateColumns: isDesktop && !overlayPreview ? (navState === 'expanded' ? '14rem 1fr' : navState === 'rail' ? '3.5rem 1fr' : '0 1fr') : '1fr',
        gridTemplateRows: '48px minmax(0, 1fr)',
      }}
    >
      {/* ===== v3.2 顶部品牌栏：Logo + 产品名 + 版本 | 状态徽标 + 主题 + 折叠 ===== */}
      {/* z-50 (r49): header 为 grid item, z-index 非 auto 即自成层叠上下文 — 顶栏内弹出层
          (UserMenu z-50) 的有效层级被钳制在 header 自身层级。原 z-20 低于内容区图表浮层
          (EChartsCandlestick 「A」按钮 z-20, DOM 在后同分胜出), 顶栏弹出层被图表控件穿透。
          升 z-50: 高于内容区常规层 (≤z-30), 低于强交互模态 (z-60~100) 与 Toast (z-9999),
          移动端抽屉 (z-50, DOM 在后) 仍可覆盖顶栏 — 与全站分层纪律一致。 */}
      <header className="sn-topbar col-span-full z-50 flex h-12 shrink-0 items-center gap-3 border-b border-border bg-surface px-4">
        {!isDesktop && (
          <button
            onClick={() => setDrawerOpen(true)}
            className="flex items-center rounded-btn p-1.5 text-muted transition-colors duration-150 hover:bg-elevated hover:text-foreground"
            title="打开菜单"
          >
            <Menu className="h-4 w-4 shrink-0" />
          </button>
        )}
        {/* v3.2.2: 顶栏使用完整官方 logo (assets/logo.png)，130x45 用户指定 */}
        <img src={logoUrl} className="h-[45px] w-[130px] shrink-0 object-contain object-left" alt="天玑实验室" draggable={false} />
        {/* v3.2.3: 版本号移除（侧栏设置项已有，避免重复） */}
        {isDesktop && (
          <button
            onClick={toggleNavCollapsed}
            className="flex items-center rounded-btn p-2 text-foreground/80 transition-colors duration-150 hover:bg-elevated hover:text-foreground"
            title={navState === 'expanded' ? '收起菜单' : navState === 'rail' ? '隐藏菜单' : '展开菜单'}
          >
            {navState === 'expanded'
              ? <PanelLeftClose className="h-4 w-4 shrink-0" />
              : <PanelLeft className="h-4 w-4 shrink-0" />
            }
          </button>
        )}
        <div className="ml-auto flex min-w-0 items-center gap-1.5">
          <ThemeToggle />
          <UserMenu
            identity={identity}
            onLogout={handleLogout}
            matrix={matrix}
            aiState={{
              configured: !!(settingsState?.ai_configured ?? settingsState?.has_ai_key),
              model: settingsState?.ai_model,
            }}
            version={version}
            canViewSettings={canViewSettings}
            navigate={navigate}
            hasUpdate={hasUpdate}
            updateInfo={update.info}
          />
        </div>
      </header>

      {/* 移动端抽屉遮罩 */}
      {!isDesktop && drawerOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50"
          onClick={() => setDrawerOpen(false)}
          aria-hidden="true"
        />
      )}
      {/* v3.2: 桌面 hidden 态左缘悬浮按钮 (hover 1s overlay 预览, 点击固定展开)；移动端入口统一为顶栏菜单按钮 */}
      {isDesktop && navState === 'hidden' && !overlayPreview && (
        <button
          onClick={() => {
            window.clearTimeout(overlayTimer.current)
            setOverlayPreview(false)
            setNavStatePersist('expanded')
          }}
          onMouseEnter={() => {
            window.clearTimeout(overlayTimer.current)
            overlayTimer.current = window.setTimeout(() => setOverlayPreview(true), 1000)
          }}
          onMouseLeave={() => window.clearTimeout(overlayTimer.current)}
          className={cn(
            'fixed z-30 rounded-btn border border-border bg-surface/90 text-muted shadow-lg backdrop-blur-sm',
            'hover:text-foreground hover:bg-elevated transition-colors duration-150 ease-smooth',
            'left-1.5 top-1/2 -translate-y-1/2 p-2',
          )}
          title="展开菜单"
        >
          <PanelLeftOpen className="h-4 w-4 shrink-0" />
        </button>
      )}
      <aside
        onMouseLeave={() => { if (overlayPreview) setOverlayPreview(false) }}
        className={cn(
          'sn-navigation bg-surface flex flex-col min-h-0 overflow-hidden',
          isDesktop
            ? cn('h-full', navState === 'hidden' && !overlayPreview ? 'border-r-0' : 'border-r border-border')
            : cn(
                'fixed inset-y-0 left-0 z-50 w-[80vw] max-w-[320px] border-r border-border shadow-2xl',
                'transition-transform duration-200 ease-smooth',
                drawerOpen ? 'translate-x-0' : '-translate-x-full',
              ),
          overlayPreview && 'fixed inset-y-0 left-0 z-50 w-56 shadow-2xl border-r border-border',
        )}
      >
        {/* v3.2: 品牌块已上移顶栏；aside 顶部仅移动端抽屉需要关闭按钮 */}
        {!isDesktop && (
          <div className="flex shrink-0 items-center justify-end border-b border-border px-3 py-2.5">
            <button
              onClick={() => setDrawerOpen(false)}
              className="flex items-center rounded-btn p-1.5 text-muted hover:text-foreground hover:bg-elevated/60 transition-colors duration-150 ease-smooth"
              title="关闭菜单"
            >
              <X className="h-4 w-4 shrink-0" />
            </button>
          </div>
        )}

        <nav className="flex-1 min-h-0 overflow-y-auto px-2 py-3">
          {NAV_GROUPS.map(({ key, label: groupLabel }, gi) => {
            const items = navItemsByGroup.get(key) ?? []
            if (items.length === 0) return null
            return (
              <div key={key} className={cn('space-y-0.5', gi > 0 && (railMode ? 'mt-2' : 'mt-3'))}>
                {/* v4: 组标题 — rail 态隐藏 (r46d: 总览组恢复标题, 七组全有标题) */}
                {!railMode && (
                  <div className={cn('px-3 pb-1 text-[11px] font-medium uppercase tracking-wider text-muted/70 select-none', gi === 0 ? 'pt-1' : 'pt-4')}>
                    {groupLabel}
                  </div>
                )}
            {items.map(({ to, label, icon: Icon, badge, action }) => {
            // v4: 动作型条目 (AI 投研助手) — 点击派发全局事件由 assistant 扩展
            // 监听开抽屉, 不走路由; 与 NavLink 同款样式保持视觉一致。
            if (action === 'assistant') {
              return (
                <button
                  key={to}
                  onClick={() => window.dispatchEvent(new CustomEvent(ASSISTANT_OPEN_EVENT))}
                  title={railMode ? label : 'AI 投研助手 (Ctrl+K)'}
                  className={cn(
                    'group relative flex w-full items-center rounded-btn text-sm transition-all duration-150 ease-smooth',
                    railMode ? 'justify-center px-0 py-2' : 'gap-3 px-3 py-2',
                    'text-foreground/75 hover:bg-elevated/70 hover:text-foreground cursor-pointer',
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0 text-foreground/60 group-hover:text-foreground/85" />
                  {!railMode && (
                    <span className="flex min-w-0 flex-1 items-center gap-1.5">
                      <span className="truncate">{label}</span>
                    </span>
                  )}
                </button>
              )
            }
            // 「自选」项 — 开启分组侧栏且未整体收起时, 渲染为可展开父项 + 二级分组
            const isWatchlistExpandable = to === '/watchlist' && groupsInNav && !railMode && watchlistGroups.length > 0
            // v3.2.2: 父项在自选页时常亮高亮（二级子项已无背景，仅文字色区分，不会与父项混淆）
            const watchlistParentActive = location.pathname === '/watchlist'
            return (
              <div key={to}>
                {isWatchlistExpandable ? (
                  /* 可展开的自选父项 — 点击切换展开, 不直接跳页 */
                  <button
                    onClick={() => setWatchlistNavExpanded(v => !v)}
                    className={cn(
                      'group relative flex w-full items-center gap-3 rounded-btn px-3 py-2 text-sm transition-all duration-150 ease-smooth',
                      watchlistParentActive
                        ? 'bg-elevated text-foreground font-medium'
                        : 'text-foreground/75 hover:bg-elevated/70 hover:text-foreground',
                    )}
                  >
                    <span
                      className={cn(
                        'pointer-events-none absolute left-0 top-1/2 h-4 -translate-y-1/2 w-[2.5px] rounded-full bg-accent transition-opacity duration-150',
                        watchlistParentActive ? 'opacity-100' : 'opacity-0',
                      )}
                    />
                    <Icon className={cn('h-4 w-4 shrink-0 transition-colors', watchlistParentActive ? 'text-accent' : 'text-foreground/60 group-hover:text-foreground/85')} />
                    <span className="flex-1 text-left">{label}</span>
                    {watchlistNavExpanded
                      ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted" />
                      : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted" />
                    }
                  </button>
                ) : (
                  /* 普通菜单项 */
                  <NavLink
                    to={to}
                    title={railMode ? label : undefined}
                    className={({ isActive }) =>
                      cn(
                        'group relative flex items-center rounded-btn text-sm transition-all duration-150 ease-smooth',
                        railMode ? 'justify-center px-0 py-2' : 'gap-3 px-3 py-2',
                        isActive
                          ? 'bg-elevated text-foreground font-medium'
                          : 'text-foreground/75 hover:bg-elevated/70 hover:text-foreground',
                      )
                    }
                  >
                    {({ isActive }) => (
                      <>
                        {/* active 左侧 accent 竖条指示 */}
                        <span
                          className={cn(
                            'pointer-events-none absolute left-0 top-1/2 h-4 -translate-y-1/2 w-[2.5px] rounded-full bg-accent transition-opacity duration-150',
                            isActive ? 'opacity-100' : 'opacity-0',
                          )}
                        />
                        <Icon className={cn('h-4 w-4 shrink-0 transition-colors', isActive ? 'text-accent' : 'text-foreground/60 group-hover:text-foreground/85')} />
                        {!railMode && (
                          <span className="flex min-w-0 flex-1 items-center gap-1.5">
                            <span className="truncate">{label}</span>
                          </span>
                        )}
                        {!railMode && badge && (
                          <span className="ml-auto inline-flex items-center rounded-full border border-amber-400/30 bg-amber-400/10 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-amber-400 shrink-0">
                            {badge}
                          </span>
                        )}
                        {/* 数据同步状态: 同步中转圈, 刚完成显示绿色对勾闪烁 3 秒 */}
                        {to === '/data' && isDataSyncing && !railMode && (
                          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent" />
                        )}
                        {to === '/data' && !isDataSyncing && dataSyncJustDone && !railMode && (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-bull animate-pulse" />
                        )}
                        {/* 监控中心徽标: 仅非监控页且有未读时显示 */}
                        {to === '/monitor' && !railMode && <MonitorBadge active={isActive} />}
                      </>
                    )}
                  </NavLink>
                )}

                {/* 自选分组二级子菜单 — 展开时显示。
                    v3.2.2 双高亮真因: NavLink 对 /watchlist 前缀路径全部 isActive → 自动 aria-current='page' →
                    workstation.css 的 nav a[aria-current='page'] 给所有二级项强制上选中背景。
                    故改用 button + navigate, 不产生 aria-current, 背景完全由本组件 className 控制（当前：无背景，仅文字色）。 */}
                {isWatchlistExpandable && watchlistNavExpanded && (
                  <div className="mt-0.5 space-y-0.5">
                    <button
                      onClick={() => navigate('/watchlist')}
                      className={cn(
                        'flex w-full items-center gap-2 rounded-btn py-1.5 pl-9 pr-3 text-left text-[12px] transition-colors duration-150 ease-smooth',
                        watchlistUrlGroup == null
                          ? 'text-accent font-medium'
                          : 'text-foreground/60 hover:text-foreground',
                      )}
                    >
                      <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full transition-opacity', watchlistUrlGroup == null ? 'bg-accent opacity-100' : 'bg-muted opacity-40')} />
                      <span>全部</span>
                      {(() => {
                        const info = navGroupPcts['all']
                        return info && info.pct != null ? (
                          <span className={`ml-auto font-mono text-[10px] tabular-nums ${groupPctColor(info.pct)}`} title={groupPctTitle(info)}>
                            {fmtPct(info.pct)}
                          </span>
                        ) : null
                      })()}
                    </button>
                    {watchlistGroups.map(group => {
                      const color = resolveWatchlistGroupColor(group.color)
                      const isGroupActive = location.pathname === '/watchlist' && watchlistUrlGroup === group.id
                      const pctInfo = navGroupPcts[group.id]
                      return (
                        <button
                          key={group.id}
                          onClick={() => navigate(`/watchlist?group=${group.id}`)}
                          className={cn(
                            'flex w-full items-center gap-2 rounded-btn py-1.5 pl-9 pr-3 text-left text-[12px] transition-colors duration-150 ease-smooth',
                            isGroupActive
                              ? 'text-accent font-medium'
                              : 'text-foreground/60 hover:text-foreground',
                          )}
                        >
                          <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full transition-opacity', isGroupActive ? cn(color.dot, 'opacity-100') : cn(color.dot, 'opacity-40'))} />
                          <span className="truncate">{group.name}</span>
                          {pctInfo && pctInfo.pct != null && (
                            <span className={`ml-auto font-mono text-[10px] tabular-nums ${groupPctColor(pctInfo.pct)}`} title={groupPctTitle(pctInfo)}>
                              {fmtPct(pctInfo.pct)}
                            </span>
                          )}
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            )
            })}
              </div>
            )
          })}
          <ExtensionSlot
            name="layout.navigation.extra"
            context={{ collapsed: railMode, pathname: location.pathname }}
            compact
          />
        </nav>

        {/* 全局行情开关 — 收起时只显示状态指示点 */}
        {railMode ? (
          <div className="border-t border-border px-2 py-2.5 shrink-0 flex justify-center">
            <button
              onClick={() => handleToggle(!realtimeEnabled)}
              disabled={realtimeToggleDisabled}
              aria-label={realtimeToggleTitle}
              aria-busy={toggleQuote.isPending}
              title={realtimeToggleTitle}
              className="flex items-center justify-center rounded-btn p-1.5 transition-colors hover:bg-elevated/70 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span className={`inline-block h-2 w-2 rounded-full ${realtimeIndicatorClass}`} />
            </button>
          </div>
        ) : (
        <div className="border-t border-border px-3 py-2.5 shrink-0">
          {realtimeUnavailable && !realtimeProviderName ? (
            <div>
              <div className="flex items-center justify-between">
                <span className="text-xs text-secondary truncate">实时行情</span>
                <span className="text-[10px] text-muted/80 bg-elevated px-1.5 py-0.5 rounded">
                  不可用
                </span>
              </div>
              <div className="mt-1.5 text-[10px] leading-snug text-muted">
                {canViewSettings ? (
                  <>
                    当前数据源无实时行情权限,
                    <button
                      type="button"
                      onClick={() => navigate('/settings?tab=data-sources&highlight=data-sources')}
                      className="mx-0.5 text-accent/80 hover:text-accent hover:underline"
                    >
                      去配置数据源
                    </button>
                  </>
                ) : (
                  '当前数据源无实时行情权限'
                )}
              </div>
            </div>
          ) : (
            /* 实时可用 — 开关 + 跳转设置 */
            <div className="flex items-center gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${realtimeIndicatorClass}`} />
                <div className="min-w-0">
                  <div className="text-xs font-medium leading-none text-foreground">实时行情</div>
                  <div className="mt-1 flex min-w-0 items-center gap-1 text-[10px] leading-none">
                    <span className="truncate text-muted">{realtimeProviderName || realtimeModeLabel}</span>
                    <span className="shrink-0 text-border" aria-hidden="true">·</span>
                    <span className={`shrink-0 ${realtimeStatusClass}`}>{realtimeStatusLabel}</span>
                  </div>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {canViewSettings && (
                  <button
                    onClick={() => navigate('/settings?tab=monitoring&highlight=quotes')}
                    aria-label="打开实时监控设置"
                    className="flex h-7 w-7 items-center justify-center rounded-btn text-muted transition-colors hover:bg-elevated hover:text-foreground"
                    title="实时监控设置"
                  >
                    <Settings className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  role="switch"
                  aria-checked={realtimeEnabled}
                  aria-label={realtimeToggleTitle}
                  aria-busy={toggleQuote.isPending}
                  onClick={() => handleToggle(!realtimeEnabled)}
                  disabled={realtimeToggleDisabled}
                  title={realtimeToggleTitle}
                  className={cn(
                    'relative inline-flex h-5 w-9 items-center rounded-full border transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:ring-offset-1 focus-visible:ring-offset-surface',
                    realtimeEnabled
                      ? 'border-accent/50 bg-accent'
                      : 'border-border bg-elevated hover:border-muted',
                    realtimeToggleDisabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
                  )}
                >
                  <span className={cn(
                    'inline-block h-3.5 w-3.5 rounded-full border border-black/5 bg-white shadow-sm transition-transform duration-200',
                    realtimeEnabled ? 'translate-x-[18px]' : 'translate-x-0.5',
                  )} />
                </button>
              </div>
            </div>
          )}

          {/* 状态提示 */}
          {realtimeEnabled
            && (!realtimeUnavailable || realtimeProviderName)
            && (isPaused || (isWatchlistMode && !dismissFreeHint && !realtimeProviderName))
            && (
              <div className="mt-1.5 text-[10px] leading-snug space-y-0.5">
                {isWatchlistMode && !dismissFreeHint && !realtimeProviderName && (
                  <div className="flex items-start gap-1 text-amber-400/80">
                    <span className="flex-1">自选实时模式监控前 5 只，全市场实时依赖数据源支持</span>
                    <button
                      onClick={() => setDismissFreeHint(true)}
                      className="text-amber-400/50 hover:text-amber-400 shrink-0 transition-colors"
                      title="关闭提示"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </div>
                )}
                {isPaused && (
                  <div className="text-warning/80">数据同步运行中，实时行情已临时暂停</div>
                )}
              </div>
            )}
          {!isWatchlistMode && (!realtimeUnavailable || !!realtimeProviderName) && (
            <ExtensionSlot
              name="layout.market.extra"
              context={{
                indexes: sidebarIndexItems,
                quoteMode,
                realtimeEnabled,
                isTrading,
                hasMinuteCap,
              }}
              fallback={<SidebarIndexQuotes rows={sidebarIndexQuotes?.rows} items={sidebarIndexes} />}
              compact
            />
          )}
        </div>
        )}

        {/* v3.2.5: 数据源能力 / AI 模型 / 设置 / 退出登录 全部融合进右上角用户菜单
            (无权限角色下拉仅账号+退出登录, 侧栏左下角不再放配置入口, 更简洁) */}
      </aside>

      <motion.main
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
        className="sn-content h-full overflow-auto scrollbar-gutter-stable"
      >
        {streamStatus === 'reconnecting' && (
          <div
            role="status"
            aria-live="polite"
            className="fixed bottom-4 left-1/2 z-[9998] flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-warning/30 bg-warning/10 px-2.5 py-1 text-[11px] font-medium text-warning shadow-lg backdrop-blur-md"
          >
            <WifiOff className="h-3 w-3 shrink-0 animate-pulse" />
            与服务连接已断开 · 正在重连
          </div>
        )}
        <DailyDataHealthNotice />
        <Suspense
          fallback={
            <div className="flex items-center justify-center py-24">
              <Loader2 className="h-5 w-5 animate-spin text-muted" />
            </div>
          }
        >
          <Outlet />
        </Suspense>
      </motion.main>
      <ToastContainer />
      <AlertToastContainer />
      <AiAnalysisHost />
      <AiReportBubble />
      <StockAnalysisHost />
      <StockAnalysisBubble />

      {/* 开启实时行情 + 排队中的挖掘任务 → 冲突确认 */}
      {miningQueuedWarning != null && (
        <div {...miningWarnBackdrop} className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4">
          <div onClick={e => e.stopPropagation()} className="w-full max-w-sm rounded-2xl border border-border bg-surface p-5 shadow-2xl">
            <div className="text-sm font-semibold text-foreground">
              有挖掘任务正在排队
            </div>
            <p className="mt-2 text-xs leading-5 text-secondary">
              当前有 {miningQueuedWarning} 个挖掘任务排队等待执行。开启实时行情后盘中数据会持续落盘，
              排队中的任务启动时可能因数据更新校验而失败（需重新开始挖掘）；已开始运行的任务不受影响。
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setMiningQueuedWarning(null)} className="h-8 rounded-btn border border-border px-3 text-xs text-secondary hover:bg-elevated">取消</button>
              <button type="button" onClick={() => { setMiningQueuedWarning(null); void doEnableRealtime() }} className="h-8 rounded-btn bg-accent px-3 text-xs font-semibold text-white hover:opacity-90">仍要开启</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
