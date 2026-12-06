import { ChevronDown, Command, LayoutGrid, LogOut, Search, ShieldCheck, Sparkles } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { buildViewPath, type ViewMode } from '../appRoutes'
import { useAuth } from '../contexts/AuthContext'
import { cn } from '@/lib/utils'
import { getGroupForView, workspaceGroups, type WorkspaceItem } from '../workspaceNav'
import { AvatarBadge, Brand } from './WorkspaceUI'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from './ui/sheet'

const mobileViews: ViewMode[] = ['chat', 'search', 'ai', 'students']
const mobileItems = workspaceGroups
  .flatMap((group) => group.items)
  .filter((item) => mobileViews.includes(item.id))

interface PrimarySidebarProps {
  currentView: ViewMode
  sessionId?: string
  activeSessionName?: string | null
  onOpenCommandPalette?: () => void
}

export default function PrimarySidebar({
  currentView,
  sessionId,
  activeSessionName,
  onOpenCommandPalette,
}: PrimarySidebarProps) {
  const { user, logout } = useAuth()
  const [moreOpen, setMoreOpen] = useState(false)
  const nickname = user?.nickname || user?.username || '账户'
  const activeGroup = getGroupForView(currentView)
  const currentInMore = !mobileViews.includes(currentView)

  return (
    <>
      {/* Tier 1: Global Top Command Bar (Desktop & Mobile) */}
      <header className="sticky top-0 z-40 shrink-0 border-b border-slate-200/80 bg-white/95 backdrop-blur-md">
        <div className="flex h-14 items-center justify-between gap-3 px-4 min-[901px]:px-5">
          {/* Left: Brand + 4 Domain Hub Tabs (Desktop ≥901px) */}
          <div className="flex min-w-0 items-center gap-4">
            <Link
              to="/chat"
              className="shrink-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cobalt-600"
              aria-label="销售助手首页"
            >
              <Brand />
            </Link>

            <span className="hidden h-5 w-px bg-slate-200 min-[901px]:block" aria-hidden />

            <nav aria-label="主功能区" className="hidden items-center gap-1 min-[901px]:flex">
              {workspaceGroups.map((group) => {
                const isActive = group.id === activeGroup.id
                const targetItem = group.items[0]
                const GroupIcon = group.icon
                return (
                  <Link
                    key={group.id}
                    to={buildViewPath(targetItem.id, sessionId)}
                    aria-current={isActive ? 'true' : undefined}
                    className={cn(
                      'inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-[13px] font-medium transition-all duration-150',
                      isActive
                        ? 'bg-cobalt-50 text-cobalt-700 ring-1 ring-inset ring-cobalt-200/80'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
                    )}
                  >
                    <GroupIcon size={15} strokeWidth={1.85} aria-hidden />
                    <span>{group.title}</span>
                  </Link>
                )
              })}
            </nav>
          </div>

          {/* Right: Command Palette Trigger + Quick AI + User Menu */}
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onOpenCommandPalette}
              className="hidden h-9 w-[210px] items-center justify-between gap-2 rounded-[10px] border border-slate-200/90 bg-slate-50/90 px-3 text-[12.5px] text-slate-500 transition-all hover:border-slate-300 hover:bg-slate-100/80 hover:text-slate-700 min-[1100px]:inline-flex"
              aria-label="快速切换与搜索"
            >
              <span className="inline-flex items-center gap-2 truncate">
                <Search size={14} className="shrink-0 text-slate-400" aria-hidden />
                <span className="truncate">快速跳转功能...</span>
              </span>
              <kbd className="inline-flex shrink-0 items-center gap-0.5 rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-slate-400">
                <Command size={10} aria-hidden />K
              </kbd>
            </button>

            <button
              type="button"
              onClick={onOpenCommandPalette}
              aria-label="快速切换与搜索"
              className="sf-icon-btn h-9 w-9 border border-slate-200/80 bg-slate-50/80 min-[1100px]:hidden"
            >
              <Search size={16} aria-hidden />
            </button>

            {currentView !== 'ai' && (
              <Link
                to="/ai"
                className="hidden h-9 items-center gap-1.5 whitespace-nowrap rounded-[10px] border border-cobalt-200 bg-cobalt-50/80 px-3 text-[13px] font-medium text-cobalt-700 transition-colors hover:bg-cobalt-100/80 min-[901px]:inline-flex"
              >
                <Sparkles size={14} aria-hidden />
                <span>AI 问答</span>
              </Link>
            )}

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="inline-flex h-9 items-center gap-2 rounded-[10px] border border-transparent px-1.5 transition-colors hover:border-slate-200/80 hover:bg-slate-50"
                  aria-label="账户菜单"
                >
                  <AvatarBadge name={nickname} size="sm" className="h-7 w-7 rounded-lg text-xs" />
                  <span className="hidden max-w-[96px] truncate text-[13px] font-medium text-slate-800 min-[901px]:inline">
                    {nickname}
                  </span>
                  <ChevronDown size={13} className="hidden text-slate-400 min-[901px]:inline" aria-hidden />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="bottom" align="end" className="w-56">
                <DropdownMenuLabel className="font-normal">
                  <div className="flex items-center gap-2.5 py-0.5">
                    <AvatarBadge name={nickname} size="sm" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-semibold text-slate-900">{nickname}</p>
                      <p className="truncate text-[11.5px] text-slate-500">
                        @{user?.username || 'member'}
                        {user?.can_manage_accounts ? ' · 超级管理员' : user?.role === 'admin' ? ' · 管理员' : ' · 普通账号'}
                      </p>
                    </div>
                  </div>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                {user?.can_manage_accounts && (
                  <DropdownMenuItem asChild>
                    <Link to={buildViewPath('accounts')}><ShieldCheck aria-hidden /><span>账号管理</span></Link>
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={() => onOpenCommandPalette?.()}>
                  <Search aria-hidden />
                  <span>快速跳转模块</span>
                  <kbd className="ml-auto font-mono text-[10.5px] text-slate-400">⌘K</kbd>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={logout}
                  className="text-rose-600 focus:bg-rose-50 focus:text-rose-700"
                >
                  <LogOut aria-hidden />
                  <span>退出登录</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {/* Tier 2: Contextual Sub-Module Strip (Desktop ≥901px) */}
        <div className="hidden h-11 items-center justify-between border-t border-slate-100 bg-slate-50/75 px-5 min-[901px]:flex">
          <nav aria-label={`${activeGroup.title}子模块`} className="flex items-center gap-1">
            {activeGroup.items.map((item: WorkspaceItem) => {
              const active = currentView === item.id
              const Icon = item.icon
              return (
                <Link
                  key={item.id}
                  to={buildViewPath(item.id, sessionId)}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'relative inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[13px] transition-all duration-150',
                    active
                      ? 'bg-white font-semibold text-slate-900 shadow-card ring-1 ring-inset ring-slate-200/90'
                      : 'font-medium text-slate-600 hover:bg-white/70 hover:text-slate-900',
                  )}
                >
                  <Icon
                    size={14}
                    strokeWidth={1.85}
                    className={active ? 'text-cobalt-600' : 'text-slate-400'}
                    aria-hidden
                  />
                  <span>{item.label}</span>
                </Link>
              )
            })}
          </nav>

          <div className="flex items-center gap-3 text-[12px] text-slate-500">
            {activeSessionName && currentView !== 'chat' && (
              <Link
                to={buildViewPath('chat', sessionId)}
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-200/90 bg-white px-2.5 py-1 text-[11.5px] font-medium text-slate-600 transition-colors hover:border-cobalt-200 hover:text-cobalt-700"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden />
                <span className="max-w-[160px] truncate">当前会话：{activeSessionName}</span>
              </Link>
            )}
            <span className="hidden text-slate-400 min-[1180px]:inline">
              {activeGroup.items.find((i) => i.id === currentView)?.description}
            </span>
          </div>
        </div>
      </header>

      {/* Mobile Bottom Dock (≤900px) */}
      <nav
        aria-label="移动端主导航"
        className="fixed inset-x-0 bottom-0 z-40 flex h-16 items-center justify-around border-t border-slate-200/90 bg-white/95 px-2 pb-[env(safe-area-inset-bottom)] backdrop-blur-md min-[901px]:hidden"
      >
        {mobileItems.map((item) => {
          const active = currentView === item.id
          const Icon = item.icon
          return (
            <Link
              key={item.id}
              to={buildViewPath(item.id, sessionId)}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'flex h-12 min-w-[58px] flex-col items-center justify-center gap-1 rounded-xl px-2 text-[11px] font-medium transition-colors',
                active ? 'text-cobalt-600' : 'text-slate-500 hover:text-slate-900',
              )}
            >
              <span
                className={cn(
                  'inline-flex h-7 w-11 items-center justify-center rounded-full transition-colors',
                  active && 'bg-cobalt-50',
                )}
              >
                <Icon size={18} strokeWidth={active ? 2.1 : 1.75} aria-hidden />
              </span>
              <span>{item.short}</span>
            </Link>
          )
        })}

        <button
          type="button"
          onClick={() => setMoreOpen(true)}
          aria-haspopup="dialog"
          aria-expanded={moreOpen}
          className={cn(
            'flex h-12 min-w-[58px] flex-col items-center justify-center gap-1 rounded-xl px-2 text-[11px] font-medium transition-colors',
            currentInMore ? 'text-cobalt-600' : 'text-slate-500 hover:text-slate-900',
          )}
        >
          <span
            className={cn(
              'inline-flex h-7 w-11 items-center justify-center rounded-full transition-colors',
              currentInMore && 'bg-cobalt-50',
            )}
          >
            <LayoutGrid size={18} strokeWidth={currentInMore ? 2.1 : 1.75} aria-hidden />
          </span>
          <span>全部</span>
        </button>
      </nav>

      {/* Mobile All-Modules Drawer Sheet */}
      <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
        <SheetContent aria-describedby={undefined}>
          <SheetHeader>
            <SheetTitle>全部功能模块</SheetTitle>
          </SheetHeader>
          <div className="space-y-5">
            {workspaceGroups.map((group) => (
              <div key={group.id}>
                <p className="mb-2 text-[12px] font-semibold text-slate-400">{group.title}</p>
                <div className="grid grid-cols-2 gap-2">
                  {group.items.map((item) => {
                    const active = currentView === item.id
                    const Icon = item.icon
                    return (
                      <Link
                        key={item.id}
                        to={buildViewPath(item.id, sessionId)}
                        onClick={() => setMoreOpen(false)}
                        className={cn(
                          'flex items-center gap-2.5 rounded-xl border p-3 text-left transition-colors',
                          active
                            ? 'border-cobalt-200 bg-cobalt-50 text-cobalt-800'
                            : 'border-slate-200/80 bg-slate-50/70 text-slate-800 hover:bg-slate-100/80',
                        )}
                      >
                        <Icon
                          size={17}
                          className={active ? 'text-cobalt-600' : 'text-slate-500'}
                          aria-hidden
                        />
                        <span className="truncate text-[13.5px] font-medium">{item.label}</span>
                      </Link>
                    )
                  })}
                </div>
              </div>
            ))}

            <div className="flex items-center justify-between border-t border-slate-100 pt-4">
              <div className="flex min-w-0 items-center gap-2.5">
                <AvatarBadge name={nickname} size="sm" />
                <div className="min-w-0">
                  <p className="truncate text-[13.5px] font-semibold text-slate-900">{nickname}</p>
                  <p className="truncate text-[11.5px] text-slate-500">{user?.username}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false)
                  logout()
                }}
                className="sf-btn-secondary text-rose-600 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
              >
                <LogOut size={14} aria-hidden />
                退出登录
              </button>
            </div>
          </div>
        </SheetContent>
      </Sheet>
    </>
  )
}
