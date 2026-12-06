import { useState, useRef, useEffect } from 'react'
import {
  Tag,
  Truck,
  RotateCcw,
  MessageCircle,
  Send,
  Sparkles,
  Database,
  ArrowUpRight,
  ExternalLink,
  Pencil,
  RefreshCw,
  ThumbsDown,
  Loader2,
  Trash2,
} from 'lucide-react'
import { PageHeader } from './WorkspaceUI'
import { useToast } from '../contexts/ToastContext'
import api from '../api'
import ConfirmDialog from './ConfirmDialog'
import { cn } from '../utils'

interface AIChatProps {
  sessionId?: string
  onClose: () => void
  onJumpToMessage?: (sessionId: string, messageId?: number) => void
}

interface Message {
  role: 'user' | 'assistant'
  content: string
  sources?: Array<{
    id: number
    type?: string
    session_id: string
    summary: string
    similarity: number
    source_ids?: number[]
  }>
  timestamp: number
}

const SUGGESTED_PROMPTS = [
  { title: '价格优惠', prompt: '这件现在有什么优惠？', icon: Tag },
  { title: '价格异议', prompt: '客户说太贵了怎么回复？', icon: MessageCircle },
  { title: '物流时效', prompt: '这款什么时候发货？', icon: Truck },
  { title: '售后退换', prompt: '客户要退货怎么处理？', icon: RotateCcw },
]

