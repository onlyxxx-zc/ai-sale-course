import { useEffect, useState } from 'react'
import axios from 'axios'
import { Link } from 'react-router-dom'
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  Download,
  Edit2,
  Eye,
  Loader2,
  Pencil,
  Plus,
  Power,
  PowerOff,
  Save,
  Sparkles,
  Square,
  Trash2,
  X,
  XCircle,
} from 'lucide-react'
import { EmptyPanel, MetricTile, PageHeader } from './WorkspaceUI'
import ConfirmDialog from './ConfirmDialog'
import { cn } from '../utils'
import { useToast } from '../contexts/ToastContext'
import { WEFLOW_REVIEW_PATH } from '../appRoutes'

const http = axios.create({ timeout: 60000 })
http.interceptors.request.use((config) => {
  const token = localStorage.getItem('access_token')
  if (token && !config.headers.Authorization) {
    config.headers.Authorization = `Bearer ${token}`
  }
  return config
})

interface ConversationTurn {
  role: 'user' | 'assistant' | 'system'
  content: string
}

interface CustomConversation {
  id: number
  conversation_json: ConversationTurn[]
  category: string
  quality: string
  system_prompt?: string
  title?: string
  description?: string
  tags?: string[]
  source: string
  created_by?: string
  created_at: string
  updated_at: string
  is_active: boolean
}

interface CustomDataStats {
  total: number
  active: number
  inactive: number
  by_category: Record<string, number>
  by_quality: Record<string, number>
}

const CATEGORIES = [
  { id: 'sales', name: '推荐促成' },
  { id: 'course', name: '商品咨询' },
  { id: 'objection', name: '异议处理' },
  { id: 'closing', name: '催付成交' },
  { id: 'followup', name: '售后跟进' },
  { id: 'qa', name: '使用问答' },
  { id: 'knowledge', name: '商品说明' },
  { id: 'casual', name: '闲聊' },
]

const QUALITIES = [
  { id: 'high', name: '高质量' },
  { id: 'medium', name: '中等' },
  { id: 'low', name: '低质量' },
]

