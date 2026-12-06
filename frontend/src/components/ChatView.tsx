import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import {
  AlertCircle,
  ArrowDown,
  ChevronLeft,
  ChevronUp,
  List,
  MessageSquareText,
  Play,
  Square,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react'
import { AvatarBadge, EmptyPanel } from './WorkspaceUI'
import { getChatCorpus, getChatHistory, getMessageContext } from '../api'
import { Session, Message, MSG_TYPES } from '../types'
import { cn, formatTime, formatDateTime, getMsgTypeLabel } from '../utils'
import { calculateTargetScrollTop, shouldAutoLoadMoreOnScroll } from './chatPositioning'
import { getHistoryRequestPage, prependUniqueMessages } from './chatHistoryPagination'

interface ChatViewProps {
  session: Session
  targetMessageId?: number | null
  onTargetReached?: () => void
  onBack?: () => void
  onImport?: () => void
  onDelete?: () => void
}

export default function ChatView({ session, targetMessageId, onTargetReached, onBack, onImport, onDelete }: ChatViewProps) {
  const [messages, setMessages] = useState<Message[]>([])
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadError, setLoadError] = useState<'initial' | 'more' | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const [page, setPage] = useState(1)
  const containerRef = useRef<HTMLDivElement>(null)
  const indexDialog = useRef<HTMLDialogElement>(null)
  const [showScrollBottom, setShowScrollBottom] = useState(false)
  const [highlightId, setHighlightId] = useState<number | null>(null)
  const [isTargetPositioning, setIsTargetPositioning] = useState(false)
  const sessionRef = useRef(session.session_id)
  const highlightTimerRef = useRef<number | null>(null)
  const corpus = getChatCorpus(session.session_id)
  const conversationType = corpus === 'demo' ? '模拟会话' : corpus === 'custom' ? '自建对话' : session.is_chatroom ? '群聊' : '客户私聊'

  useEffect(() => {
    sessionRef.current = session.session_id
  }, [session.session_id])

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) {
        window.clearTimeout(highlightTimerRef.current)
      }
    }
  }, [])

  const loadMessages = useCallback(
    async (reset = false, explicitPage?: number) => {
      const currentSessionId = session.session_id
      const { pageToLoad, nextPage } = explicitPage
        ? { pageToLoad: explicitPage, nextPage: explicitPage }
        : getHistoryRequestPage({ currentPage: page, reset })

      try {
        setLoadError(null)
        if (reset) {
          setLoading(true)
          setPage(1)
          setHasMore(false)
          setIsTargetPositioning(false)
        } else {
          setLoadingMore(true)
        }

        const result = await getChatHistory(currentSessionId, {
          page: pageToLoad,
          page_size: 50,
        })

        if (currentSessionId !== sessionRef.current) return

        if (reset) {
          setMessages(result.items)
          setPage(1)
        } else {
          setMessages((prev) => prependUniqueMessages(prev, result.items))
          setPage(nextPage)
        }
        setHasMore(result.has_more)
      } catch (error) {
        if (currentSessionId !== sessionRef.current) return
        console.error('Failed to load messages:', error)
        setLoadError(reset ? 'initial' : 'more')
      } finally {
        if (currentSessionId === sessionRef.current) {
          setLoading(false)
          setLoadingMore(false)
        }
      }
    },
    [session.session_id, page],
  )

  const loadMessageContext = useCallback(
    async (messageId: number) => {
      try {
        setLoading(true)
        setHighlightId(null)
        setIsTargetPositioning(true)
        const result = await getMessageContext(messageId)

        if (result.session_id !== sessionRef.current) return

        setMessages(result.items)
        setHasMore(true)
        setPage(1)

        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            const container = containerRef.current
            const el = document.getElementById(`msg-${messageId}`)

            if (container && el) {
              const scrollTop = calculateTargetScrollTop({
                containerHeight: container.clientHeight,
                contentHeight: container.scrollHeight,
                targetOffsetTop: el.offsetTop,
                targetHeight: el.clientHeight,
              })
              container.scrollTo({ top: scrollTop, behavior: 'auto' })
              setHighlightId(messageId)

              if (highlightTimerRef.current) {
                window.clearTimeout(highlightTimerRef.current)
              }
              highlightTimerRef.current = window.setTimeout(() => {
                setHighlightId(null)
              }, 3000)
            }

            requestAnimationFrame(() => {
              setIsTargetPositioning(false)
              onTargetReached?.()
            })
          })
        })
      } catch (error) {
        console.error('Failed to load message context:', error)
        setIsTargetPositioning(false)
        loadMessages(true)
        onTargetReached?.()
      } finally {
        setLoading(false)
      }
    },
    [onTargetReached],
  )

  useEffect(() => {
    if (targetMessageId) {
      loadMessageContext(targetMessageId)
    } else {
      loadMessages(true)
    }
  }, [session.session_id, targetMessageId])

  useEffect(() => {
    if (!loading && containerRef.current && !loadingMore && !targetMessageId) {
      containerRef.current.scrollTop = containerRef.current.scrollHeight
    }
  }, [loading, session.session_id])

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const target = e.target as HTMLDivElement
    const isNearBottom = target.scrollHeight - target.scrollTop - target.clientHeight < 200
    setShowScrollBottom(!isNearBottom)

    if (
      !loadError &&
      shouldAutoLoadMoreOnScroll({
        hasMore,
        loadingMore,
        scrollTop: target.scrollTop,
        isTargetPositioning,
      })
    ) {
      const { nextPage } = getHistoryRequestPage({ currentPage: page, reset: false })
      loadMessages(false, nextPage)
    }
  }

  const scrollToBottom = () => {
    if (containerRef.current) {
      containerRef.current.scrollTo({
        top: containerRef.current.scrollHeight,
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      })
    }
  }

  const displayName = session.display_name || session.session_id

  const goToMessage = (id: number) => {
    const element = document.getElementById(`msg-${id}`)
    if (!element) return
    indexDialog.current?.close()
    element.scrollIntoView({ block: 'center', behavior: 'auto' })
    element.focus({ preventScroll: true })
    setHighlightId(id)
    if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current)
    highlightTimerRef.current = window.setTimeout(() => setHighlightId(null), 2400)
  }

  const indexMessages = messages.filter(
    (message) => !message.is_sender && message.msg_type === MSG_TYPES.TEXT && message.content?.trim(),
  )

  const loadEarlier = () => {
    const { nextPage } = getHistoryRequestPage({ currentPage: page, reset: false })
    void loadMessages(false, nextPage)
  }

  const indexBody = (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <dl className="grid shrink-0 grid-cols-2 gap-2 border-b border-slate-200/80 p-4">
        <div className="rounded-xl bg-slate-50 p-2.5">
          <dt className="text-[11px] font-medium text-slate-400">会话类型</dt>
          <dd className="mt-0.5 text-[13px] font-semibold text-slate-800">
            {session.is_chatroom ? '群聊' : '客户私聊'}
          </dd>
        </div>
        <div className="rounded-xl bg-slate-50 p-2.5">
          <dt className="text-[11px] font-medium text-slate-400">消息总数</dt>
          <dd className="tnum mt-0.5 text-[13px] font-semibold text-slate-800">
            {session.message_count} 条
          </dd>
        </div>
        {session.last_time && (
          <div className="col-span-2 rounded-xl bg-slate-50 p-2.5">
            <dt className="text-[11px] font-medium text-slate-400">最后联系时间</dt>
            <dd className="tnum mt-0.5 text-[12.5px] font-medium text-slate-700">
              {formatDateTime(session.last_time)}
            </dd>
          </div>
        )}
      </dl>

      <div className="flex shrink-0 items-center justify-between px-4 pb-2 pt-3.5">
        <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-slate-700">
          <MessageSquareText size={13} className="text-cobalt-600" aria-hidden />
          <h3>客户原话速览</h3>
        </div>
        <span className="tnum text-[11px] text-slate-400">{indexMessages.length} 条</span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        {loading ? (
          <p className="px-2 py-4 text-[12.5px] text-slate-400">正在加载会话索引...</p>
        ) : !indexMessages.length ? (
          <p className="px-2 py-4 text-[12.5px] text-slate-400">当前已加载记录中暂无客户文字消息。</p>
        ) : (
          <ol className="space-y-1.5">
            {indexMessages.map((message) => {
              const active = highlightId === message.id
              return (
                <li key={message.id}>
                  <button
                    type="button"
                    aria-current={active || undefined}
                    onClick={() => goToMessage(message.id)}
                    className={cn(
                      'w-full rounded-xl border px-3 py-2 text-left transition-all',
                      active
                        ? 'border-cobalt-200 bg-cobalt-50/90 text-cobalt-900'
                        : 'border-transparent bg-slate-50/80 text-slate-700 hover:border-slate-200 hover:bg-white',
                    )}
                  >
                    <time className="tnum block text-[11px] font-medium text-slate-400">
                      {formatTime(message.timestamp)}
                    </time>
                    <span className="mt-0.5 line-clamp-2 block text-[12.5px] leading-snug">
                      {message.content}
                    </span>
                  </button>
                </li>
              )
            })}
          </ol>
        )}
      </div>
    </div>
  )

  return (
    <div className="flex h-full min-h-0 flex-1 overflow-hidden">
      {/* Main Message Thread */}
      <section className="relative flex min-w-0 flex-1 flex-col bg-[#f7f9fc]" aria-label="原始会话">
        <header className="flex h-[60px] shrink-0 items-center justify-between gap-3 border-b border-slate-200/80 bg-white px-4 sm:px-5">
          <div className="flex min-w-0 items-center gap-3">
            {onBack && (
              <button
                type="button"
                onClick={onBack}
                className="sf-icon-btn min-[901px]:hidden"
                aria-label="返回会话列表"
              >
                <ChevronLeft size={18} aria-hidden />
              </button>
            )}

            <AvatarBadge name={displayName} size="md">
              {session.is_chatroom ? <Users size={15} aria-hidden /> : undefined}
            </AvatarBadge>

            <div className="min-w-0">
              <h2
                title={displayName}
                className="truncate text-[14.5px] font-semibold tracking-[-0.01em] text-slate-900"
              >
                {displayName}
              </h2>
              <p className="tnum mt-0.5 flex items-center gap-2 text-[12px] text-slate-500">
                <span>{conversationType}</span>
                <span className="text-slate-300">/</span>
                <span>{session.message_count} 条消息</span>
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {onImport && <button type="button" className="sf-icon-btn h-11 w-11 min-[901px]:hidden" onClick={onImport}
              aria-label="导入聊天记录" title="导入聊天记录"><Upload size={17} aria-hidden /></button>}
            <button type="button" className="sf-btn-secondary h-8 px-2.5 text-[12.5px] xl:hidden"
              aria-label="会话索引"
              aria-haspopup="dialog" aria-controls="reader-index-dialog"
              onClick={() => indexDialog.current?.showModal()}>
              <List size={14} aria-hidden />
              <span className="hidden sm:inline">会话索引</span>
            </button>
            {onDelete && <button type="button" className="sf-icon-btn h-11 w-11 hover:text-rose-700"
              aria-label="删除会话" title="删除会话" onClick={onDelete}>
              <Trash2 size={17} aria-hidden />
            </button>}
          </div>
        </header>

        {/* Scrollable Message Stream */}
        <div
          ref={containerRef}
          onScroll={handleScroll}
          aria-busy={loading}
          className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-7"
        >
          {loadingMore && (
            <div className="mb-4 flex justify-center" role="status">
              <span className="rounded-full border border-slate-200 bg-white px-3 py-1 text-[12px] text-slate-500 shadow-card">
                正在加载更早的消息...
              </span>
            </div>
          )}

          {hasMore && !loadingMore && !loading && loadError !== 'initial' && (
            <div className="mb-5 flex flex-col items-center gap-1.5">
              {loadError === 'more' && (
                <p role="alert" className="text-[12px] text-rose-600">
                  更早的消息加载失败
                </p>
              )}
              <button type="button" onClick={loadEarlier} className="sf-btn-secondary h-8 rounded-full px-3.5 text-[12px]">
                <ChevronUp size={14} aria-hidden />
                <span>{loadError === 'more' ? '重试加载' : '加载更早消息'}</span>
              </button>
            </div>
          )}

          {loading ? (
            <div className="mx-auto max-w-3xl space-y-5 py-6" role="status">
              <p className="text-center text-[12.5px] text-slate-400">正在加载会话记录...</p>
              <div className="space-y-4" aria-hidden="true">
                <div className="flex gap-3">
                  <div className="h-8 w-8 animate-pulse rounded-lg bg-slate-200" />
                  <div className="h-14 w-64 animate-pulse rounded-2xl bg-white" />
                </div>
                <div className="flex justify-end gap-3">
                  <div className="h-12 w-56 animate-pulse rounded-2xl bg-cobalt-100" />
                  <div className="h-8 w-8 animate-pulse rounded-lg bg-slate-200" />
                </div>
                <div className="flex gap-3">
                  <div className="h-8 w-8 animate-pulse rounded-lg bg-slate-200" />
                  <div className="h-20 w-72 animate-pulse rounded-2xl bg-white" />
                </div>
              </div>
            </div>
          ) : loadError === 'initial' ? (
            <div role="alert" className="py-10">
              <EmptyPanel icon={AlertCircle} title="消息加载失败" description="无法读取这段会话的记录，请重试。">
                <button type="button" className="sf-btn-secondary" onClick={() => void loadMessages(true)}>
                  重新加载
                </button>
              </EmptyPanel>
            </div>
          ) : messages.length === 0 ? (
            <EmptyPanel icon={MessageSquareText} title="这段会话里还没有消息" />
          ) : (
            <div className="mx-auto max-w-3xl space-y-4 pb-6">
              {messages.map((message, index) => (
                <MessageBubble
                  key={message.id}
                  message={message}
                  displayName={displayName}
                  isPrivateImport={corpus === 'weflow' && !session.is_chatroom}
                  showDate={index === 0 || shouldShowDate(messages[index - 1], message)}
                  isHighlighted={highlightId === message.id}
                />
              ))}
            </div>
          )}
        </div>

        {showScrollBottom && (
          <button
            type="button"
            onClick={scrollToBottom}
            aria-label="回到最新消息"
            className="absolute bottom-5 right-6 z-20 inline-flex h-9 items-center gap-1.5 rounded-full border border-slate-200 bg-white/95 px-3.5 text-[12.5px] font-medium text-slate-700 shadow-float backdrop-blur transition-all hover:border-cobalt-200 hover:text-cobalt-700 active:scale-95"
          >
            <ArrowDown size={14} aria-hidden />
            <span>回到底部</span>
          </button>
        )}
      </section>

      {/* Right Context Inspector Panel (Desktop ≥1280px) */}
      <aside
        aria-label="会话索引"
        className="hidden h-full w-[292px] shrink-0 flex-col border-l border-slate-200/80 bg-white xl:flex"
      >
        <div className="flex h-[60px] shrink-0 items-center gap-2 border-b border-slate-200/80 px-4">
          <List size={15} className="text-cobalt-600" aria-hidden />
          <h2 className="text-[14px] font-semibold text-slate-900">会话索引</h2>
        </div>
        {indexBody}
      </aside>

      {/* Inspector Modal Dialog for Compact Viewports (<1280px) */}
      <dialog
        ref={indexDialog}
        id="reader-index-dialog"
        aria-labelledby="reader-index-dialog-title"
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close()
        }}
        className="m-auto h-[80dvh] w-[calc(100%-32px)] max-w-[400px] overflow-hidden rounded-2xl border border-slate-200 bg-white p-0 text-slate-900 shadow-modal"
      >
        <div className="flex h-full flex-col">
          <div className="flex h-14 shrink-0 items-center justify-between border-b border-slate-200/80 px-4">
            <h2 id="reader-index-dialog-title" className="text-[15px] font-semibold text-slate-900">
              会话索引
            </h2>
            <button
              type="button"
              className="sf-icon-btn"
              aria-label="关闭会话索引"
              onClick={() => indexDialog.current?.close()}
            >
              <X size={17} aria-hidden />
            </button>
          </div>
          {indexBody}
        </div>
      </dialog>
    </div>
  )
}