export default function AIChat({ sessionId, onClose, onJumpToMessage }: AIChatProps) {
  const [messages, setMessages] = useState<Message[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const questionRef = useRef<HTMLInputElement>(null)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const { showToast } = useToast()

  const [confirmConfig, setConfirmConfig] = useState<{
    isOpen: boolean
    title: string
    message: string
    onConfirm: () => void
  }>({
    isOpen: false,
    title: '',
    message: '',
    onConfirm: () => {},
  })

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ block: 'end' })
  }, [messages])

  const buildHeaders = () => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    const token = localStorage.getItem('access_token')
    if (token) headers.Authorization = `Bearer ${token}`
    return headers
  }

  const streamAnswer = async (payload: Record<string, unknown>, failText: string) => {
    try {
      const response = await fetch('/api/knowledge/ask/stream', {
        method: 'POST',
        headers: buildHeaders(),
        body: JSON.stringify(payload),
      })

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`)
      }

      const reader = response.body?.getReader()
      const decoder = new TextDecoder()
      if (!reader) throw new Error('No readable stream')

      let buffer = ''
      while (true) {
        const { done, value } = await reader.read()
        if (done) break

        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() || ''

        for (const line of lines) {
          const trimmed = line.trim()
          if (!trimmed.startsWith('data: ')) continue
          const data = trimmed.slice(6)
          if (data === '[DONE]') break

          try {
            const parsed = JSON.parse(data)
            if (parsed.type === 'sources') {
              setMessages((prev) => {
                const updated = [...prev]
                const last = updated[updated.length - 1]
                if (last?.role === 'assistant') {
                  updated[updated.length - 1] = { ...last, sources: parsed.sources }
                }
                return updated
              })
            } else if (parsed.type === 'content') {
              setMessages((prev) => {
                const updated = [...prev]
                const last = updated[updated.length - 1]
                if (last?.role === 'assistant') {
                  updated[updated.length - 1] = { ...last, content: last.content + parsed.content }
                }
                return updated
              })
            } else if (parsed.type === 'error') {
              setMessages((prev) => {
                const updated = [...prev]
                const last = updated[updated.length - 1]
                if (last?.role === 'assistant') {
                  updated[updated.length - 1] = { ...last, content: parsed.content }
                }
                return updated
              })
            }
          } catch {
            // ignore malformed SSE chunk
          }
        }
      }
    } catch (error) {
      console.error('AI stream request failed:', error)
      setMessages((prev) => {
        const updated = [...prev]
        const last = updated[updated.length - 1]
        if (last?.role === 'assistant') {
          updated[updated.length - 1] = { ...last, content: failText }
        }
        return updated
      })
    } finally {
      setLoading(false)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!input.trim() || loading) return

    const question = input.trim()
    setMessages((prev) => [
      ...prev,
      { role: 'user', content: question, timestamp: Date.now() / 1000 },
      { role: 'assistant', content: '', timestamp: Date.now() / 1000 },
    ])
    setInput('')
    setLoading(true)

    await streamAnswer(
      { question, session_id: sessionId || null, top_k: 3 },
      '请求失败，请检查后端服务是否运行。',
    )
  }

  const handleRefine = async (originalContent: string, feedback: string) => {
    if (loading) return
    setLoading(true)

    const originalQuestion =
      [...messages]
        .reverse()
        .find((m) => m.role === 'user' && !m.content.startsWith('[优化反馈]'))?.content || ''

    setMessages((prev) => [
      ...prev,
      { role: 'user', content: `[优化反馈] ${feedback}`, timestamp: Date.now() / 1000 },
      { role: 'assistant', content: '', timestamp: Date.now() / 1000 },
    ])

    const refineQuestion = `用户对你上一次回答不满意，请根据反馈重新回答。

上一次回答：
${originalContent}

用户反馈：
${feedback}

请根据反馈改进回答，仍然只使用数据源中的信息。`

    await streamAnswer(
      {
        question: refineQuestion,
        session_id: sessionId || null,
        top_k: 5,
        original_question: originalQuestion,
      },
      '重新生成失败，请重试。',
    )
  }

  const openBuildKnowledgeDialog = () => {
    setConfirmConfig({
      isOpen: true,
      title: '从标注数据构建知识库',
      message: '确定要将已审核的人工标注数据向量化并重建知识库吗？',
      onConfirm: async () => {
        setConfirmConfig((prev) => ({ ...prev, isOpen: false }))
        try {
          const response = await api.post('/knowledge/build-from-labeled', null, {
            params: { clear_existing: true },
          })
          showToast(response.data.message || '已开始构建知识库', 'success')
        } catch (error: any) {
          showToast('构建失败：' + (error.response?.data?.detail || error.message), 'error')
        }
      },
    })
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-[#f8fafd]">
      <PageHeader
        icon={Sparkles}
        title="AI 问答"
        description={
          sessionId
            ? '已关联当前会话上下文，可直接追问或检索相似话术'
            : '基于团队真实成交会话与知识库，提供流式话术建议与引用溯源'
        }
        badge={
          sessionId ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 ring-1 ring-inset ring-emerald-200/80">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden />
              已关联会话
            </span>
          ) : undefined
        }
        actions={
          <>
            {messages.length > 0 && (
              <button
                type="button"
                onClick={() => setMessages([])}
                disabled={loading}
                className="sf-btn-ghost text-slate-500"
              >
                <Trash2 size={14} aria-hidden />
                清空对话
              </button>
            )}
            <button type="button" onClick={openBuildKnowledgeDialog} className="sf-btn-secondary">
              <Database size={14} aria-hidden />
              <span>构建知识库</span>
            </button>
          </>
        }
        onBack={onClose}
      />

      {/* Conversation Stage */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6">
        {messages.length === 0 ? (
          <div className="mx-auto flex max-w-2xl flex-col items-center justify-center py-8 sm:py-14">
            <span className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-cobalt-600 text-white shadow-float">
              <Sparkles size={22} aria-hidden />
            </span>
            <h2 className="mt-4 text-center text-[22px] font-semibold tracking-[-0.02em] text-slate-900">
              你想了解哪个销售场景？
            </h2>
            <p className="mt-1.5 text-center text-[13.5px] text-slate-500">
              输入客户原话或业务问题，回答会附带真实历史会话引用，点击即可跳回原处。
            </p>

            <div className="mt-8 grid w-full grid-cols-1 gap-3 sm:grid-cols-2">
              {SUGGESTED_PROMPTS.map(({ title, prompt, icon: Icon }) => (
                <button
                  type="button"
                  key={title}
                  onClick={() => {
                    setInput(prompt)
                    questionRef.current?.focus()
                  }}
                  className="group flex items-start gap-3 rounded-2xl border border-slate-200/85 bg-white p-4 text-left shadow-card transition-all hover:border-cobalt-300 hover:shadow-float"
                >
                  <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-cobalt-50 text-cobalt-600 transition-colors group-hover:bg-cobalt-600 group-hover:text-white">
                    <Icon size={17} aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <strong className="block text-[13.5px] font-semibold text-slate-900">
                      {title}
                    </strong>
                    <small className="mt-0.5 block text-[12.5px] text-slate-500">{prompt}</small>
                  </span>
                  <ArrowUpRight
                    size={15}
                    className="mt-0.5 shrink-0 text-slate-300 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-cobalt-600"
                    aria-hidden
                  />
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div
            className="mx-auto max-w-3xl space-y-5 pb-4"
            role="log"
            aria-label="问答记录"
            aria-relevant="additions"
          >
            {messages.map((message, index) => (
              <ChatMessage
                key={index}
                message={message}
                isStreaming={loading && index === messages.length - 1 && message.role === 'assistant'}
                onJumpToMessage={onJumpToMessage}
                onRefine={handleRefine}
              />
            ))}
            <div ref={messagesEndRef} />
          </div>
        )}
      </div>

      {/* Floating Composer Dock */}
      <div className="shrink-0 border-t border-slate-200/80 bg-white px-4 py-3.5 sm:px-6">
        <form onSubmit={handleSubmit} className="mx-auto max-w-3xl">
          <label htmlFor="sales-question" className="sr-only">
            销售问题
          </label>
          <div className="flex items-center gap-2 rounded-2xl border border-slate-200 bg-slate-50/70 p-1.5 pl-4 transition-all focus-within:border-cobalt-600 focus-within:bg-white focus-within:ring-2 focus-within:ring-cobalt-600/15">
            <input
              id="sales-question"
              name="question"
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              ref={questionRef}
              placeholder="输入客户的问题，或想查询的高转化回复话术..."
              disabled={loading}
              className="h-9 flex-1 bg-transparent text-[14px] text-slate-900 placeholder:text-slate-400 focus:outline-none disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={!input.trim() || loading}
              className="sf-btn-primary h-9 rounded-xl px-4"
            >
              {loading ? (
                <Loader2 size={15} className="animate-spin" aria-hidden />
              ) : (
                <Send size={14} aria-hidden />
              )}
              <span>{loading ? '思考中' : '发送'}</span>
            </button>
          </div>
        </form>
      </div>

      <ConfirmDialog
        isOpen={confirmConfig.isOpen}
        title={confirmConfig.title}
        confirmText="确认构建"
        message={confirmConfig.message}
        onConfirm={confirmConfig.onConfirm}
        onCancel={() => setConfirmConfig((prev) => ({ ...prev, isOpen: false }))}
      />
    </div>
  )
}

function ChatMessage({
  message,
  isStreaming = false,
  onJumpToMessage,
  onRefine,
}: {
  message: Message
  isStreaming?: boolean
  onJumpToMessage?: (sessionId: string, messageId?: number) => void
  onRefine?: (originalContent: string, feedback: string) => void
}) {
  const isUser = message.role === 'user'
  const [showFeedback, setShowFeedback] = useState(false)
  const [feedbackText, setFeedbackText] = useState('')

  if (isUser) {
    return (
      <div className="flex justify-end">
        <div className="max-w-[82%] rounded-2xl rounded-tr-sm bg-cobalt-600 px-4 py-2.5 text-[14px] leading-relaxed text-white shadow-sm">
          <p className="whitespace-pre-wrap break-words">{message.content}</p>
        </div>
      </div>
    )
  }

  return (
    <article className="rounded-2xl border border-slate-200/85 bg-white p-5 shadow-card">
      <header className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-cobalt-50 text-cobalt-600 ring-1 ring-inset ring-cobalt-200/70">
            <Sparkles size={14} aria-hidden />
          </span>
          <strong className="text-[13.5px] font-semibold text-slate-900">AI 助手建议</strong>
          {isStreaming && (
            <span className="inline-flex items-center gap-1 rounded-full bg-cobalt-50 px-2 py-0.5 text-[11px] font-medium text-cobalt-600">
              <Loader2 size={10} className="animate-spin" aria-hidden />
              生成中
            </span>
          )}
        </div>

        {!isStreaming && onRefine && (
          <button
            type="button"
            onClick={() => setShowFeedback(!showFeedback)}
            aria-label="指出这段回答的问题"
            aria-expanded={showFeedback}
            className={cn(
              'inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[12px] font-medium transition-colors',
              showFeedback
                ? 'bg-amber-50 text-amber-700'
                : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800',
            )}
          >
            <Pencil size={12} aria-hidden />
            <span>优化回答</span>
          </button>
        )}
      </header>

      <div className="whitespace-pre-wrap break-words text-[14px] leading-[1.7] text-slate-800">
        {isStreaming && !message.content ? (
          <span className="text-slate-400">正在检索知识库与历史高转化会话...</span>
        ) : (
          message.content
        )}
      </div>

      {/* Refine Feedback Drawer */}
      {showFeedback && (
        <div className="mt-4 rounded-xl border border-amber-200/90 bg-amber-50/50 p-3.5 animate-fade-in">
          <p className="mb-2 flex items-center gap-1.5 text-[12px] font-medium text-amber-800">
            <ThumbsDown size={12} aria-hidden />
            说明需要改进的地方，AI 将基于知识库重新生成
          </p>
          <textarea
            aria-label="回答反馈"
            value={feedbackText}
            onChange={(e) => setFeedbackText(e.target.value)}
            placeholder="例如：回答太笼统，需要给出具体可直接发给客户的话术示例..."
            rows={2}
            autoFocus
            className="sf-textarea bg-white text-[13px]"
          />
          <div className="mt-2.5 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setShowFeedback(false)
                setFeedbackText('')
              }}
              className="sf-btn-secondary h-8 px-3 text-[12.5px]"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => {
                if (feedbackText.trim() && onRefine) {
                  onRefine(message.content, feedbackText.trim())
                  setShowFeedback(false)
                  setFeedbackText('')
                }
              }}
              disabled={!feedbackText.trim()}
              className="sf-btn-primary h-8 px-3 text-[12.5px]"
            >
              <RefreshCw size={12} aria-hidden />
              重新生成
            </button>
          </div>
        </div>
      )}

      {/* Citations Strip */}
      {message.sources && message.sources.length > 0 && (
        <div className="mt-4 border-t border-slate-100 pt-3.5">
          <p className="mb-2 text-[11.5px] font-semibold text-slate-400">参考历史会话来源</p>
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {message.sources.map((source, index) => {
              const inner = (
                <>
                  <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-slate-700 group-hover:text-cobalt-700">
                    {source.summary?.slice(0, 60) || source.session_id}
                  </span>
                  <span className="tnum shrink-0 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                    {(source.similarity * 100).toFixed(0)}%
                  </span>
                </>
              )
              return (
                <li key={index}>
                  {onJumpToMessage && source.session_id ? (
                    <button
                      type="button"
                      onClick={() => onJumpToMessage(source.session_id, source.source_ids?.[0])}
                      className="group flex w-full items-center gap-2 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2 text-left transition-colors hover:border-cobalt-200 hover:bg-cobalt-50/50"
                    >
                      <ExternalLink
                        size={12}
                        className="shrink-0 text-slate-400 group-hover:text-cobalt-600"
                        aria-hidden
                      />
                      {inner}
                    </button>
                  ) : (
                    <div className="flex items-center gap-2 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2">
                      {inner}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </article>
  )
}