export default function CustomDataView() {
  const { showSuccess, showError } = useToast()
  const [conversations, setConversations] = useState<CustomConversation[]>([])
  const [stats, setStats] = useState<CustomDataStats | null>(null)
  const [loading, setLoading] = useState(false)
  const [listLoadFailed, setListLoadFailed] = useState(false)
  const [showForm, setShowForm] = useState(false)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [filterCategory, setFilterCategory] = useState('')
  const [filterQuality, setFilterQuality] = useState('')
  const [filterActive, setFilterActive] = useState<boolean | null>(null)
  const [deletingId, setDeletingId] = useState<number | null>(null)

  // AI batch generation
  const [showGeneratePanel, setShowGeneratePanel] = useState(false)
  const [generateConfig, setGenerateConfig] = useState({
    targetCount: 200,
    categories: [] as string[],
  })
  const [generateProgress, setGenerateProgress] = useState<{
    total: number
    completed: number
    passed: number
    failed: number
    is_running: boolean
    error_count: number
    errors: string[]
  } | null>(null)
  const [isPolling, setIsPolling] = useState(false)

  // Batch review
  const [showReviewPanel, setShowReviewPanel] = useState(false)
  const [reviewItems, setReviewItems] = useState<
    Array<{
      index: number
      category: string
      title: string
      description: string
      conversation_json: ConversationTurn[]
      turn_count: number
      approved: boolean
      edited: boolean
    }>
  >([])
  const [expandedReviewIdx, setExpandedReviewIdx] = useState<number | null>(null)
  const [editingReviewIdx, setEditingReviewIdx] = useState<number | null>(null)
  const [savingReview, setSavingReview] = useState(false)

  // Form state
  const [formData, setFormData] = useState<{
    title: string
    description: string
    category: string
    quality: string
    systemPrompt: string
    turns: ConversationTurn[]
  }>({
    title: '',
    description: '',
    category: 'sales',
    quality: 'high',
    systemPrompt: '',
    turns: [
      { role: 'user', content: '' },
      { role: 'assistant', content: '' },
    ],
  })

  const loadConversations = async () => {
    setLoading(true)
    setListLoadFailed(false)
    try {
      const params: Record<string, any> = { limit: 500 }
      if (filterCategory) params.category = filterCategory
      if (filterQuality) params.quality = filterQuality
      if (filterActive !== null) params.is_active = filterActive
      const response = await http.get('/api/custom/conversations', { params })
      setConversations(response.data)
    } catch {
      setListLoadFailed(true)
      showError('加载数据失败')
    } finally {
      setLoading(false)
    }
  }

  const loadStats = async () => {
    try {
      const response = await http.get('/api/custom/stats')
      setStats(response.data)
    } catch {
      /* ignore */
    }
  }

  useEffect(() => {
    void loadConversations()
    void loadStats()
  }, [filterCategory, filterQuality, filterActive])

  const resetForm = () => {
    setFormData({
      title: '',
      description: '',
      category: 'sales',
      quality: 'high',
      systemPrompt: '',
      turns: [
        { role: 'user', content: '' },
        { role: 'assistant', content: '' },
      ],
    })
  }

  const handleCreate = async () => {
    if (formData.turns.length < 2) {
      showError('至少需要 2 轮对话')
      return
    }
    if (formData.turns.some((t) => !t.content.trim())) {
      showError('对话内容不能为空')
      return
    }
    try {
      await http.post('/api/custom/conversations', {
        conversation_json: formData.turns,
        category: formData.category,
        quality: formData.quality,
        system_prompt: formData.systemPrompt || undefined,
        title: formData.title || undefined,
        description: formData.description || undefined,
        source: 'manual',
        created_by: 'admin',
      })
      showSuccess('创建成功')
      setShowForm(false)
      resetForm()
      void loadConversations()
      void loadStats()
    } catch (error: any) {
      showError(error.response?.data?.detail || '创建失败')
    }
  }

  const handleUpdate = async () => {
    if (!editingId) return
    try {
      await http.put(`/api/custom/conversations/${editingId}`, {
        conversation_json: formData.turns,
        category: formData.category,
        quality: formData.quality,
        system_prompt: formData.systemPrompt || undefined,
        title: formData.title || undefined,
        description: formData.description || undefined,
      })
      showSuccess('更新成功')
      setShowForm(false)
      setEditingId(null)
      resetForm()
      void loadConversations()
    } catch (error: any) {
      showError(error.response?.data?.detail || '更新失败')
    }
  }

  const confirmDelete = async () => {
    if (deletingId == null) return
    try {
      await http.delete(`/api/custom/conversations/${deletingId}`)
      showSuccess('删除成功')
      void loadConversations()
      void loadStats()
    } catch {
      showError('删除失败')
    } finally {
      setDeletingId(null)
    }
  }

  const handleToggle = async (id: number) => {
    try {
      await http.post(`/api/custom/conversations/${id}/toggle`)
      void loadConversations()
      void loadStats()
    } catch {
      showError('切换状态失败')
    }
  }

  const handleEdit = (conv: CustomConversation) => {
    setEditingId(conv.id)
    setFormData({
      title: conv.title || '',
      description: conv.description || '',
      category: conv.category,
      quality: conv.quality,
      systemPrompt: conv.system_prompt || '',
      turns: conv.conversation_json,
    })
    setShowForm(true)
  }

  const addTurn = () => {
    const lastRole = formData.turns[formData.turns.length - 1]?.role
    const nextRole = lastRole === 'user' ? 'assistant' : 'user'
    setFormData({ ...formData, turns: [...formData.turns, { role: nextRole, content: '' }] })
  }

  const removeTurn = (index: number) => {
    if (formData.turns.length <= 2) {
      showError('至少需要保留 2 轮对话')
      return
    }
    setFormData({ ...formData, turns: formData.turns.filter((_, i) => i !== index) })
  }

  const updateTurn = (index: number, field: 'role' | 'content', value: string) => {
    const next = [...formData.turns]
    next[index] = { ...next[index], [field]: value }
    setFormData({ ...formData, turns: next })
  }

  const pollProgress = () => {
    const poll = async () => {
      try {
        const response = await http.get('/api/custom/conversations/generate/progress')
        setGenerateProgress(response.data)
        if (response.data.is_running) {
          setTimeout(() => void poll(), 800)
        } else {
          setIsPolling(false)
          if (response.data.passed > 0) {
            showSuccess(`生成完成：${response.data.passed} 条通过校验`)
          }
        }
      } catch {
        setIsPolling(false)
      }
    }
    void poll()
  }

  const handleStartGenerate = async () => {
    try {
      const payload: Record<string, any> = { target_count: generateConfig.targetCount }
      if (generateConfig.categories.length > 0) payload.categories = generateConfig.categories
      await http.post('/api/custom/conversations/generate', payload)
      showSuccess('生成任务已启动')
      setIsPolling(true)
      pollProgress()
    } catch (error: any) {
      showError(error.response?.data?.detail || '启动生成失败')
    }
  }

  const handleStopGenerate = async () => {
    try {
      await http.post('/api/custom/conversations/generate/stop')
      showSuccess('已发送停止信号')
    } catch {
      showError('停止失败')
    }
  }

  const handleEnterReview = async () => {
    try {
      const response = await http.get('/api/custom/conversations/generate/results')
      const items = response.data.results.map((r: any) => ({
        ...r,
        approved: true,
        edited: false,
      }))
      setReviewItems(items)
      setExpandedReviewIdx(items.length > 0 ? 0 : null)
      setEditingReviewIdx(null)
      setShowGeneratePanel(false)
      setShowReviewPanel(true)
    } catch (error: any) {
      showError(error.response?.data?.detail || '加载预览数据失败')
    }
  }

  const handleSaveApproved = async () => {
    const approvedItems = reviewItems.filter((r) => r.approved)
    if (approvedItems.length === 0) {
      showError('请至少批准一条对话')
      return
    }
    const edits: Record<number, ConversationTurn[]> = {}
    for (const item of approvedItems) {
      if (item.edited) edits[item.index] = item.conversation_json
    }
    setSavingReview(true)
    try {
      const response = await http.post('/api/custom/conversations/generate/save', {
        approved_indices: approvedItems.map((r) => r.index),
        edits: Object.keys(edits).length > 0 ? edits : undefined,
      })
      showSuccess(response.data.message)
      setShowReviewPanel(false)
      setReviewItems([])
      setEditingReviewIdx(null)
      setGenerateProgress(null)
      void loadConversations()
      void loadStats()
    } catch (error: any) {
      showError(error.response?.data?.detail || '保存失败')
    } finally {
      setSavingReview(false)
    }
  }

  const toggleCategory = (catId: string) => {
    setGenerateConfig((prev) => ({
      ...prev,
      categories: prev.categories.includes(catId)
        ? prev.categories.filter((c) => c !== catId)
        : [...prev.categories, catId],
    }))
  }

  const updateReviewTurnContent = (itemIdx: number, turnIdx: number, content: string) => {
    setReviewItems((prev) =>
      prev.map((item, i) => {
        if (i !== itemIdx) return item
        const nextTurns = [...item.conversation_json]
        nextTurns[turnIdx] = { ...nextTurns[turnIdx], content }
        return { ...item, conversation_json: nextTurns, edited: true }
      }),
    )
  }

  const deleteReviewTurn = (itemIdx: number, turnIdx: number) => {
    setReviewItems((prev) =>
      prev.map((item, i) => {
        if (i !== itemIdx || item.conversation_json.length <= 2) return item
        const nextTurns = item.conversation_json.filter((_, ti) => ti !== turnIdx)
        return { ...item, conversation_json: nextTurns, turn_count: nextTurns.length, edited: true }
      }),
    )
  }

  const approvedCount = reviewItems.filter((r) => r.approved).length

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-white">
      <PageHeader
        icon={Database}
        title="自建语料"
        description="管理手动编写和 AI 生成后入库的训练样本。"
        actions={
          <>
            <button
              type="button"
              onClick={() => setShowGeneratePanel(true)}
              className="sf-btn-secondary"
            >
              <Sparkles size={15} aria-hidden />
              <span>AI 批量生成</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setEditingId(null)
                resetForm()
                setShowForm(true)
              }}
              className="sf-btn-primary"
            >
              <Plus size={15} aria-hidden />
              <span>新增对话</span>
            </button>
          </>
        }
      />

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 border-b border-slate-200/80 bg-cobalt-50/40 px-5 py-1.5 sm:px-6">
        <p className="text-sm text-slate-700">微信导入的对话在「清洗与审核」中处理，通过后即可用于训练数据导出。</p>
        <Link to={WEFLOW_REVIEW_PATH} className="sf-btn-ghost min-h-11 px-2 text-cobalt-700">
          审核微信语料 <ArrowRight size={15} aria-hidden />
        </Link>
      </div>

      {stats && (
        <div className="shrink-0 border-b border-slate-200/80 bg-subtle/60 px-5 py-3.5 sm:px-6">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <MetricTile label="对话总数" value={stats.total} tone="cobalt" />
            <MetricTile label="已启用" value={stats.active} tone="emerald" />
            <MetricTile label="已禁用" value={stats.inactive} />
            <MetricTile label="覆盖分类" value={Object.keys(stats.by_category).length} />
            <MetricTile label="高质量样本" value={stats.by_quality.high || 0} tone="amber" />
          </div>
        </div>
      )}

      {/* Filter Bar */}
      <div className="flex shrink-0 flex-wrap items-center gap-2.5 border-b border-slate-200/80 bg-white px-5 py-3 sm:px-6">
        <select
          aria-label="按分类筛选"
          value={filterCategory}
          onChange={(e) => setFilterCategory(e.target.value)}
          className="sf-select"
        >
          <option value="">全部分类</option>
          {CATEGORIES.map((cat) => (
            <option key={cat.id} value={cat.id}>
              {cat.name}
            </option>
          ))}
        </select>

        <select
          aria-label="按质量筛选"
          value={filterQuality}
          onChange={(e) => setFilterQuality(e.target.value)}
          className="sf-select"
        >
          <option value="">全部质量</option>
          {QUALITIES.map((q) => (
            <option key={q.id} value={q.id}>
              {q.name}
            </option>
          ))}
        </select>

        <div
          role="group"
          aria-label="按启用状态筛选"
          className="inline-flex items-center rounded-[10px] border border-slate-200/90 bg-slate-50 p-0.5"
        >
          {(
            [
              [null, '全部'],
              [true, '已启用'],
              [false, '已禁用'],
            ] as const
          ).map(([val, label]) => {
            const active = filterActive === val
            return (
              <button
                key={label}
                type="button"
                aria-pressed={active}
                onClick={() => setFilterActive(val)}
                className={cn(
                  'h-8 rounded-lg px-3 text-[12.5px] font-medium transition-all',
                  active
                    ? 'bg-white text-slate-900 shadow-card ring-1 ring-slate-200/70'
                    : 'text-slate-500 hover:text-slate-900',
                )}
              >
                {label}
              </button>
            )
          })}
        </div>
      </div>

      {/* Conversation List */}
      <div className="min-h-0 flex-1 overflow-y-auto bg-subtle/40 px-5 py-5 sm:px-6">
        <div className="mx-auto max-w-5xl">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-20 text-[13px] text-slate-500" role="status">
              <Loader2 size={18} className="animate-spin text-cobalt-600" />
              <span>正在加载自建语料...</span>
            </div>
          ) : listLoadFailed ? (
            <EmptyPanel icon={Database} title="无法加载自建语料" className="rounded-2xl border border-slate-200 bg-white">
              <button type="button" className="sf-btn-secondary" onClick={() => void loadConversations()}>
                重新加载
              </button>
            </EmptyPanel>
          ) : conversations.length === 0 ? (
            <EmptyPanel
              icon={Database}
              title={
                filterCategory || filterQuality || filterActive !== null
                  ? '没有符合筛选条件的对话'
                  : '还没有自建语料'
              }
              description={
                filterCategory || filterQuality || filterActive !== null
                  ? '尝试调整分类、质量或启用状态筛选。'
                  : '需要补充训练样本时，可以手动新增对话，或审核并保存 AI 生成的对话。'
              }
              className="rounded-2xl border border-dashed border-slate-200 bg-white"
            />
          ) : (
            <div className="space-y-4 pb-8">
              {conversations.map((conv) => (
                <article
                  key={conv.id}
                  className={cn(
                    'overflow-hidden rounded-2xl border bg-white shadow-card transition-shadow hover:shadow-float',
                    conv.is_active ? 'border-slate-200/85' : 'border-slate-200/60 opacity-75',
                  )}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 px-5 py-3.5">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-[14.5px] font-semibold text-slate-900">
                          {conv.title || `对话 #${conv.id}`}
                        </h2>
                        <span
                          className={cn(
                            'rounded-full px-2 py-0.5 text-[11px] font-medium',
                            conv.is_active
                              ? 'bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-200/80'
                              : 'bg-slate-100 text-slate-500',
                          )}
                        >
                          {conv.is_active ? '已启用' : '已禁用'}
                        </span>
                        <span className="rounded-md bg-cobalt-50 px-2 py-0.5 text-[11.5px] font-medium text-cobalt-700">
                          {CATEGORIES.find((c) => c.id === conv.category)?.name || conv.category}
                        </span>
                        <span className="rounded-md bg-amber-50 px-2 py-0.5 text-[11.5px] font-medium text-amber-700">
                          {QUALITIES.find((q) => q.id === conv.quality)?.name || conv.quality}
                        </span>
                      </div>
                      {conv.description && (
                        <p className="mt-1 text-[12.5px] text-slate-500">{conv.description}</p>
                      )}
                      <div className="tnum mt-1.5 flex flex-wrap items-center gap-2 text-[11.5px] text-slate-400">
                        <span>{conv.conversation_json.length} 轮对话</span>
                        <span>·</span>
                        <time dateTime={conv.created_at}>
                          创建于 {new Date(conv.created_at).toLocaleString('zh-CN')}
                        </time>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void handleToggle(conv.id)}
                        className={cn(
                          'sf-icon-btn',
                          conv.is_active
                            ? 'text-emerald-600 hover:bg-emerald-50'
                            : 'text-slate-400 hover:bg-slate-100',
                        )}
                        title={conv.is_active ? '点击禁用' : '点击启用'}
                        aria-label={conv.is_active ? '禁用对话' : '启用对话'}
                      >
                        {conv.is_active ? <Power size={15} /> : <PowerOff size={15} />}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleEdit(conv)}
                        className="sf-icon-btn hover:bg-cobalt-50 hover:text-cobalt-700"
                        title="编辑"
                        aria-label="编辑对话"
                      >
                        <Edit2 size={15} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeletingId(conv.id)}
                        className="sf-icon-btn hover:bg-rose-50 hover:text-rose-600"
                        title="删除"
                        aria-label="删除对话"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </div>

                  {/* Dialogue Turns Preview */}
                  <div className="max-h-72 space-y-2 overflow-y-auto bg-slate-50/50 px-5 py-3.5">
                    {conv.system_prompt && (
                      <div className="rounded-xl border border-slate-200/80 bg-white px-3.5 py-2.5 text-[12.5px]">
                        <span className="mb-1 inline-block rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-slate-600">
                          System
                        </span>
                        <p className="whitespace-pre-wrap text-slate-600">
                          {conv.system_prompt.length > 200
                            ? `${conv.system_prompt.substring(0, 200)}...`
                            : conv.system_prompt}
                        </p>
                      </div>
                    )}
                    {conv.conversation_json.map((turn, idx) => (
                      <div
                        key={idx}
                        className={cn(
                          'rounded-xl border px-3.5 py-2.5 text-[13px]',
                          turn.role === 'user'
                            ? 'border-slate-200/80 bg-white text-slate-800'
                            : turn.role === 'assistant'
                              ? 'border-cobalt-200/70 bg-cobalt-50/45 text-slate-900'
                              : 'border-amber-200/70 bg-amber-50/50 text-slate-700',
                        )}
                      >
                        <span
                          className={cn(
                            'mb-1 inline-block rounded px-1.5 py-0.5 text-[11px] font-semibold',
                            turn.role === 'user'
                              ? 'bg-slate-100 text-slate-600'
                              : turn.role === 'assistant'
                                ? 'bg-cobalt-100 text-cobalt-700'
                                : 'bg-amber-100 text-amber-800',
                          )}
                        >
                          {turn.role === 'user' ? '客户' : turn.role === 'assistant' ? '销售助手' : '系统'}
                        </span>
                        <p className="whitespace-pre-wrap leading-relaxed">
                          {turn.content.length > 220
                            ? `${turn.content.substring(0, 220)}...`
                            : turn.content}
                        </p>
                      </div>
                    ))}
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Create / Edit Modal */}
      {showForm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px] animate-fade-in"
          onClick={() => {
            setShowForm(false)
            setEditingId(null)
            resetForm()
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="flex max-h-[90dvh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-modal animate-scale-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-200/80 px-6 py-4">
              <h2 className="text-[16px] font-semibold text-slate-900">
                {editingId ? '编辑训练对话' : '新增训练对话'}
              </h2>
              <button
                type="button"
                onClick={() => {
                  setShowForm(false)
                  setEditingId(null)
                  resetForm()
                }}
                className="sf-icon-btn"
              >
                <X size={18} />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-[12.5px] font-medium text-slate-700">
                    标题（可选）
                  </label>
                  <input
                    type="text"
                    value={formData.title}
                    onChange={(e) => setFormData({ ...formData, title: e.target.value })}
                    placeholder="为这条示范对话命名"
                    className="sf-input"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="mb-1.5 block text-[12.5px] font-medium text-slate-700">
                      分类 *
                    </label>
                    <select
                      value={formData.category}
                      onChange={(e) => setFormData({ ...formData, category: e.target.value })}
                      className="sf-select w-full"
                    >
                      {CATEGORIES.map((cat) => (
                        <option key={cat.id} value={cat.id}>
                          {cat.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1.5 block text-[12.5px] font-medium text-slate-700">
                      质量 *
                    </label>
                    <select
                      value={formData.quality}
                      onChange={(e) => setFormData({ ...formData, quality: e.target.value })}
                      className="sf-select w-full"
                    >
                      {QUALITIES.map((q) => (
                        <option key={q.id} value={q.id}>
                          {q.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-[12.5px] font-medium text-slate-700">
                  场景说明（可选）
                </label>
                <textarea
                  value={formData.description}
                  onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                  placeholder="描述该样本适用的销售场景或要点"
                  rows={2}
                  className="sf-textarea"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-[12.5px] font-medium text-slate-700">
                  System Prompt（可选）
                </label>
                <textarea
                  value={formData.systemPrompt}
                  onChange={(e) => setFormData({ ...formData, systemPrompt: e.target.value })}
                  placeholder="留空则在导出时自动填充该分类默认提示词"
                  rows={2}
                  className="sf-textarea"
                />
              </div>

              <div>
                <div className="mb-2.5 flex items-center justify-between">
                  <span className="text-[12.5px] font-medium text-slate-700">
                    对话轮次 *（至少 2 轮）
                  </span>
                  <button type="button" onClick={addTurn} className="sf-btn-secondary h-7 px-2.5 text-[12px]">
                    <Plus size={13} /> 添加轮次
                  </button>
                </div>

                <div className="space-y-3">
                  {formData.turns.map((turn, idx) => (
                    <div
                      key={idx}
                      className="rounded-xl border border-slate-200/85 bg-slate-50/70 p-3.5"
                    >
                      <div className="mb-2 flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <span className="tnum text-[12px] font-semibold text-slate-500">
                            第 {idx + 1} 轮
                          </span>
                          <select
                            value={turn.role}
                            onChange={(e) => updateTurn(idx, 'role', e.target.value)}
                            className="sf-select h-7 py-0 pl-2.5 pr-7 text-[12px]"
                          >
                            <option value="user">客户 (user)</option>
                            <option value="assistant">助手 (assistant)</option>
                            <option value="system">系统 (system)</option>
                          </select>
                        </div>
                        {formData.turns.length > 2 && (
                          <button
                            type="button"
                            onClick={() => removeTurn(idx)}
                            className="sf-icon-btn h-7 w-7 hover:bg-rose-50 hover:text-rose-600"
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                      <textarea
                        value={turn.content}
                        onChange={(e) => updateTurn(idx, 'content', e.target.value)}
                        placeholder={`输入${turn.role === 'user' ? '客户' : turn.role === 'assistant' ? '销售助手' : '系统'}内容...`}
                        rows={3}
                        className="sf-textarea bg-white"
                      />
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-100 bg-slate-50/70 px-6 py-3.5">
              <button
                type="button"
                onClick={() => {
                  setShowForm(false)
                  setEditingId(null)
                  resetForm()
                }}
                className="sf-btn-secondary"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void (editingId ? handleUpdate() : handleCreate())}
                className="sf-btn-primary"
              >
                <Save size={14} /> {editingId ? '保存修改' : '创建对话'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* AI Batch Generate Modal */}
      {showGeneratePanel && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px] animate-fade-in"
          onClick={() => {
            if (!isPolling) {
              setShowGeneratePanel(false)
              setGenerateProgress(null)
            }
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-modal animate-scale-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-200/80 px-6 py-4">
              <div className="flex items-center gap-2.5">
                <span className="inline-flex h-9 w-9 items-center justify-center rounded-[10px] bg-cobalt-50 text-cobalt-600 ring-1 ring-inset ring-cobalt-200/70">
                  <Sparkles size={17} />
                </span>
                <div>
                  <h2 className="text-[15.5px] font-semibold text-slate-900">AI 批量生成对话</h2>
                  <p className="text-[12px] text-slate-500">自动合成多轮销售训练样本，审核后入库</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (!isPolling) {
                    setShowGeneratePanel(false)
                    setGenerateProgress(null)
                  }
                }}
                className="sf-icon-btn"
              >
                <X size={18} />
              </button>
            </div>

            <div className="space-y-5 px-6 py-5">
              <div>
                <label className="mb-1.5 block text-[12.5px] font-medium text-slate-700">
                  目标生成数量 (10 - 500)
                </label>
                <input
                  type="number"
                  min={10}
                  max={500}
                  value={generateConfig.targetCount}
                  onChange={(e) =>
                    setGenerateConfig({ ...generateConfig, targetCount: Number(e.target.value) })
                  }
                  disabled={isPolling}
                  className="sf-input tnum"
                />
              </div>

              <div>
                <label className="mb-2 block text-[12.5px] font-medium text-slate-700">
                  指定场景分类 <span className="font-normal text-slate-400">（不选默认覆盖全部）</span>
                </label>
                <div className="flex flex-wrap gap-2">
                  {CATEGORIES.filter((c) => c.id !== 'casual').map((cat) => {
                    const active = generateConfig.categories.includes(cat.id)
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => toggleCategory(cat.id)}
                        disabled={isPolling}
                        className={cn(
                          'rounded-lg border px-3 py-1.5 text-[12.5px] font-medium transition-colors disabled:opacity-50',
                          active
                            ? 'border-cobalt-500 bg-cobalt-50 text-cobalt-700'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50',
                        )}
                      >
                        {cat.name}
                      </button>
                    )
                  })}
                </div>
              </div>

              {generateProgress && (
                <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/80 p-4">
                  <div className="flex items-center justify-between text-[12.5px]">
                    <span className="font-medium text-slate-700">
                      {generateProgress.is_running ? '模型正在生成并校验...' : '生成任务已完成'}
                    </span>
                    <span className="tnum font-semibold text-slate-900">
                      {generateProgress.completed} / {generateProgress.total}
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
                    <div
                      className="h-full rounded-full bg-cobalt-600 transition-all duration-300"
                      style={{
                        width: `${generateProgress.total > 0 ? (generateProgress.completed / generateProgress.total) * 100 : 0}%`,
                      }}
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-2 pt-1 text-center">
                    <div className="rounded-lg bg-white p-2 ring-1 ring-slate-200/70">
                      <div className="tnum text-[17px] font-semibold text-emerald-600">
                        {generateProgress.passed}
                      </div>
                      <div className="text-[11px] text-slate-500">通过校验</div>
                    </div>
                    <div className="rounded-lg bg-white p-2 ring-1 ring-slate-200/70">
                      <div className="tnum text-[17px] font-semibold text-rose-600">
                        {generateProgress.failed}
                      </div>
                      <div className="text-[11px] text-slate-500">未通过</div>
                    </div>
                    <div className="rounded-lg bg-white p-2 ring-1 ring-slate-200/70">
                      <div className="tnum text-[17px] font-semibold text-slate-700">
                        {Math.max(0, generateProgress.total - generateProgress.completed)}
                      </div>
                      <div className="text-[11px] text-slate-500">剩余</div>
                    </div>
                  </div>
                  {generateProgress.error_count > 0 && (
                    <p className="text-[12px] text-rose-600">{generateProgress.errors[0]}</p>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-100 bg-slate-50/70 px-6 py-3.5">
              {isPolling ? (
                <button type="button" onClick={() => void handleStopGenerate()} className="sf-btn-danger">
                  <Square size={14} /> 停止生成
                </button>
              ) : generateProgress && generateProgress.passed > 0 ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setShowGeneratePanel(false)
                      setGenerateProgress(null)
                    }}
                    className="sf-btn-secondary"
                  >
                    丢弃全部
                  </button>
                  <button type="button" onClick={() => void handleEnterReview()} className="sf-btn-primary">
                    <Eye size={14} /> 进入人工审核 ({generateProgress.passed} 条)
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setShowGeneratePanel(false)
                      setGenerateProgress(null)
                    }}
                    className="sf-btn-secondary"
                  >
                    取消
                  </button>
                  <button type="button" onClick={() => void handleStartGenerate()} className="sf-btn-primary">
                    <Sparkles size={14} /> 开始生成
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Fullscreen Human Review Panel */}
      {showReviewPanel && (
        <div className="fixed inset-0 z-50 flex flex-col bg-canvas">
          <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-6 py-3.5">
            <div className="flex items-center gap-3">
              <span className="inline-flex h-9 w-9 items-center justify-center rounded-[10px] bg-cobalt-50 text-cobalt-600 ring-1 ring-inset ring-cobalt-200/70">
                <Eye size={17} />
              </span>
              <div>
                <h2 className="text-[15.5px] font-semibold text-slate-900">AI 生成样本审核</h2>
                <p className="text-[12px] text-slate-500">逐条核对或在线编辑，批准后批量入库</p>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <span className="tnum text-[13px] text-slate-600">
                已批准 <strong className="text-emerald-600">{approvedCount}</strong> / {reviewItems.length} 条
              </span>
              <button
                type="button"
                onClick={() => setReviewItems((prev) => prev.map((it) => ({ ...it, approved: true })))}
                className="sf-btn-secondary h-8 px-2.5 text-[12px]"
              >
                全选
              </button>
              <button
                type="button"
                onClick={() => setReviewItems((prev) => prev.map((it) => ({ ...it, approved: false })))}
                className="sf-btn-secondary h-8 px-2.5 text-[12px]"
              >
                全不选
              </button>
            </div>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            <div className="mx-auto max-w-4xl space-y-3">
              {reviewItems.map((item, idx) => (
                <div
                  key={idx}
                  className={cn(
                    'overflow-hidden rounded-2xl border bg-white shadow-card transition-all',
                    item.approved ? 'border-emerald-300/80' : 'border-rose-200/80 opacity-65',
                  )}
                >
                  <div
                    className="flex cursor-pointer items-center gap-3 px-4 py-3.5"
                    onClick={() => setExpandedReviewIdx(expandedReviewIdx === idx ? null : idx)}
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        setReviewItems((prev) =>
                          prev.map((it, i) => (i === idx ? { ...it, approved: !it.approved } : it)),
                        )
                      }}
                      className={cn(
                        'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors',
                        item.approved
                          ? 'bg-emerald-50 text-emerald-600 hover:bg-emerald-100'
                          : 'bg-rose-50 text-rose-600 hover:bg-rose-100',
                      )}
                    >
                      {item.approved ? <CheckCircle2 size={18} /> : <XCircle size={18} />}
                    </button>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-[13.5px] font-semibold text-slate-900">
                          #{idx + 1} {item.title}
                        </span>
                        <span className="rounded-full bg-cobalt-50 px-2 py-0.5 text-[11px] font-medium text-cobalt-700">
                          {CATEGORIES.find((c) => c.id === item.category)?.name || item.category}
                        </span>
                        <span className="tnum text-[11.5px] text-slate-400">
                          {item.turn_count} 条消息
                        </span>
                      </div>
                      {expandedReviewIdx !== idx && item.conversation_json.length > 0 && (
                        <p className="mt-1 truncate text-[12px] text-slate-500">
                          {item.conversation_json[0].content.split('\n')[0]}
                        </p>
                      )}
                    </div>

                    <span className="text-slate-400">
                      {expandedReviewIdx === idx ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                    </span>
                  </div>

                  {expandedReviewIdx === idx && (
                    <div className="border-t border-slate-100 bg-slate-50/50 px-4 py-3.5">
                      <div className="mb-2.5 flex items-center justify-between">
                        <span className="text-[12px] text-slate-500">
                          {item.edited && <span className="mr-2 font-medium text-amber-600">• 已编辑</span>}
                          {editingReviewIdx === idx ? '编辑模式' : '预览模式'}
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            setEditingReviewIdx(editingReviewIdx === idx ? null : idx)
                          }}
                          className="sf-btn-secondary h-7 px-2.5 text-[12px]"
                        >
                          <Pencil size={12} />
                          {editingReviewIdx === idx ? '完成编辑' : '编辑内容'}
                        </button>
                      </div>

                      <div className="max-h-96 space-y-2 overflow-y-auto">
                        {item.conversation_json.map((turn, tIdx) => (
                          <div
                            key={tIdx}
                            className={cn(
                              'rounded-xl border p-3 text-[13px]',
                              turn.role === 'user'
                                ? 'border-slate-200 bg-white'
                                : 'border-cobalt-200/80 bg-cobalt-50/40',
                            )}
                          >
                            <div className="mb-1 flex items-center justify-between">
                              <span className="text-[11px] font-semibold text-slate-500">
                                {turn.role === 'user' ? '客户' : '销售助手'}
                              </span>
                              {editingReviewIdx === idx && item.conversation_json.length > 2 && (
                                <button
                                  type="button"
                                  onClick={() => deleteReviewTurn(idx, tIdx)}
                                  className="text-slate-400 hover:text-rose-600"
                                  title="删除此轮"
                                >
                                  <Trash2 size={13} />
                                </button>
                              )}
                            </div>
                            {editingReviewIdx === idx ? (
                              <textarea
                                value={turn.content}
                                onChange={(e) => updateReviewTurnContent(idx, tIdx, e.target.value)}
                                className="sf-textarea bg-white"
                                rows={Math.max(2, turn.content.split('\n').length)}
                              />
                            ) : (
                              <div className="whitespace-pre-wrap text-slate-800">{turn.content}</div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          <footer className="flex shrink-0 items-center justify-between border-t border-slate-200 bg-white px-6 py-3.5">
            <button
              type="button"
              onClick={() => {
                setShowReviewPanel(false)
                setReviewItems([])
                setGenerateProgress(null)
              }}
              className="sf-btn-secondary"
            >
              丢弃全部并关闭
            </button>
            <button
              type="button"
              onClick={() => void handleSaveApproved()}
              disabled={approvedCount === 0 || savingReview}
              className="sf-btn-primary"
            >
              <Download size={14} />
              <span>{savingReview ? '正在入库...' : `入库已批准的 ${approvedCount} 条`}</span>
            </button>
          </footer>
        </div>
      )}

      <ConfirmDialog
        isOpen={deletingId != null}
        title="确认删除对话"
        message="确定要删除这条自定义对话吗？删除后无法恢复。"
        confirmText="确认删除"
        variant="danger"
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeletingId(null)}
      />
    </div>
  )
}