function shouldShowDate(prev: Message, current: Message): boolean {
  if (!prev) return true
  const prevDate = new Date(prev.timestamp * 1000).toDateString()
  const currentDate = new Date(current.timestamp * 1000).toDateString()
  return prevDate !== currentDate
}

function MessageBubble({
  message,
  displayName,
  isPrivateImport,
  showDate,
  isHighlighted,
}: {
  message: Message
  displayName: string
  isPrivateImport: boolean
  showDate: boolean
  isHighlighted?: boolean
}) {
  const isText = message.msg_type === MSG_TYPES.TEXT
  const isOwn = message.is_sender
  const providedName = message.sender_name?.trim()
  const isGeneric = !providedName || providedName === message.sender_wxid
  const senderName = message.msg_type === 10000 ? '系统'
    : !isGeneric ? providedName
    : isPrivateImport && !isOwn ? displayName
    : message.sender_wxid && message.sender_wxid !== 'self' ? message.sender_wxid
    : isOwn ? '我' : '未知'

  return (
    <>
      {showDate && (
        <div className="flex justify-center py-2">
          <span className="tnum rounded-full border border-slate-200/80 bg-white px-3 py-0.5 text-[11.5px] font-medium text-slate-500">
            {formatDateTime(message.timestamp).split(' ')[0]}
          </span>
        </div>
      )}

      <div
        id={`msg-${message.id}`}
        tabIndex={-1}
        className={cn(
          'flex items-start gap-2.5 rounded-2xl p-1 transition-all focus:outline-none',
          isOwn && 'flex-row-reverse',
          isHighlighted && 'animate-msg-pulse bg-cobalt-50/80 ring-2 ring-cobalt-500/70',
        )}
      >
        <AvatarBadge
          name={senderName}
          size="sm"
          className={cn(
            'mt-0.5',
            isOwn && 'bg-cobalt-600 text-white ring-cobalt-700',
          )}
        />

        <div className={cn('flex max-w-[min(78%,560px)] flex-col', isOwn ? 'items-end' : 'items-start')}>
          <div className={cn('mb-1 flex items-center gap-2 px-0.5 text-[11.5px]', isOwn && 'flex-row-reverse')}>
            <strong className="break-all font-medium text-slate-600">{senderName}</strong>
            <time className="tnum text-slate-400">{formatTime(message.timestamp)}</time>
          </div>

          <div
            className={cn(
              'rounded-2xl px-3.5 py-2.5 text-[13.5px] leading-[1.6]',
              isOwn
                ? 'rounded-tr-sm bg-cobalt-600 text-white shadow-sm'
                : 'rounded-tl-sm border border-slate-200/90 bg-white text-slate-800 shadow-card',
            )}
          >
            {isText ? (
              <p className="whitespace-pre-wrap break-words">{message.content}</p>
            ) : message.msg_type === MSG_TYPES.VOICE ? (
              <div className="space-y-1.5">
                {message.voice_path ? <VoicePlayer message={message} isOwn={isOwn} /> : !message.voice_transcript && (
                  <p className={cn('text-xs', isOwn ? 'text-cobalt-100' : 'text-slate-600')}>
                    语音 · 暂无音频或转写
                  </p>
                )}
                {message.voice_transcript && <div>
                  <p className={cn('text-xs font-medium', isOwn ? 'text-cobalt-100' : 'text-slate-600')}>语音转写</p>
                  <p className="mt-0.5 whitespace-pre-wrap break-words">{message.voice_transcript}</p>
                </div>}
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={cn(
                    'rounded-md px-2 py-0.5 text-[11px] font-semibold',
                    isOwn ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600',
                  )}
                >
                  {getMsgTypeLabel(message.msg_type)}
                </span>
                <span className={cn('truncate text-[12px]', isOwn ? 'text-cobalt-100' : 'text-slate-500')}>
                  {message.content?.slice(0, 50) || '不支持的消息类型'}
                </span>
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  )
}

function VoicePlayer({ message, isOwn }: { message: Message; isOwn: boolean }) {
  const [isPlaying, setIsPlaying] = useState(false)
  const audioRef = useRef<HTMLAudioElement | null>(null)

  const duration = useMemo(() => {
    if (!message.content) return 0
    const match = message.content.match(/voicelength\s*=\s*"(\d+)"/i)
    if (match && match[1]) {
      return Math.ceil(parseInt(match[1], 10) / 1000)
    }
    return 0
  }, [message.content])

  const togglePlay = () => {
    if (!message.voice_path) return

    if (!audioRef.current) {
      const filename = message.voice_path.split('/').pop()
      audioRef.current = new Audio(`/api/chats/voice/${filename}`)
      audioRef.current.onended = () => setIsPlaying(false)
      audioRef.current.onerror = () => {
        console.error('Failed to load audio')
        setIsPlaying(false)
      }
    }

    if (audioRef.current) {
      if (isPlaying) {
        audioRef.current.pause()
        audioRef.current.currentTime = 0
        setIsPlaying(false)
      } else {
        audioRef.current.play().catch((e) => {
          console.error('Play error:', e)
          setIsPlaying(false)
        })
        setIsPlaying(true)
      }
    }
  }

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause()
        audioRef.current.src = ''
        audioRef.current = null
      }
    }
  }, [])

  return (
    <button
      type="button"
      disabled={!message.voice_path}
      onClick={togglePlay}
      aria-label={message.voice_path ? (isPlaying ? '停止播放语音' : '播放语音') : '语音文件未找到'}
      className={cn(
        'inline-flex items-center gap-2.5 rounded-xl px-1 py-0.5 text-left transition-opacity disabled:opacity-60',
        isOwn ? 'text-white' : 'text-slate-800',
      )}
    >
      <span
        aria-hidden
        className={cn(
          'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full',
          isOwn ? 'bg-white/20 text-white' : 'bg-cobalt-50 text-cobalt-600',
        )}
      >
        {isPlaying ? (
          <Square size={10} fill="currentColor" />
        ) : (
          <Play size={11} fill="currentColor" className="ml-0.5" />
        )}
      </span>

      <span className="flex h-4 items-center gap-[3px]" aria-hidden>
        {[6, 13, 8, 16, 10, 14, 8, 12]
          .slice(0, Math.min(8, Math.max(3, Math.ceil(duration / 2 + 1))))
          .map((h, i) => (
            <span
              key={i}
              className={cn(
                'w-[2.5px] rounded-full transition-all',
                isOwn ? 'bg-white/80' : 'bg-cobalt-500/80',
                isPlaying && 'animate-wave-bar',
              )}
              style={{
                height: `${h}px`,
                animationDelay: `${i * 0.1}s`,
              }}
            />
          ))}
      </span>

      <span className="tnum text-[12px] font-medium">{duration}&quot;</span>

    </button>
  )
}
