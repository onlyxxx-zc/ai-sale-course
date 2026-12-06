import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, CornerDownLeft, Search, X } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { buildViewPath, type ViewMode } from '../appRoutes'
import { allWorkspaceItems, workspaceGroups } from '../workspaceNav'
import { cn } from '../utils'

interface CommandPaletteProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  currentView: ViewMode
  sessionId?: string
}

export default function CommandPalette({
  open,
  onOpenChange,
  currentView,
  sessionId,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const navigate = useNavigate()

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        onOpenChange(!open)
      } else if (event.key === 'Escape' && open) {
        event.preventDefault()
        onOpenChange(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onOpenChange])

  useEffect(() => {
    if (open) {
      setQuery('')
      setActiveIndex(0)
      requestAnimationFrame(() => inputRef.current?.focus())
    }
  }, [open])

  const trimmed = query.trim().toLowerCase()

  const filteredItems = useMemo(() => {
    if (!trimmed) return allWorkspaceItems
    return allWorkspaceItems.filter(
      (item) =>
        item.label.toLowerCase().includes(trimmed) ||
        item.description.toLowerCase().includes(trimmed) ||
        item.keywords.some((kw) => kw.toLowerCase().includes(trimmed)),
    )
  }, [trimmed])

  useEffect(() => {
    setActiveIndex(0)
  }, [trimmed])

  if (!open) return null

  const go = (view: ViewMode) => {
    navigate(buildViewPath(view, sessionId))
    onOpenChange(false)
  }

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIndex((prev) => (filteredItems.length ? (prev + 1) % filteredItems.length : 0))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex((prev) =>
        filteredItems.length ? (prev - 1 + filteredItems.length) % filteredItems.length : 0,
      )
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (filteredItems[activeIndex]) {
        go(filteredItems[activeIndex].id)
      } else if (trimmed) {
        go('search')
      }
    }
  }

  return (
    <div
      className="fixed inset-0 z-[90] flex items-start justify-center bg-slate-950/40 px-4 pt-[12vh] backdrop-blur-[2px] animate-fade-in"
      onClick={() => onOpenChange(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="快速切换与搜索"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
        className="w-full max-w-[560px] overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-modal animate-scale-in"
      >
        <div className="flex items-center gap-3 border-b border-slate-100 px-4 py-3">
          <Search size={17} className="shrink-0 text-slate-400" aria-hidden />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="输入模块名称、功能关键词，快速跳转..."
            className="h-7 flex-1 bg-transparent text-[14px] text-slate-900 placeholder:text-slate-400 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="清空"
              className="sf-icon-btn h-7 w-7"
            >
              <X size={14} />
            </button>
          )}
          <kbd className="hidden rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[11px] text-slate-500 sm:inline-block">
            ESC
          </kbd>
        </div>

        <div className="max-h-[380px] overflow-y-auto p-2">
          {filteredItems.length === 0 ? (
            <div className="px-4 py-8 text-center">
              <p className="text-[13.5px] font-medium text-slate-700">未匹配到工作台模块</p>
              <p className="mt-1 text-[12px] text-slate-500">
                可前往「会话搜索」检索具体聊天记录。
              </p>
              <button
                type="button"
                onClick={() => go('search')}
                className="sf-btn-primary mt-3"
              >
                打开会话搜索 <ArrowRight size={14} />
              </button>
            </div>
          ) : (
            workspaceGroups.map((group) => {
              const items = group.items.filter((item) => filteredItems.includes(item))
              if (items.length === 0) return null
              return (
                <div key={group.id} className="mb-2 last:mb-0">
                  <p className="px-2.5 pb-1 pt-1.5 text-[11px] font-semibold text-slate-400">
                    {group.title}
                  </p>
                  {items.map((item) => {
                    const flatIdx = filteredItems.indexOf(item)
                    const isFocused = flatIdx === activeIndex
                    const isCurrent = item.id === currentView
                    const Icon = item.icon
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onMouseEnter={() => setActiveIndex(flatIdx)}
                        onClick={() => go(item.id)}
                        className={cn(
                          'flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition-colors',
                          isFocused ? 'bg-cobalt-50 text-cobalt-900' : 'text-slate-700 hover:bg-slate-50',
                        )}
                      >
                        <span
                          className={cn(
                            'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border',
                            isFocused
                              ? 'border-cobalt-200 bg-white text-cobalt-600'
                              : 'border-slate-200/80 bg-slate-50 text-slate-500',
                          )}
                        >
                          <Icon size={15} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2">
                            <span className="text-[13.5px] font-medium">{item.label}</span>
                            {isCurrent && (
                              <span className="rounded-full bg-cobalt-100 px-2 py-0.5 text-[10.5px] font-medium text-cobalt-700">
                                当前页面
                              </span>
                            )}
                          </span>
                          <span className="block truncate text-[12px] text-slate-500">
                            {item.description}
                          </span>
                        </span>
                        {isFocused && (
                          <CornerDownLeft size={14} className="shrink-0 text-cobalt-500" aria-hidden />
                        )}
                      </button>
                    )
                  })}
                </div>
              )
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/70 px-4 py-2 text-[11.5px] text-slate-500">
          <span>↑↓ 选择 · Enter 打开</span>
          <span>⌘K / Ctrl+K 随时唤起</span>
        </div>
      </div>
    </div>
  )
}
