import { useState, useEffect, useRef, type FormEvent } from 'react'
import { AlertCircle, ArrowUpRight, Calendar, Search, User, X } from 'lucide-react'
import { EmptyPanel, PageHeader } from './WorkspaceUI'
import { searchMessages } from '../api'
import { SearchResult } from '../types'
import { cn, formatDateTime, truncate } from '../utils'
import { getSearchViewLayoutClasses } from './searchViewLayout'

interface SearchViewProps {
  onClose: () => void
  onJumpToMessage: (sessionId: string, messageId?: number) => void
}

const topics = [
  { name: '商品咨询', detail: '尺码建议、材质说明与款式搭配', terms: ['尺码', '面料', '颜色'] },
  { name: '价格与活动', detail: '满减券、活动价与赠品规则', terms: ['优惠', '原价', '赠品'] },
  { name: '订单与售后', detail: '物流时效、退换货与售后处理', terms: ['发货', '换货', '退款'] },
]

export default function SearchView({ onClose, onJumpToMessage }: SearchViewProps) {
  const layoutClasses = getSearchViewLayoutClasses()
  const inputRef = useRef<HTMLInputElement>(null)
  const requestRef = useRef(0)
  const [query, setQuery] = useState('')
  const term = query.trim()
  const [resolvedTerm, setResolvedTerm] = useState('')
  const [results, setResults] = useState<SearchResult[]>([])
  const [loadingMore, setLoadingMore] = useState(false)
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [error, setError] = useState<'initial' | 'more' | null>(null)
  const [retry, setRetry] = useState(0)

  const loadResults = async (searchTerm: string, nextPage: number, request: number) => {
    setError(null)
    try {
      const result = await searchMessages({ q: searchTerm, page: nextPage, page_size: 20 })
      if (request !== requestRef.current) return
      setResults(nextPage === 1 ? result.items : (previous) => [...previous, ...result.items])
      setResolvedTerm(searchTerm)
      setPage(nextPage)
      setTotal(result.total)
      setHasMore(result.has_more)
    } catch {
      if (request !== requestRef.current) return
      setResolvedTerm(searchTerm)
      setError(nextPage === 1 ? 'initial' : 'more')
    } finally {
      if (request === requestRef.current) setLoadingMore(false)
    }
  }

  useEffect(() => {
    const request = ++requestRef.current
    setResults([])
    setResolvedTerm('')
    setError(null)
    setLoadingMore(false)
    setTotal(0)
    setHasMore(false)
    const timer = term
      ? window.setTimeout(() => void loadResults(term, 1, request), retry ? 0 : 300)
      : undefined
    return () => {
      window.clearTimeout(timer)
      requestRef.current++
    }
  }, [term, retry])

  const updateQuery = (value: string) => {
    if (value.trim() !== term) {
      requestRef.current++
      setRetry(0)
    }
    setQuery(value)
  }

  const submitSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (term) setRetry((value) => value + 1)
  }

  const loadMore = () => {
    setLoadingMore(true)
    void loadResults(term, page + 1, ++requestRef.current)
  }

  const isSearching = Boolean(term) && resolvedTerm !== term

  return (
    <div className={layoutClasses.root}>
      <PageHeader
        icon={Search}
        title="会话搜索"
        description="按关键词全文检索历史沟通记录，一键定位原始对话上下文。"
        onBack={onClose}
      />

      {/* Spotlight Search Bar */}
      <div className="shrink-0 border-b border-slate-200/80 bg-subtle/70 px-5 py-4 sm:px-6">
        <form role="search" onSubmit={submitSearch} className="mx-auto max-w-3xl">
          <label htmlFor="global-search" className="sr-only">
            消息关键词
          </label>
          <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white p-1.5 shadow-card transition-all focus-within:border-cobalt-600 focus-within:ring-2 focus-within:ring-cobalt-600/15">
            <Search size={17} className="ml-2.5 shrink-0 text-slate-400" aria-hidden />
            <input
              id="global-search"
              name="query"
              ref={inputRef}
              type="search"
              placeholder="输入商品、价格、异议或客户说过的原话..."
              value={query}
              onChange={(event) => updateQuery(event.target.value)}
              className="h-9 flex-1 bg-transparent text-[14px] text-slate-900 placeholder:text-slate-400 focus:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => {
                  updateQuery('')
                  inputRef.current?.focus()
                }}
                aria-label="清空搜索"
                className="sf-icon-btn h-8 w-8"
              >
                <X size={15} aria-hidden />
              </button>
            )}
            <button type="submit" className="sf-btn-primary h-9 px-4" disabled={!term}>
              搜索
            </button>
          </div>
        </form>
      </div>

      {/* Results & Empty States */}
      <div className={cn(layoutClasses.results, 'px-5 py-6 sm:px-6')}>
        <div className="mx-auto max-w-3xl">
          {isSearching ? (
            <div className="space-y-3" role="status">
              <p className="text-[13px] font-medium text-slate-500">正在检索相关消息...</p>
              {[1, 2, 3, 4].map((row) => (
                <div key={row} className="rounded-xl border border-slate-200/80 bg-white p-4">
                  <div className="h-4 w-36 animate-pulse rounded bg-slate-200/80" />
                  <div className="mt-2.5 h-3.5 w-full animate-pulse rounded bg-slate-100" />
                  <div className="mt-2 h-3 w-48 animate-pulse rounded bg-slate-100" />
                </div>
              ))}
            </div>
          ) : !term ? (
            <section aria-label="常见检索词" className="space-y-4">
              <div>
                <h2 className="text-[14.5px] font-semibold text-slate-900">按高频销售场景快速查找</h2>
                <p className="mt-0.5 text-[13px] text-slate-500">点击下方常见词，直接检索历史话术。</p>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {topics.map((group) => (
                  <div
                    key={group.name}
                    className="rounded-xl border border-slate-200/85 bg-subtle/60 p-4"
                  >
                    <h3 className="text-[13.5px] font-semibold text-slate-900">{group.name}</h3>
                    <p className="mt-1 text-[12px] text-slate-500">{group.detail}</p>
                    <div className="mt-3.5 flex flex-wrap gap-1.5">
                      {group.terms.map((topic) => (
                        <button
                          type="button"
                          key={topic}
                          onClick={() => {
                            updateQuery(topic)
                            inputRef.current?.focus()
                          }}
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[12.5px] font-medium text-slate-700 transition-colors hover:border-cobalt-300 hover:bg-cobalt-50 hover:text-cobalt-700"
                        >
                          {topic}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ) : error === 'initial' ? (
            <div role="alert">
              <EmptyPanel
                icon={AlertCircle}
                title="消息搜索失败"
                description="请检查服务状态后重试，或换一个关键词。"
              >
                <button
                  type="button"
                  className="sf-btn-secondary"
                  onClick={() => setRetry((value) => value + 1)}
                >
                  重新搜索
                </button>
              </EmptyPanel>
            </div>
          ) : results.length === 0 ? (
            <div role="status">
              <EmptyPanel
                icon={Search}
                title={`没有找到「${term}」`}
                description="尝试更换近义词，或缩短搜索关键词再试。"
              />
            </div>
          ) : (
            <section aria-labelledby="search-results-title" className="space-y-3.5">
              <div className="flex items-center justify-between">
                <h2 id="search-results-title" className="text-[14px] font-semibold text-slate-900">
                  搜索结果
                </h2>
                <p aria-live="polite" className="tnum text-[12.5px] font-medium text-slate-500">
                  共找到 <span className="text-slate-900">{total.toLocaleString('zh-CN')}</span> 条匹配消息
                </p>
              </div>

              <ol className="space-y-2.5">
                {results.map((result, index) => (
                  <li key={`${result.id}-${index}`}>
                    <SearchResultItem
                      result={result}
                      query={term}
                      onClick={() => onJumpToMessage(result.session_id, result.id)}
                    />
                  </li>
                ))}
              </ol>

              {hasMore && (
                <div className="flex flex-col items-center gap-2 pt-3">
                  {error === 'more' && (
                    <p role="alert" className="text-[12.5px] text-rose-600">
                      更多消息加载失败
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={loadMore}
                    disabled={loadingMore}
                    className="sf-btn-secondary"
                  >
                    {loadingMore ? '正在加载...' : error === 'more' ? '重试加载' : '加载更多消息'}
                  </button>
                </div>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  )
}

function SearchResultItem({
  result,
  query,
  onClick,
}: {
  result: SearchResult
  query: string
  onClick: () => void
}) {
  const content = result.highlight || truncate(result.content, 120)
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const parts = content.split(new RegExp(`(${escaped})`, 'gi'))

  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex w-full items-start justify-between gap-4 rounded-xl border border-slate-200/85 bg-white p-4 text-left transition-all hover:border-cobalt-300 hover:shadow-card"
    >
      <span className="min-w-0 flex-1">
        <strong className="block truncate text-[14px] font-semibold text-slate-900 group-hover:text-cobalt-700">
          {result.session_name || result.session_id}
        </strong>
        <span className="mt-1.5 block text-[13.5px] leading-relaxed text-slate-600">
          {parts.map((part, index) =>
            index % 2 ? (
              <mark key={index} className="sf-mark">
                {part}
              </mark>
            ) : (
              part
            ),
          )}
        </span>
        <span className="tnum mt-2.5 flex flex-wrap items-center gap-3 text-[12px] text-slate-400">
          {result.sender_name && (
            <span className="inline-flex items-center gap-1">
              <User size={12} aria-hidden />
              {result.sender_name}
            </span>
          )}
          <span className="inline-flex items-center gap-1">
            <Calendar size={12} aria-hidden />
            {formatDateTime(result.timestamp)}
          </span>
        </span>
      </span>

      <span className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200/80 bg-slate-50 px-2.5 py-1.5 text-[12px] font-medium text-slate-600 transition-colors group-hover:border-cobalt-200 group-hover:bg-cobalt-50 group-hover:text-cobalt-700">
        <span className="hidden sm:inline">定位原会话</span>
        <ArrowUpRight size={14} aria-hidden />
      </span>
    </button>
  )
}
