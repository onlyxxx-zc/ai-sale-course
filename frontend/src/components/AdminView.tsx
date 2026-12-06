import { useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Database,
  Eye,
  EyeOff,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Settings,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from 'lucide-react'
import { EmptyPanel, MetricTile, PageHeader } from './WorkspaceUI'
import ConfirmDialog from './ConfirmDialog'
import { cn, formatDateTime } from '../utils'
import { useToast } from '../contexts/ToastContext'
import {
  approveStaging,
  batchActionStaging,
  buildKnowledgeFromLabeled,
  cleanOldData,
  getAdminStats,
  getStagingConversations,
  getStagingDetail,
  preprocessSessions,
  rejectStaging,
  updateStaging,
  type AdminStats,
  type StagingConversation,
} from '../api'

interface AdminViewProps {
  onClose: () => void
}

type EditableTurn = {
  role: 'user' | 'assistant' | 'system'
  content: string
  sender_name?: string
  msg_id?: number
  timestamp?: number
}

const CATEGORY_OPTIONS = [
  { id: 'sales', name: '推荐促成' },
  { id: 'course', name: '商品咨询' },
  { id: 'objection', name: '异议处理' },
  { id: 'closing', name: '催付成交' },
  { id: 'followup', name: '售后跟进' },
  { id: 'qa', name: '使用问答' },
  { id: 'knowledge', name: '商品说明' },
]

const STATUS_TABS: Array<{ id: 'pending' | 'approved' | 'rejected' | 'all'; label: string }> = [
  { id: 'pending', label: '待审核' },
  { id: 'approved', label: '已通过' },
  { id: 'rejected', label: '已拒绝' },
  { id: 'all', label: '全部' },
]

export default function AdminView({ onClose }: AdminViewProps) {
  const { showSuccess, showError } = useToast()
  const [searchParams, setSearchParams] = useSearchParams()
  const source = searchParams.get('source') === 'weflow' ? 'weflow' : undefined
  const requestVersion = useRef(0)
  const [stats, setStats] = useState<AdminStats | null>(null)
  const [conversations, setConversations] = useState<StagingConversation[]>([])
  const [loading, setLoading] = useState(false)
  const [preprocessing, setPreprocessing] = useState(false)
  const [syncingKb, setSyncingKb] = useState(false)
  const [selectedStatus, setSelectedStatus] = useState<'pending' | 'approved' | 'rejected' | 'all'>('pending')
  const [selectedConversations, setSelectedConversations] = useState<Set<number>>(new Set())
  const [currentPage, setCurrentPage] = useState(1)
  const [totalPages, setTotalPages] = useState(1)
  const [totalItems, setTotalItems] = useState(0)
  const [selectedDetail, setSelectedDetail] = useState<number | null>(null)
  const [showOriginal, setShowOriginal] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [queueLoadFailed, setQueueLoadFailed] = useState(false)
  const [cleanConfirmOpen, setCleanConfirmOpen] = useState(false)
  const [syncKbConfirmOpen, setSyncKbConfirmOpen] = useState(false)
  const [processAllProgress, setProcessAllProgress] = useState<{ current: number; total: number } | null>(null)

  const loadStats = useCallback(async () => {
    setError(null)
    try {
      const data = await getAdminStats()
      if (!data.sessions) data.sessions = { total: 0, processed: 0, unprocessed: 0 }
      setStats(data)
    } catch (err: any) {
      setError(err.response?.data?.detail || err.message || '加载统计信息失败，请检查后端服务')
      setStats({
        raw_chats: { total: 0, pending: 0, approved: 0, rejected: 0 },
        sessions: { total: 0, processed: 0, unprocessed: 0 },
        staging_conversations: { total: 0, pending: 0, approved: 0, rejected: 0 },
      })
    }
  }, [])

  const loadConversations = useCallback(
    async (page: number = 1) => {
      const version = ++requestVersion.current
      setLoading(true)
      setQueueLoadFailed(false)
      try {
        const pageSize = 20
        const data = await getStagingConversations({
          status: selectedStatus,
          source,
          page,
          page_size: pageSize,
        })
        if (requestVersion.current !== version) return
        setConversations(data.items)
        setCurrentPage(page)
        setTotalItems(data.total)
        setTotalPages(Math.ceil(data.total / pageSize))
      } catch {
        if (requestVersion.current === version) setQueueLoadFailed(true)
      } finally {
        if (requestVersion.current === version) setLoading(false)
      }
    },
    [selectedStatus, source],
  )

  useEffect(() => {
    void loadStats()
  }, [loadStats])

  useEffect(() => {
    setSelectedConversations(new Set())
    setSelectedDetail(null)
    setConversations([])
    void loadConversations(1)
    return () => { requestVersion.current++ }
  }, [loadConversations])

  const executeCleanOldData = async () => {
    setCleanConfirmOpen(false)
    setPreprocessing(true)
    try {
      const result = await cleanOldData()
      showSuccess(result.message)
      await loadStats()
      await loadConversations(1)
    } catch (err: any) {
      showError('清理失败：' + (err.response?.data?.detail || err.message))
    } finally {
      setPreprocessing(false)
    }
  }

  const executeSyncKnowledge = async () => {
    setSyncKbConfirmOpen(false)
    setSyncingKb(true)
    try {
      const res = await buildKnowledgeFromLabeled(true)
      showSuccess(
        res.message || `已将 ${res.stats.total_approved} 条已通过对话同步为 ${res.stats.chunks_created} 条知识库切片`,
        5000,
      )
    } catch (err: any) {
      showError('同步知识库失败：' + (err.response?.data?.detail || err.message))
    } finally {
      setSyncingKb(false)
    }
  }

  const handlePreprocess = async () => {
    setPreprocessing(true)
    setError(null)
    try {
      const result = await preprocessSessions({ window_seconds: 300, limit: 5 })
      await loadStats()
      if (result.processed === 0) {
        showSuccess('所有会话均已处理完毕，当前没有未处理的原始会话。', 5000)
      } else {
        const msg = `本批处理了 ${result.processed} 个会话，创建了 ${result.total_created} 个对话块`
        showSuccess(
          result.has_more
            ? `${msg}。还有 ${result.total - result.processed} 个会话待处理。`
            : `${msg}。所有会话已处理完成！`,
          5000,
        )
      }
      setSelectedStatus('pending')
      await loadConversations(1)
    } catch (err: any) {
      const errorMsg = err.response?.data?.detail || err.message || '预处理失败'
      setError(errorMsg)
      showError('预处理失败：' + errorMsg)
    } finally {
      setPreprocessing(false)
    }
  }

  const handleProcessAll = async () => {
    setPreprocessing(true)
    setError(null)
    const initialTotal = stats?.sessions.unprocessed || 0
    setProcessAllProgress({ current: 0, total: initialTotal })
    try {
      let totalProcessed = 0
      let totalCreated = 0
      let hasMore = true
      while (hasMore) {
        const result = await preprocessSessions({ window_seconds: 300, limit: 5 })
        totalProcessed += result.processed
        totalCreated += result.total_created
        hasMore = result.has_more && result.processed > 0
        setProcessAllProgress({ current: totalProcessed, total: initialTotal })
      }
      await loadStats()
      if (totalProcessed === 0) {
        showSuccess('所有会话均已处理完毕，当前没有未处理的原始会话。', 5000)
      } else {
        showSuccess(`全部处理完成！共处理 ${totalProcessed} 个会话，创建 ${totalCreated} 个对话块`, 5000)
      }
      setSelectedStatus('pending')
      await loadConversations(1)
    } catch (err: any) {
      const errorMsg = err.response?.data?.detail || err.message || '处理失败'
      setError(errorMsg)
      showError('处理失败：' + errorMsg)
      await loadStats()
    } finally {
      setPreprocessing(false)
      setProcessAllProgress(null)
    }
  }

  const handleSaveEdit = async (
    id: number,
    payload: {
      cleaned_text?: string
      conversation_json?: EditableTurn[]
      human_question?: string
      human_answer?: string
      human_category?: string
      human_notes?: string
    },
    approveAfterSave: boolean,
  ) => {
    const res = await updateStaging(id, payload)
    if (approveAfterSave) {
      await approveStaging(id, payload.human_category)
      showSuccess('精修内容已保存并审核通过')
      await loadStats()
      await loadConversations(currentPage)
      return
    }
    if (res.staging) {
      setConversations((prev) => prev.map((c) => (c.id === id ? res.staging! : c)))
    } else {
      await loadConversations(currentPage)
    }
    showSuccess('对话精修已保存（将同步用于知识库与训练导出）')
  }

  const handleApprove = async (id: number, category?: string) => {
    try {
      await approveStaging(id, category)
      await loadStats()
      await loadConversations(currentPage)
      showSuccess('审核通过')
    } catch {
      showError('审核失败')
    }
  }

  const handleReject = async (id: number) => {
    try {
      await rejectStaging(id)
      await loadStats()
      await loadConversations(currentPage)
      showSuccess('已拒绝')
    } catch {
      showError('拒绝失败')
    }
  }

  const handleBatchAction = async (action: 'approve' | 'reject' | 'delete', category?: string) => {
    if (selectedConversations.size === 0) return
    setLoading(true)
    try {
      await batchActionStaging({
        staging_ids: Array.from(selectedConversations),
        action,
        category,
      })
      setSelectedConversations(new Set())
      await loadStats()
      await loadConversations(1)
      showSuccess('批量操作成功')
    } catch {
      showError('批量操作失败')
    } finally {
      setLoading(false)
    }
  }

  const handleToggleSelect = (id: number) => {
    setSelectedConversations((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const sessionPct =
    stats && stats.sessions.total > 0
      ? Math.round((stats.sessions.processed / stats.sessions.total) * 100)
      : 0

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-white">
      <PageHeader
        icon={Settings}
        title="清洗与审核"
        description="检查清洗后的会话、修正内容并审核。通过后即可用于训练数据导出。"
        onBack={onClose}
        actions={
          <>
            <button
              type="button"
              onClick={() => setSyncKbConfirmOpen(true)}
              disabled={syncingKb || preprocessing || !stats?.staging_conversations.approved}
              title="将已审核通过（含人工精修）的对话同步构建为知识库切片"
              className="sf-btn-secondary"
            >
              {syncingKb ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <Database size={14} aria-hidden />
              )}
              <span>同步到知识库</span>
            </button>
            <button
              type="button"
              onClick={() => setCleanConfirmOpen(true)}
              disabled={preprocessing}
              title="清理 2025 年 10 月以前和群聊的旧数据"
              className="sf-btn-secondary text-rose-600 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
            >
              {preprocessing ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <Trash2 size={14} aria-hidden />
              )}
              <span>清理旧数据</span>
            </button>
            <button
              type="button"
              onClick={() => void handlePreprocess()}
              disabled={preprocessing || (stats != null && stats.sessions.unprocessed === 0)}
              title={
                stats?.sessions.unprocessed
                  ? `每次处理 5 个未处理会话（剩余 ${stats.sessions.unprocessed} 个）`
                  : '当前全部原始会话均已处理完毕'
              }
              className="sf-btn-secondary"
            >
              {preprocessing && !processAllProgress ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <RefreshCw size={14} aria-hidden />
              )}
              <span>处理下一批</span>
            </button>
            <button
              type="button"
              onClick={() => void handleProcessAll()}
              disabled={preprocessing || (stats != null && stats.sessions.unprocessed === 0)}
              title={
                stats?.sessions.unprocessed
                  ? `自动分批处理全部 ${stats.sessions.unprocessed} 个未处理会话`
                  : '当前全部原始会话均已处理完毕'
              }
              className="sf-btn-primary"
            >
              {processAllProgress ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <RefreshCw size={14} aria-hidden />
              )}
              <span>
                {stats?.sessions.unprocessed
                  ? `一键处理全部 (${stats.sessions.unprocessed})`
                  : '已全部处理'}
              </span>
            </button>
          </>
        }
      />

      <div className="min-h-0 flex-1 overflow-y-auto bg-subtle/40 px-5 py-5 sm:px-6">
        <div className="mx-auto max-w-6xl space-y-6 pb-8">
          {/* Overview Section */}
          <section className="space-y-4 rounded-2xl border border-slate-200/85 bg-white p-5 shadow-card">
            <div className="flex items-center justify-between">
              <h2 className="text-[14.5px] font-semibold text-slate-900">数据处理总览</h2>
              {stats && (
                <span className="tnum text-[12px] font-medium text-slate-500">
                  会话处理进度 {sessionPct}%
                </span>
              )}
            </div>

            {processAllProgress && (
              <div className="rounded-xl border border-cobalt-200 bg-cobalt-50/60 p-3.5">
                <div className="mb-1.5 flex items-center justify-between text-[12.5px] font-medium text-cobalt-800">
                  <span>正在循环处理全部待处理会话...</span>
                  <span className="tnum">
                    {processAllProgress.current} / {processAllProgress.total}
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-cobalt-100">
                  <div
                    className="h-full rounded-full bg-cobalt-600 transition-all duration-300"
                    style={{
                      width: `${processAllProgress.total > 0 ? (processAllProgress.current / processAllProgress.total) * 100 : 0}%`,
                    }}
                  />
                </div>
              </div>
            )}

            {error ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-[13px] text-rose-700"
              >
                <div className="flex items-center gap-2">
                  <AlertCircle size={15} className="shrink-0" />
                  <span>{error}</span>
                </div>
                <button type="button" onClick={() => void loadStats()} className="sf-btn-secondary h-8 text-[12px]">
                  重试
                </button>
              </div>
            ) : stats ? (
              <>
                <div>
                  <div className="mb-1.5 flex items-center justify-between text-[12.5px] text-slate-500">
                    <span>原始会话切分进度</span>
                    <span className="tnum font-medium text-slate-700">
                      {stats.sessions.processed} / {stats.sessions.total} 个会话
                    </span>
                  </div>
                  <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="h-full rounded-full bg-cobalt-600 transition-all duration-500"
                      style={{ width: `${sessionPct}%` }}
                    />
                  </div>
                  {stats.sessions.unprocessed > 0 && (
                    <p className="mt-1.5 text-[12px] text-amber-700">
                      还有 {stats.sessions.unprocessed} 个会话未处理，可点击右上角「一键处理全部」自动分块。
                    </p>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                  <MetricTile
                    label="总会话"
                    value={stats.sessions.total}
                    sub={`原始消息 ${stats.raw_chats.total.toLocaleString()} 条`}
                  />
                  <MetricTile
                    label="未处理会话"
                    value={stats.sessions.unprocessed}
                    tone="amber"
                    sub="等待分块处理"
                  />
                  <MetricTile
                    label="暂存区总数"
                    value={stats.staging_conversations.total}
                    tone="cobalt"
                    sub={`待审核 ${stats.staging_conversations.pending}`}
                  />
                  <MetricTile
                    label="已通过"
                    value={stats.staging_conversations.approved}
                    tone="emerald"
                    sub="可用于知识库与导出"
                  />
                  <MetricTile
                    label="已拒绝"
                    value={stats.staging_conversations.rejected}
                    tone="rose"
                  />
                </div>
              </>
            ) : (
              <div className="flex items-center gap-2 py-4 text-[13px] text-slate-500" role="status">
                <Loader2 size={15} className="animate-spin text-cobalt-600" />
                <span>正在加载统计数据...</span>
              </div>
            )}
          </section>

          {/* Staging Review Section */}
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <h2 className="text-[15px] font-semibold text-slate-900">暂存区审核队列</h2>
                <select
                  aria-label="审核语料来源"
                  className="sf-select"
                  value={source || 'all'}
                  onChange={(event) => {
                    const next = new URLSearchParams(searchParams)
                    if (event.target.value === 'weflow') next.set('source', 'weflow')
                    else next.delete('source')
                    setSearchParams(next, { replace: true })
                  }}
                >
                  <option value="all">全部来源</option>
                  <option value="weflow">微信导入</option>
                </select>
                <div
                  role="group"
                  aria-label="按审核状态筛选"
                  className="inline-flex items-center rounded-[10px] border border-slate-200/90 bg-white p-0.5"
                >
                  {STATUS_TABS.map((tab) => {
                    const active = selectedStatus === tab.id
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setSelectedStatus(tab.id)}
                        className={cn(
                          'h-8 rounded-lg px-3 text-[12.5px] font-medium transition-all',
                          active
                            ? 'bg-cobalt-600 text-white shadow-sm'
                            : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900',
                        )}
                      >
                        {tab.label}
                      </button>
                    )
                  })}
                </div>
              </div>

              {selectedConversations.size > 0 && (
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-cobalt-200 bg-cobalt-50/70 px-3 py-1.5">
                  <span className="tnum text-[12.5px] font-medium text-cobalt-800">
                    已选 {selectedConversations.size} 项
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleBatchAction('approve')}
                    className="sf-btn-primary h-7 px-2.5 text-[12px]"
                  >
                    <CheckCircle2 size={13} /> 批量通过
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleBatchAction('reject')}
                    className="sf-btn-secondary h-7 border-rose-200 px-2.5 text-[12px] text-rose-600 hover:bg-rose-50"
                  >
                    <XCircle size={13} /> 批量拒绝
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleBatchAction('delete')}
                    className="sf-btn-danger h-7 px-2.5 text-[12px]"
                  >
                    <Trash2 size={13} /> 批量删除
                  </button>
                </div>
              )}
            </div>

            {queueLoadFailed ? (
              <EmptyPanel
                icon={AlertCircle}
                title="无法加载暂存区对话"
                description="请检查后端连接状态后重试。"
                className="rounded-2xl border border-slate-200 bg-white"
              >
                <button
                  type="button"
                  className="sf-btn-secondary"
                  onClick={() => void loadConversations(currentPage)}
                >
                  重新加载
                </button>
              </EmptyPanel>
            ) : conversations.length === 0 && !loading ? (
              <EmptyPanel
                icon={Settings}
                title="当前状态下没有暂存区对话"
                description={
                  selectedStatus === 'pending'
                    ? source === 'weflow'
                      ? '微信导入时启用自动清洗后，待审核的会话会显示在这里。也可以切换状态查看已处理的记录。'
                      : '点击上方「处理下一批」或「一键处理全部」后，新切分的对话会出现在这里。'
                    : '切换到其他状态查看历史审核记录。'
                }
                className="rounded-2xl border border-dashed border-slate-200 bg-white"
              />
            ) : (
              <div className="space-y-3">
                {conversations.map((conv) => (
                  <StagingItem
                    key={conv.id}
                    conversation={conv}
                    isSelected={selectedConversations.has(conv.id)}
                    isExpanded={selectedDetail === conv.id}
                    showOriginal={showOriginal}
                    onToggleSelect={() => handleToggleSelect(conv.id)}
                    onViewDetail={() => setSelectedDetail(selectedDetail === conv.id ? null : conv.id)}
                    onApprove={(id, cat) => void handleApprove(id, cat)}
                    onReject={(id) => void handleReject(id)}
                    onSaveEdit={handleSaveEdit}
                    onToggleOriginal={() => setShowOriginal((v) => !v)}
                    showError={showError}
                  />
                ))}

                {loading && (
                  <div className="flex items-center justify-center gap-2 py-4 text-[13px] text-slate-500" role="status">
                    <Loader2 size={16} className="animate-spin text-cobalt-600" />
                    <span>加载队列中...</span>
                  </div>
                )}

                {totalPages > 1 && (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200/85 bg-white px-4 py-3">
                    <span className="tnum text-[12.5px] text-slate-500">
                      第 <strong className="text-slate-900">{currentPage}</strong> / {totalPages} 页（共{' '}
                      {totalItems} 条）
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void loadConversations(currentPage - 1)}
                        disabled={currentPage <= 1 || loading}
                        className="sf-btn-secondary h-8 px-2.5 text-[12.5px]"
                      >
                        <ChevronLeft size={14} /> 上一页
                      </button>
                      <button
                        type="button"
                        onClick={() => void loadConversations(currentPage + 1)}
                        disabled={currentPage >= totalPages || loading}
                        className="sf-btn-secondary h-8 px-2.5 text-[12.5px]"
                      >
                        下一页 <ChevronRight size={14} />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </div>

      <ConfirmDialog
        isOpen={cleanConfirmOpen}
        title="确认清理旧数据"
        message="将清理所有 2025 年 10 月以前以及群聊来源的暂存区数据。此操作不可恢复，是否继续？"
        confirmText="确认清理"
        variant="danger"
        onConfirm={() => void executeCleanOldData()}
        onCancel={() => setCleanConfirmOpen(false)}
      />

      <ConfirmDialog
        isOpen={syncKbConfirmOpen}
        title="同步已通过数据到知识库"
        message={`将使用当前 ${stats?.staging_conversations.approved || 0} 条已审核通过（含人工精修）的高质量对话重建 RAG 知识库切片，确认继续？`}
        confirmText="开始同步"
        onConfirm={() => void executeSyncKnowledge()}
        onCancel={() => setSyncKbConfirmOpen(false)}
      />
    </div>
  )
}

function StagingItem({
  conversation,
  isSelected,
  isExpanded,
  showOriginal,
  onToggleSelect,
  onViewDetail,
  onApprove,
  onReject,
  onSaveEdit,
  onToggleOriginal,
  showError,
}: {
  conversation: StagingConversation
  isSelected: boolean
  isExpanded: boolean
  showOriginal: boolean
  onToggleSelect: () => void
  onViewDetail: () => void
  onApprove: (id: number, category?: string) => void
  onReject: (id: number) => void
  onSaveEdit: (
    id: number,
    payload: {
      cleaned_text?: string
      conversation_json?: EditableTurn[]
      human_question?: string
      human_answer?: string
      human_category?: string
      human_notes?: string
    },
    approveAfterSave: boolean,
  ) => Promise<void>
  onToggleOriginal: () => void
  showError: (msg: string) => void
}) {
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [editMode, setEditMode] = useState<'turns' | 'text'>('turns')
  const [turnsDraft, setTurnsDraft] = useState<EditableTurn[]>([])
  const [textDraft, setTextDraft] = useState('')
  const [questionDraft, setQuestionDraft] = useState('')
  const [answerDraft, setAnswerDraft] = useState('')
  const [notesDraft, setNotesDraft] = useState('')
  const [categoryDraft, setCategoryDraft] = useState('')

  const startEditing = () => {
    const rawTurns = Array.isArray(conversation.conversation_json) ? conversation.conversation_json : []
    const mappedTurns: EditableTurn[] = rawTurns.map((t) => ({
      role: t.role === 'assistant' || t.role === 'system' ? t.role : 'user',
      content: t.content || '',
      sender_name: t.sender_name,
      msg_id: t.msg_id,
      timestamp: t.timestamp,
    }))
    setTurnsDraft(mappedTurns)
    setEditMode(mappedTurns.length > 0 ? 'turns' : 'text')
    setTextDraft(conversation.cleaned_text || conversation.original_text || '')
    setQuestionDraft(conversation.human_question ?? conversation.auto_question ?? '')
    setAnswerDraft(conversation.human_answer ?? conversation.auto_answer ?? '')
    setNotesDraft(conversation.human_notes ?? '')
    setCategoryDraft(conversation.human_category || conversation.auto_category || 'sales')
    setEditing(true)
  }

  const updateTurn = (idx: number, patch: Partial<EditableTurn>) => {
    setTurnsDraft((prev) => prev.map((t, i) => (i === idx ? { ...t, ...patch } : t)))
  }

  const removeTurn = (idx: number) => {
    if (turnsDraft.length <= 1) {
      showError('至少保留 1 轮对话内容')
      return
    }
    setTurnsDraft((prev) => prev.filter((_, i) => i !== idx))
  }

  const addTurn = () => {
    const last = turnsDraft[turnsDraft.length - 1]
    const nextRole: 'user' | 'assistant' = last?.role === 'user' ? 'assistant' : 'user'
    setTurnsDraft((prev) => [
      ...prev,
      {
        role: nextRole,
        sender_name: nextRole === 'assistant' ? '客服' : '客户',
        content: '',
      },
    ])
  }

  const submitEdit = async (approveAfterSave: boolean) => {
    if (editMode === 'turns') {
      const validTurns = turnsDraft.filter((t) => t.content.trim().length > 0)
      if (validTurns.length === 0) {
        showError('对话内容不能为空')
        return
      }
      setSaving(true)
      try {
        await onSaveEdit(
          conversation.id,
          {
            conversation_json: validTurns,
            human_question: questionDraft.trim() || undefined,
            human_answer: answerDraft.trim() || undefined,
            human_category: categoryDraft || undefined,
            human_notes: notesDraft.trim() || undefined,
          },
          approveAfterSave,
        )
        setEditing(false)
      } catch (err: any) {
        showError(err?.response?.data?.detail || '保存修改失败')
      } finally {
        setSaving(false)
      }
    } else {
      if (!textDraft.trim()) {
        showError('清洗文本不能为空')
        return
      }
      setSaving(true)
      try {
        await onSaveEdit(
          conversation.id,
          {
            cleaned_text: textDraft.trim(),
            human_question: questionDraft.trim() || undefined,
            human_answer: answerDraft.trim() || undefined,
            human_category: categoryDraft || undefined,
            human_notes: notesDraft.trim() || undefined,
          },
          approveAfterSave,
        )
        setEditing(false)
      } catch (err: any) {
        showError(err?.response?.data?.detail || '保存修改失败')
      } finally {
        setSaving(false)
      }
    }
  }

  const isHumanEdited = Boolean(
    conversation.auto_flags?.human_edited ||
      conversation.human_question ||
      conversation.human_answer ||
      conversation.human_notes,
  )

  const displayCategory = conversation.human_category || conversation.auto_category

  return (
    <div
      className={cn(
        'rounded-2xl border bg-white p-4 shadow-card transition-all sm:p-5',
        editing
          ? 'border-cobalt-500 ring-2 ring-cobalt-500/15'
          : isSelected
            ? 'border-cobalt-400 ring-2 ring-cobalt-500/15'
            : 'border-slate-200/85',
      )}
    >
      <div className="flex items-start gap-3">
        <input
          type="checkbox"
          aria-label={`选择会话 ${conversation.session_id}`}
          checked={isSelected}
          onChange={onToggleSelect}
          className="mt-1 h-4 w-4 cursor-pointer rounded border-slate-300 accent-cobalt-600"
        />
        <div className="min-w-0 flex-1 space-y-3">
          {/* Meta Header */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[12px] font-medium text-slate-600">
                {conversation.session_id}
              </span>
              {conversation.auto_quality_score != null && (
                <span className="tnum rounded-md bg-slate-100 px-2 py-0.5 text-[11.5px] font-medium text-slate-700">
                  AI 评分 {conversation.auto_quality_score.toFixed(1)}
                </span>
              )}
              {displayCategory && (
                <span className="rounded-md bg-cobalt-50 px-2 py-0.5 text-[11.5px] font-medium text-cobalt-700">
                  {CATEGORY_OPTIONS.find((c) => c.id === displayCategory)?.name || displayCategory}
                </span>
              )}
              {(conversation.status === 'pending' || conversation.status === 'modified') && (
                <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                  待审核
                </span>
              )}
              {conversation.status === 'approved' && (
                <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                  已通过
                </span>
              )}
              {conversation.status === 'rejected' && (
                <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700">
                  已拒绝
                </span>
              )}
              {isHumanEdited && (
                <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700">
                  <Sparkles size={10} aria-hidden />
                  已人工精修
                </span>
              )}
            </div>
            <span className="tnum text-[11.5px] text-slate-400">
              {conversation.start_time
                ? formatDateTime(conversation.start_time)
                : conversation.created_at
                  ? formatDateTime(conversation.created_at)
                  : ''}
            </span>
          </div>

          {editing ? (
            /* Inline Conversation Refinement Editor */
            <div className="space-y-4 rounded-xl border border-cobalt-200 bg-cobalt-50/25 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-semibold text-slate-900">
                    人工精修对话内容
                  </span>
                  <span className="text-[11.5px] text-slate-500">
                    修改将同步更新结构化轮次与清洗文本，直接用于知识库与训练导出
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  {turnsDraft.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setEditMode(editMode === 'turns' ? 'text' : 'turns')}
                      className="sf-btn-secondary h-7 px-2.5 text-[11.5px]"
                    >
                      {editMode === 'turns' ? '切换纯文本编辑' : '切换逐轮编辑'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setEditing(false)}
                    disabled={saving}
                    className="sf-icon-btn h-7 w-7"
                    aria-label="取消编辑"
                  >
                    <X size={15} />
                  </button>
                </div>
              </div>

              {editMode === 'turns' ? (
                <div className="space-y-2.5">
                  {turnsDraft.map((turn, idx) => (
                    <div
                      key={idx}
                      className={cn(
                        'rounded-xl border p-3',
                        turn.role === 'assistant'
                          ? 'border-cobalt-200/80 bg-white'
                          : 'border-slate-200 bg-white',
                      )}
                    >
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="tnum text-[11.5px] font-semibold text-slate-400">
                            #{idx + 1}
                          </span>
                          <select
                            aria-label={`第 ${idx + 1} 轮角色`}
                            value={turn.role}
                            onChange={(e) =>
                              updateTurn(idx, {
                                role: e.target.value as EditableTurn['role'],
                                sender_name:
                                  e.target.value === 'assistant'
                                    ? '客服'
                                    : turn.sender_name && turn.sender_name !== '客服'
                                      ? turn.sender_name
                                      : '客户',
                              })
                            }
                            className="sf-select h-7 py-0 pl-2.5 pr-7 text-[12px]"
                          >
                            <option value="user">客户 (user)</option>
                            <option value="assistant">客服/销售 (assistant)</option>
                          </select>
                          <input
                            type="text"
                            aria-label={`第 ${idx + 1} 轮称呼`}
                            value={turn.sender_name || ''}
                            onChange={(e) => updateTurn(idx, { sender_name: e.target.value })}
                            placeholder={turn.role === 'assistant' ? '客服' : '客户称呼'}
                            className="sf-input h-7 w-28 px-2 text-[12px]"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => removeTurn(idx)}
                          className="sf-icon-btn h-7 w-7 hover:bg-rose-50 hover:text-rose-600"
                          title="删除该轮水词/冗余消息"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                      <textarea
                        value={turn.content}
                        onChange={(e) => updateTurn(idx, { content: e.target.value })}
                        rows={Math.max(2, Math.min(6, turn.content.split('\n').length))}
                        placeholder="输入精修后的高质量话术..."
                        className="sf-textarea text-[13px]"
                      />
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={addTurn}
                    className="sf-btn-secondary h-8 w-full border-dashed text-[12.5px]"
                  >
                    <Plus size={14} /> 添加一轮对话
                  </button>
                </div>
              ) : (
                <div>
                  <label className="mb-1 block text-[12px] font-medium text-slate-600">
                    清洗后完整对话文本
                  </label>
                  <textarea
                    value={textDraft}
                    onChange={(e) => setTextDraft(e.target.value)}
                    rows={8}
                    className="sf-textarea bg-white font-mono text-[12.5px]"
                  />
                </div>
              )}

              {/* Optional Q&A Summary & Category & Notes */}
              <div className="grid grid-cols-1 gap-3 border-t border-slate-200/80 pt-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[12px] font-medium text-slate-600">
                    提炼核心问题（可选，用于知识库检索摘要）
                  </label>
                  <input
                    type="text"
                    value={questionDraft}
                    onChange={(e) => setQuestionDraft(e.target.value)}
                    placeholder="如：纯棉 T 恤烘干缩水了还能换尺码吗？"
                    className="sf-input h-8 bg-white text-[12.5px]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[12px] font-medium text-slate-600">
                    目标业务分类
                  </label>
                  <select
                    value={categoryDraft}
                    onChange={(e) => setCategoryDraft(e.target.value)}
                    className="sf-select h-8 w-full bg-white text-[12.5px]"
                  >
                    {CATEGORY_OPTIONS.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-[12px] font-medium text-slate-600">
                    标准参考回复（可选）
                  </label>
                  <textarea
                    value={answerDraft}
                    onChange={(e) => setAnswerDraft(e.target.value)}
                    rows={2}
                    placeholder="总结该场景下最标准的销售/售后回复口径..."
                    className="sf-textarea bg-white text-[12.5px]"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-[12px] font-medium text-slate-600">
                    人工审核备注（可选）
                  </label>
                  <input
                    type="text"
                    value={notesDraft}
                    onChange={(e) => setNotesDraft(e.target.value)}
                    placeholder="记录本次修改原因或适用条件..."
                    className="sf-input h-8 bg-white text-[12.5px]"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200/80 pt-3">
                <button
                  type="button"
                  onClick={() => setEditing(false)}
                  disabled={saving}
                  className="sf-btn-secondary h-8 px-3 text-[12.5px]"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => void submitEdit(false)}
                  disabled={saving}
                  className="sf-btn-secondary h-8 border-cobalt-300 px-3 text-[12.5px] text-cobalt-700 hover:bg-cobalt-50"
                >
                  {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
                  仅保存精修
                </button>
                <button
                  type="button"
                  onClick={() => void submitEdit(true)}
                  disabled={saving}
                  className="sf-btn-primary h-8 px-3.5 text-[12.5px]"
                >
                  {saving ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : (
                    <CheckCircle2 size={13} />
                  )}
                  保存并审核通过
                </button>
              </div>
            </div>
          ) : (
            /* Read-only Transcript Preview */
            <>
              <div>
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={onToggleOriginal}
                      className="inline-flex items-center gap-1 text-[12px] font-medium text-slate-500 hover:text-cobalt-700"
                    >
                      {showOriginal ? <EyeOff size={13} /> : <Eye size={13} />}
                      <span>
                        {showOriginal ? '当前：原始文本（切换至清洗版）' : '当前：清洗文本（查看原文）'}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={startEditing}
                      className="inline-flex items-center gap-1 rounded-md bg-cobalt-50 px-2 py-0.5 text-[12px] font-medium text-cobalt-700 transition-colors hover:bg-cobalt-100"
                    >
                      <Pencil size={12} aria-hidden />
                      <span>编辑精修对话</span>
                    </button>
                  </div>
                  {conversation.start_time && conversation.end_time && (
                    <span className="tnum text-[11.5px] text-slate-400">
                      {formatDateTime(conversation.start_time)} – {formatDateTime(conversation.end_time)}
                    </span>
                  )}
                </div>
                <div className="whitespace-pre-wrap rounded-xl border border-slate-200/75 bg-slate-50/75 p-3.5 text-[13px] leading-relaxed text-slate-800">
                  {showOriginal
                    ? conversation.original_text
                    : conversation.cleaned_text || conversation.original_text}
                </div>
              </div>

              {(conversation.auto_question || conversation.human_question) && (
                <div className="rounded-xl border border-cobalt-200/70 bg-cobalt-50/40 p-3.5 text-[13px]">
                  <p className="font-medium text-slate-700">
                    Q: {conversation.human_question || conversation.auto_question}
                  </p>
                  {(conversation.auto_answer || conversation.human_answer) && (
                    <p className="mt-1 text-slate-900">
                      A: {conversation.human_answer || conversation.auto_answer}
                    </p>
                  )}
                </div>
              )}

              {conversation.human_notes && (
                <p className="text-[12px] text-amber-700">审核备注：{conversation.human_notes}</p>
              )}
            </>
          )}

          {isExpanded && <StagingDetail stagingId={conversation.id} />}
        </div>
      </div>

      {/* Action Footer */}
      {!editing && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              aria-expanded={isExpanded}
              onClick={onViewDetail}
              className="sf-btn-ghost h-8 px-2.5 text-[12.5px]"
            >
              <Eye size={14} /> {isExpanded ? '收起原始对照' : '查看原始对照'}
            </button>
            <button
              type="button"
              onClick={startEditing}
              className="sf-btn-secondary h-8 px-2.5 text-[12.5px]"
            >
              <Pencil size={13} /> 编辑对话
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {CATEGORY_OPTIONS.map((cat) => {
              const selected =
                conversation.human_category === cat.id && conversation.status === 'approved'
              return (
                <button
                  key={cat.id}
                  type="button"
                  aria-label={`通过并标记为${cat.name}`}
                  onClick={() => onApprove(conversation.id, cat.id)}
                  className={cn(
                    'h-7 rounded-lg border px-2.5 text-[12px] font-medium transition-colors',
                    selected
                      ? 'border-emerald-500 bg-emerald-50 text-emerald-700'
                      : 'border-slate-200 bg-white text-slate-700 hover:border-cobalt-300 hover:bg-cobalt-50 hover:text-cobalt-700',
                  )}
                >
                  {cat.name}
                </button>
              )
            })}
            <button
              type="button"
              onClick={() => onReject(conversation.id)}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 text-[12px] font-medium text-rose-700 transition-colors hover:bg-rose-100"
            >
              <XCircle size={13} /> 拒绝
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function StagingDetail({ stagingId }: { stagingId: number }) {
  const [detail, setDetail] = useState<any>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    getStagingDetail(stagingId)
      .then((data) => {
        setDetail(data)
        setLoading(false)
      })
      .catch(() => setLoading(false))
  }, [stagingId])

  if (loading) {
    return (
      <div className="flex justify-center py-4">
        <Loader2 size={18} className="animate-spin text-cobalt-600" />
      </div>
    )
  }

  if (!detail) {
    return <div className="py-3 text-[12.5px] text-slate-400">原始消息加载失败</div>
  }

  return (
    <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5">
      <h4 className="mb-2.5 text-[12px] font-semibold uppercase tracking-wide text-slate-500">
        原始消息对照
      </h4>
      <div className="max-h-60 space-y-2 overflow-y-auto">
        {detail.original_messages?.map((msg: any, idx: number) => (
          <div key={idx} className="rounded-lg border border-slate-200/70 bg-white p-2.5 text-[12.5px]">
            <div className="mb-1 flex items-center justify-between text-[11px] text-slate-400">
              <span className="font-medium text-slate-600">
                {msg.sender_name || (msg.is_sender ? '我' : '对方')}
              </span>
              {msg.timestamp && <span className="tnum">{formatDateTime(msg.timestamp)}</span>}
            </div>
            <p className="text-slate-800">{msg.content}</p>
            {msg.clean_content && msg.clean_content !== msg.content && (
              <p className="mt-1 text-[11.5px] text-cobalt-700">清洗后：{msg.clean_content}</p>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
