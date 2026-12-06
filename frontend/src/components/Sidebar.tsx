import { useState, useEffect, useRef } from 'react'
import {
  AlertCircle,
  Loader2,
  MessageSquareText,
  Search,
  Upload,
  X,
} from 'lucide-react'
import { getSessions, type ChatCorpus } from '../api'
import { Session } from '../types'
import { cn, formatTime } from '../utils'
import { AvatarBadge, EmptyPanel } from './WorkspaceUI'

interface SidebarProps {
  selectedSession: Session | null
  onFirstSession: (session: Session | null) => void
  onSelectSession: (session: Session) => void
  onImport: () => void
  onDelete: (session: Session) => void
  corpus: ChatCorpus
  onCorpusChange: (corpus: ChatCorpus) => void
}

const CORPUS_OPTIONS = [
  { id: 'weflow', name: '微信导入' },
  { id: 'custom', name: '自建' },
  { id: 'demo', name: '模拟演示' },
] as const
const DEMO_SESSION_LIMIT = 5

export default function Sidebar({ selectedSession, onSelectSession, onFirstSession, onImport, onDelete, corpus, onCorpusChange }: SidebarProps) {
  const [sessions, setSessions] = useState<Session[]>([])
  const [loading, setLoading] = useState(true)
  const [searchQuery, setSearchQuery] = useState('')
  const [loadError, setLoadError] = useState(false)
  const [retryCount, setRetryCount] = useState(0)
  const latest = useRef(0)
  const busy = useRef(false)
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [total, setTotal] = useState(0)

  const requestPage = async (pageNumber: number) => {
    const isDemo = corpus === 'demo'
    const result = await getSessions({
      page: pageNumber,
      page_size: isDemo ? DEMO_SESSION_LIMIT : 50,
      search: isDemo ? undefined : searchQuery || undefined,
      session_type: corpus === 'weflow' ? 'all' : 'private',
      exclude_chatroom: corpus !== 'weflow',
      corpus,
    })
    if (!isDemo) return result

    const keyword = searchQuery.trim().toLowerCase()
    const items = result.items.filter((session) =>
      !keyword || (session.display_name ?? session.session_id).toLowerCase().includes(keyword),
    )
    return { ...result, items, total: items.length, has_more: false }
  }

  useEffect(() => {
    const version = ++latest.current
    busy.current = true
    setLoading(true)
    setLoadError(false)
    setPage(1)
    setHasMore(false)
    setSessions([])
    onFirstSession(null)
    requestPage(1)
      .then((result) => {
        if (latest.current !== version) return
        setSessions(result.items)
        setTotal(result.total)
        setHasMore(result.has_more)
        onFirstSession(result.items[0] || null)
      })
      .catch(() => {
        if (latest.current === version) setLoadError(true)
      })
      .finally(() => {
        if (latest.current === version) {
          setLoading(false)
          busy.current = false
        }
      })
    return () => {
      latest.current++
    }
  }, [searchQuery, corpus, retryCount, onFirstSession])

  const loadMore = async () => {
    if (busy.current || !hasMore) return
    const version = latest.current
    const next = page + 1
    busy.current = true
    setLoading(true)
    setLoadError(false)
    try {
      const result = await requestPage(next)
      if (latest.current !== version) return
      setSessions((prev) => [...prev, ...result.items])
      setPage(next)
      setHasMore(result.has_more)
    } catch {
      if (latest.current === version) setLoadError(true)
    } finally {
      if (latest.current === version) {
        busy.current = false
        setLoading(false)
      }
    }
  }

  const handleScroll = (event: React.UIEvent<HTMLDivElement>) => {
    const list = event.currentTarget
    if (!loadError && list.scrollHeight - list.scrollTop - list.clientHeight < 100) {
      void loadMore()
    }
  }

  const initialLoading = loading && sessions.length === 0
  const emptyTitle = {
    weflow: '暂无微信导入记录',
    custom: '暂无自建对话',
    demo: '暂无模拟会话',
  }[corpus]
  const emptyDescription = {
    weflow: '点击上方「导入聊天记录」添加微信会话。',
    custom: '到「数据中心 → 自建语料」添加自建对话。',
    demo: '当前环境还没有加载演示数据。',
  }[corpus]
  const searchPlaceholder = {
    weflow: '搜索客户或群聊名称...',
    custom: '搜索对话标题或描述...',
    demo: '搜索模拟客户名称...',
  }[corpus]

  return (
    <aside aria-label="对话列表" className="flex h-full flex-col bg-subtle">
      {/* Header & Search */}
      <div className="shrink-0 space-y-2.5 border-b border-slate-200/80 bg-white px-4 py-3.5">
        <div className="flex items-center justify-between gap-2">
          <h1 className="text-[15px] font-semibold tracking-[-0.015em] text-slate-900">销售聊天记录</h1>
          <button id="chat-import-trigger" type="button" className="sf-btn-primary min-h-11 shrink-0 whitespace-nowrap px-2.5" onClick={onImport}>
            <Upload size={15} aria-hidden /> 导入聊天记录
          </button>
        </div>

        <label htmlFor="session-search" className="sr-only">
          查找会话
        </label>
        <div className="relative">
          <Search
            size={14}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
            aria-hidden
          />
          <input
            id="session-search"
            name="session-search"
            type="search"
            placeholder={searchPlaceholder}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="sf-input h-9 pl-8 pr-8 text-[13px]"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="清除搜索"
              className="absolute right-2 top-1/2 inline-flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            >
              <X size={12} />
            </button>
          )}
        </div>

        <div className="flex items-center gap-3">
          <label htmlFor="corpus-filter" className="shrink-0 text-xs text-slate-600">语料来源</label>
          <select id="corpus-filter" name="corpus" value={corpus} className="sf-select h-9 w-full text-[13px]"
            onChange={(event) => {
              setSearchQuery('')
              onCorpusChange(event.target.value as ChatCorpus)
            }}>
            {CORPUS_OPTIONS.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        </div>
      </div>

      {/* Meta strip */}
      <div
        className="flex shrink-0 items-center justify-between border-b border-slate-200/70 bg-subtle px-4 py-1.5 text-[11.5px] text-slate-500"
        aria-live="polite"
      >
        <span>{sessions.length > 0 ? `已加载 ${sessions.length} 条` : '会话列表'}</span>
        <span className="tnum">
          {initialLoading
            ? '加载中...'
            : loadError && !sessions.length
              ? '读取失败'
              : `共 ${total.toLocaleString('zh-CN')} 个`}
        </span>
      </div>

      {/* Scrollable session rows */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2" onScroll={handleScroll} aria-busy={loading}>
        {loadError && !sessions.length ? (
          <div role="alert">
            <EmptyPanel icon={AlertCircle} title="会话列表加载失败" description="请检查网络后重试。">
              <button
                type="button"
                className="sf-btn-secondary"
                onClick={() => setRetryCount((count) => count + 1)}
              >
                重新加载
              </button>
            </EmptyPanel>
          </div>
        ) : initialLoading ? (
          <div className="space-y-1.5 px-1 py-1" aria-hidden="true">
            {[1, 2, 3, 4, 5, 6].map((row) => (
              <div key={row} className="flex items-center gap-3 rounded-xl bg-white/80 p-3">
                <div className="h-9 w-9 shrink-0 animate-pulse rounded-[10px] bg-slate-200/70" />
                <div className="flex-1 space-y-2">
                  <div className="h-3.5 w-2/3 animate-pulse rounded bg-slate-200/80" />
                  <div className="h-3 w-4/5 animate-pulse rounded bg-slate-100" />
                </div>
              </div>
            ))}
          </div>
        ) : !sessions.length ? (
          <EmptyPanel
            icon={MessageSquareText}
            title={searchQuery ? '没有符合条件的会话' : emptyTitle}
            description={searchQuery ? '试试清除搜索关键词。' : emptyDescription}
          >
            {searchQuery && (
              <button
                type="button"
                className="sf-btn-secondary"
                onClick={() => setSearchQuery('')}
              >
                清除搜索
              </button>
            )}
          </EmptyPanel>
        ) : (
          <ul className="space-y-1" aria-label="会话">
            {sessions.map((session) => (
              <li key={session.session_id}>
                <SessionItem
                  session={session}
                  isSelected={selectedSession?.session_id === session.session_id}
                  onClick={() => onSelectSession(session)}
                  onDelete={session.is_weflow && selectedSession?.session_id === session.session_id
                    ? () => onDelete(session) : undefined}
                />
              </li>
            ))}

            {(loading || loadError || hasMore) && (
              <li className="px-2 py-3 text-center">
                {loadError && (
                  <p role="alert" className="mb-2 text-[12px] text-rose-600">
                    更多会话加载失败
                  </p>
                )}
                <button
                  type="button"
                  className="sf-btn-secondary h-8 w-full text-[12.5px]"
                  onClick={() => void loadMore()}
                  disabled={loading}
                >
                  {loading && <Loader2 size={13} className="animate-spin" aria-hidden />}
                  <span>{loading ? '正在加载...' : loadError ? '重试加载' : '加载更多会话'}</span>
                </button>
              </li>
            )}
          </ul>
        )}
      </div>

      {sessions.length > 0 && (
        <div className="tnum shrink-0 border-t border-slate-200/70 bg-white/80 px-4 py-2 text-[11.5px] text-slate-400">
          当前显示 {sessions.length} / {total.toLocaleString('zh-CN')} 个会话
        </div>
      )}
    </aside>
  )
}

function SessionItem({
  session,
  isSelected,
  onClick,
  onDelete,
}: {
  session: Session
  isSelected: boolean
  onClick: () => void
  onDelete?: () => void
}) {
  const displayName = session.display_name || session.session_id

  return (
    <div className="relative">
    <button
      type="button"
      onClick={onClick}
      aria-current={isSelected ? 'true' : undefined}
      className={cn(
        'group relative flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2.5 text-left transition-all duration-150',
        onDelete && 'pr-12',
        isSelected
          ? 'bg-white shadow-card ring-1 ring-inset ring-cobalt-200/90'
          : 'hover:bg-white/80',
      )}
    >
      {isSelected && (
        <span
          aria-hidden
          className="absolute inset-y-2.5 left-0 w-[3px] rounded-r-full bg-cobalt-600"
        />
      )}

      <AvatarBadge name={displayName} size="md" className="mt-0.5" />

      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-2">
          <strong
            title={displayName}
            className={cn(
              'truncate text-[13.5px] font-semibold',
              isSelected ? 'text-cobalt-900' : 'text-slate-900',
            )}
          >
            {displayName}
          </strong>
          {session.last_time && (
            <time className="tnum shrink-0 text-[11px] text-slate-400">
              {formatTime(session.last_time)}
            </time>
          )}
        </span>

        <span className="mt-1 flex items-center justify-between gap-2">
          <span
            title={session.last_message || undefined}
            className="truncate text-[12.5px] text-slate-500"
          >
            {session.last_message || '暂无文本预览'}
          </span>
          <span
            className={cn(
              'tnum shrink-0 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium',
              isSelected
                ? 'bg-cobalt-50 text-cobalt-700'
                : 'bg-slate-200/70 text-slate-600',
            )}
          >
            {session.message_count}
          </span>
        </span>
      </span>
    </button>
    {onDelete && (
      <button
        type="button"
        className="group/delete absolute right-0.5 top-0.5 flex h-11 w-11 items-start justify-center rounded-lg pt-[5px] text-slate-500 transition-colors hover:text-rose-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cobalt-600"
        aria-label={`删除会话 ${displayName}`}
        title="删除会话"
        onClick={onDelete}
      >
        <span className="grid size-5 place-items-center rounded-md group-hover/delete:bg-rose-50">
          <X size={13} aria-hidden />
        </span>
      </button>
    )}
    </div>
  )
}
