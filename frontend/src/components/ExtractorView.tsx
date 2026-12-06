import { useEffect, useRef, useState } from 'react'
import {
  CheckCircle2,
  Circle,
  Edit2,
  Lightbulb,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import { EmptyPanel, MetricTile, PageHeader } from './WorkspaceUI'
import ConfirmDialog from './ConfirmDialog'
import { useToast } from '../contexts/ToastContext'
import { cn } from '../utils'
import {
  deleteArticle,
  getArticles,
  getExtractorStats,
  getQuizSceneCatalog,
  triggerExtraction,
  updateArticle,
  type ExtractorStats,
  type KnowledgeArticleData,
} from '../api'

export default function ExtractorView() {
  const { showSuccess, showError, showInfo } = useToast()
  const [articles, setArticles] = useState<KnowledgeArticleData[]>([])
  const [stats, setStats] = useState<ExtractorStats | null>(null)
  const [loading, setLoading] = useState(false)
  const [filterCategory, setFilterCategory] = useState('')
  const [filterVerified, setFilterVerified] = useState<boolean | null>(null)
  const [categories, setCategories] = useState<Array<{ id: string; name: string }>>([])
  const [categoryError, setCategoryError] = useState(false)

  const [showExtractDialog, setShowExtractDialog] = useState(false)
  const [extractSource, setExtractSource] = useState<'labeled' | 'both'>('both')
  const extractDialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dialog = extractDialog.current
    if (showExtractDialog && dialog && !dialog.open) dialog.showModal()
    if (!showExtractDialog && dialog?.open) dialog.close()
  }, [showExtractDialog])

  const [showEditDialog, setShowEditDialog] = useState(false)
  const [editingArticle, setEditingArticle] = useState<KnowledgeArticleData | null>(null)
  const [editForm, setEditForm] = useState<{
    scene: string
    scene_category: string
    customer_says: string
    recommended_response: string
    key_points: string[]
  }>({
    scene: '',
    scene_category: 'sales',
    customer_says: '',
    recommended_response: '',
    key_points: [],
  })

  const [deletingId, setDeletingId] = useState<number | null>(null)

  const loadData = async () => {
    setLoading(true)
    try {
      const [articlesData, statsData] = await Promise.all([
        getArticles({
          category: filterCategory || undefined,
          verified: filterVerified !== null ? filterVerified : undefined,
          limit: 100,
        }),
        getExtractorStats(),
      ])
      setArticles(articlesData)
      setStats(statsData)
    } catch {
      showError('加载数据失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadData()
  }, [filterCategory, filterVerified])

  useEffect(() => {
    let cancelled = false
    void getQuizSceneCatalog().then((scenes) => {
      if (!cancelled) setCategories([...scenes.map((scene) => ({ id: scene.id, name: scene.label })), { id: 'casual', name: '闲聊' }])
    }).catch(() => { if (!cancelled) setCategoryError(true) })
    return () => { cancelled = true }
  }, [])

  const handleTriggerExtraction = async () => {
    setShowExtractDialog(false)
    try {
      const res = await triggerExtraction(extractSource)
      showInfo(res.message || '知识提炼任务已启动')
    } catch (error: any) {
      showError(error.response?.data?.detail || '触发提炼失败')
    }
  }

  const confirmDelete = async () => {
    if (deletingId == null) return
    try {
      await deleteArticle(deletingId)
      showSuccess('删除成功')
      void loadData()
    } catch {
      showError('删除失败')
    } finally {
      setDeletingId(null)
    }
  }

  const handleToggleVerify = async (article: KnowledgeArticleData) => {
    try {
      await updateArticle(article.id, { is_verified: !article.is_verified })
      showSuccess(article.is_verified ? '已取消验证' : '已标记为验证通过')
      void loadData()
    } catch {
      showError('修改状态失败')
    }
  }

  const openEditDialog = (article: KnowledgeArticleData) => {
    setEditingArticle(article)
    setEditForm({
      scene: article.scene || '',
      scene_category: article.scene_category || '',
      customer_says: article.customer_says || '',
      recommended_response: article.recommended_response || '',
      key_points: [...(article.key_points || [])],
    })
    setShowEditDialog(true)
  }

  const handleSaveEdit = async () => {
    if (!editingArticle) return
    if (!editForm.scene.trim()) {
      showError('场景描述不能为空')
      return
    }
    if (!editForm.recommended_response.trim()) {
      showError('推荐回复不能为空')
      return
    }
    try {
      await updateArticle(editingArticle.id, { ...editForm, scene_category: editForm.scene_category || undefined })
      showSuccess('保存成功')
      setShowEditDialog(false)
      void loadData()
    } catch {
      showError('保存失败')
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-white">
      <PageHeader
        icon={Lightbulb}
        title="知识提炼"
        description="从历史高转化会话中提炼标准化销售话术，经人工核验后沉淀为知识资产。"
        actions={
          <button type="button" onClick={() => setShowExtractDialog(true)} className="sf-btn-primary">
            <Sparkles size={14} aria-hidden />
            <span>触发自动提炼</span>
          </button>
        }
      />

      {stats && (
        <div className="shrink-0 border-b border-slate-200/80 bg-subtle/60 px-5 py-3.5 sm:px-6">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <MetricTile label="提取条目总数" value={stats.total_articles} />
            <MetricTile label="已人工验证" value={stats.verified_articles} tone="emerald" />
            <MetricTile label="待核验条目" value={stats.unverified_articles} tone="amber" />
            <MetricTile
              label="平均置信度"
              value={`${(stats.avg_confidence * 100).toFixed(1)}%`}
              tone="cobalt"
            />
          </div>
        </div>
      )}

      {/* Filter Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 bg-white px-5 py-3 sm:px-6">
        <div className="flex flex-wrap items-center gap-2.5">
          <select
            aria-label="按话术分类筛选"
            value={filterCategory}
            onChange={(e) => setFilterCategory(e.target.value)}
            className="sf-select"
          >
            <option value="">全部分类</option>
            {categories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.name}
              </option>
            ))}
          </select>

          <div
            role="group"
            aria-label="按验证状态筛选"
            className="inline-flex items-center rounded-[10px] border border-slate-200/90 bg-slate-50 p-0.5"
          >
            {(
              [
                [null, '全部'],
                [true, '已验证'],
                [false, '待验证'],
              ] as const
            ).map(([val, label]) => {
              const active = filterVerified === val
              return (
                <button
                  key={label}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFilterVerified(val)}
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

        <button type="button" onClick={() => void loadData()} className="sf-btn-secondary h-8 px-3 text-[12.5px]">
          <RefreshCw size={13} className={cn(loading && 'animate-spin')} aria-hidden />
          <span>刷新列表</span>
        </button>
      </div>

      {/* Article Cards */}
      <div className="min-h-0 flex-1 overflow-y-auto bg-subtle/40 px-5 py-5 sm:px-6">
        <div className="mx-auto max-w-5xl">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-20 text-[13px] text-slate-500" role="status">
              <Loader2 size={18} className="animate-spin text-cobalt-600" aria-hidden />
              <span>正在加载知识条目…</span>
            </div>
          ) : articles.length === 0 ? (
            <EmptyPanel
              icon={Lightbulb}
              title="还没有提炼的知识条目"
              description="可从已审核会话或全部对话中启动自动提炼，再逐条复核优化。"
              className="rounded-2xl border border-dashed border-slate-200 bg-white"
            >
              <button
                type="button"
                className="sf-btn-primary"
                onClick={() => setShowExtractDialog(true)}
              >
                <Sparkles size={14} aria-hidden />
                触发自动提炼
              </button>
            </EmptyPanel>
          ) : (
            <div className="space-y-4 pb-8">
              {articles.map((article) => (
                <article
                  key={article.id}
                  className="overflow-hidden rounded-2xl border border-slate-200/85 bg-white shadow-card transition-shadow hover:shadow-float"
                >
                  {/* Card Header */}
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-md bg-cobalt-50 px-2.5 py-0.5 text-[12px] font-semibold text-cobalt-700 ring-1 ring-inset ring-cobalt-200/70">
                        {categories.find((c) => c.id === article.scene_category)?.name ||
                          article.scene_category ||
                          '通用'}
                      </span>
                      <span className="tnum rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[11.5px] font-medium text-slate-600">
                        置信度 {(article.confidence * 100).toFixed(0)}%
                      </span>
                      <span
                        className={cn(
                          'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11.5px] font-medium',
                          article.is_verified
                            ? 'bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-200/80'
                            : 'bg-amber-50 text-amber-700 ring-1 ring-inset ring-amber-200/80',
                        )}
                      >
                        {article.is_verified ? <CheckCircle2 size={11} /> : <Circle size={11} />}
                        {article.is_verified ? '已验证' : '待验证'}
                      </span>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void handleToggleVerify(article)}
                        className={cn(
                          'sf-icon-btn',
                          article.is_verified
                            ? 'text-emerald-600 hover:bg-emerald-50'
                            : 'hover:bg-emerald-50 hover:text-emerald-600',
                        )}
                        title={article.is_verified ? '取消验证' : '标为已验证'}
                        aria-label={article.is_verified ? '取消验证' : '标为已验证'}
                      >
                        {article.is_verified ? <CheckCircle2 size={15} /> : <Circle size={15} />}
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditDialog(article)}
                        className="sf-icon-btn hover:bg-cobalt-50 hover:text-cobalt-700"
                        title="编辑"
                        aria-label="编辑知识条目"
                      >
                        <Edit2 size={15} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeletingId(article.id)}
                        className="sf-icon-btn hover:bg-rose-50 hover:text-rose-600"
                        title="删除"
                        aria-label="删除知识条目"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </div>

                  {/* Card Body */}
                  <div className="space-y-4 px-5 py-4">
                    <h2 className="text-[15px] font-semibold leading-snug text-slate-900">
                      {article.scene}
                    </h2>

                    <div
                      className={cn(
                        'grid grid-cols-1 gap-3',
                        article.customer_says && 'md:grid-cols-2',
                      )}
                    >
                      {article.customer_says && (
                        <div className="rounded-xl border border-slate-200/80 bg-slate-50/80 p-3.5">
                          <h3 className="text-[11.5px] font-semibold uppercase tracking-wide text-slate-500">
                            客户原话
                          </h3>
                          <p className="mt-1.5 whitespace-pre-wrap text-[13.5px] leading-relaxed text-slate-700">
                            {article.customer_says}
                          </p>
                        </div>
                      )}
                      <div className="rounded-xl border border-cobalt-200/80 bg-cobalt-50/45 p-3.5">
                        <h3 className="text-[11.5px] font-semibold uppercase tracking-wide text-cobalt-700">
                          推荐话术
                        </h3>
                        <p className="mt-1.5 whitespace-pre-wrap text-[13.5px] leading-relaxed text-slate-900">
                          {article.recommended_response}
                        </p>
                      </div>
                    </div>

                    {article.key_points &&
                      Array.isArray(article.key_points) &&
                      article.key_points.length > 0 && (
                        <div className="rounded-xl bg-slate-50/70 px-4 py-3">
                          <h3 className="text-[11.5px] font-semibold uppercase tracking-wide text-slate-500">
                            核心要点
                          </h3>
                          <ul className="mt-1.5 flex flex-wrap gap-2">
                            {article.key_points.map((point, idx) => (
                              <li
                                key={idx}
                                className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-1 text-[12.5px] text-slate-700"
                              >
                                {point}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Extract Trigger Native Dialog */}
      <dialog
        ref={extractDialog}
        onClose={() => setShowExtractDialog(false)}
        aria-labelledby="extraction-title"
        className="m-auto w-[calc(100%-32px)] max-w-[460px] overflow-hidden rounded-2xl border border-slate-200 bg-white p-0 text-slate-900 shadow-modal animate-scale-in"
      >
        <div className="p-6">
          <div className="flex items-center gap-3">
            <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-cobalt-50 text-cobalt-600 ring-1 ring-inset ring-cobalt-200/80">
              <Sparkles size={18} />
            </span>
            <div>
              <h2 id="extraction-title" className="text-[16px] font-semibold text-slate-900">
                启动知识提炼任务
              </h2>
              <p className="mt-0.5 text-[12.5px] text-slate-500">
                后台异步分析所选数据源，提炼可复用话术。
              </p>
            </div>
          </div>

          <fieldset className="mt-5 space-y-2.5">
            <legend className="mb-2 text-[12px] font-semibold text-slate-500">选择数据来源</legend>
            <label
              className={cn(
                'flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 transition-colors',
                extractSource === 'labeled'
                  ? 'border-cobalt-500 bg-cobalt-50/50'
                  : 'border-slate-200 hover:bg-slate-50',
              )}
            >
              <input
                type="radio"
                name="extraction-source"
                checked={extractSource === 'labeled'}
                onChange={() => setExtractSource('labeled')}
                className="mt-1 accent-cobalt-600"
              />
              <span>
                <strong className="block text-[13.5px] font-semibold text-slate-900">
                  仅已审核数据
                </strong>
                <small className="mt-0.5 block text-[12px] text-slate-500">
                  只处理人工审核通过的对话，精准度高、耗时更短。
                </small>
              </span>
            </label>
            <label
              className={cn(
                'flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 transition-colors',
                extractSource === 'both'
                  ? 'border-cobalt-500 bg-cobalt-50/50'
                  : 'border-slate-200 hover:bg-slate-50',
              )}
            >
              <input
                type="radio"
                name="extraction-source"
                checked={extractSource === 'both'}
                onChange={() => setExtractSource('both')}
                className="mt-1 accent-cobalt-600"
              />
              <span>
                <strong className="block text-[13.5px] font-semibold text-slate-900">
                  全部可提炼数据
                </strong>
                <small className="mt-0.5 block text-[12px] text-slate-500">
                  同时包含已审核与 AI 切分会话，覆盖范围更全。
                </small>
              </span>
            </label>
          </fieldset>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-100 bg-slate-50/70 px-6 py-3.5">
          <button type="button" className="sf-btn-secondary" onClick={() => setShowExtractDialog(false)}>
            取消
          </button>
          <button type="button" className="sf-btn-primary" onClick={() => void handleTriggerExtraction()}>
            <Play size={14} aria-hidden />
            开始后台提炼
          </button>
        </div>
      </dialog>

      {/* Edit Modal */}
      {showEditDialog && editingArticle && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px] animate-fade-in"
          onClick={() => setShowEditDialog(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="edit-article-title"
            className="flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-modal animate-scale-in"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="flex items-center justify-between border-b border-slate-200/80 px-6 py-4">
              <h2 id="edit-article-title" className="text-[16px] font-semibold text-slate-900">
                编辑知识条目 #{editingArticle.id}
              </h2>
              <button
                type="button"
                aria-label="关闭编辑窗口"
                onClick={() => setShowEditDialog(false)}
                className="sf-icon-btn"
              >
                <X size={18} />
              </button>
            </header>

            <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
              <div>
                <label htmlFor="article-scene" className="mb-1.5 block text-[12.5px] font-medium text-slate-700">
                  场景描述 <span className="text-rose-500">*</span>
                </label>
                <textarea
                  id="article-scene"
                  value={editForm.scene}
                  onChange={(e) => setEditForm({ ...editForm, scene: e.target.value })}
                  className="sf-textarea"
                  rows={2}
                />
              </div>

              <div>
                <label htmlFor="article-category" className="mb-1.5 block text-[12.5px] font-medium text-slate-700">
                  场景分类
                </label>
                <select
                  id="article-category"
                  value={editForm.scene_category}
                  disabled={categoryError}
                  onChange={(e) => setEditForm({ ...editForm, scene_category: e.target.value })}
                  className="sf-select w-full"
                >
                  {!categories.some((cat) => cat.id === editForm.scene_category) && (
                    <option value={editForm.scene_category}>{editForm.scene_category || '未分类'}</option>
                  )}
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.name}
                    </option>
                  ))}
                </select>
                {categoryError && <p className="mt-1 text-xs text-slate-600">暂时无法读取场景目录，刷新页面后可以重新选择。</p>}
              </div>

              <div>
                <label htmlFor="article-customer" className="mb-1.5 block text-[12.5px] font-medium text-slate-700">
                  客户原话 <span className="text-[11.5px] font-normal text-slate-400">可选</span>
                </label>
                <textarea
                  id="article-customer"
                  value={editForm.customer_says}
                  onChange={(e) => setEditForm({ ...editForm, customer_says: e.target.value })}
                  className="sf-textarea"
                  rows={2}
                  placeholder="客户典型的提问或异议..."
                />
              </div>

              <div>
                <label htmlFor="article-reply" className="mb-1.5 block text-[12.5px] font-medium text-slate-700">
                  推荐回复话术 <span className="text-rose-500">*</span>
                </label>
                <textarea
                  id="article-reply"
                  value={editForm.recommended_response}
                  onChange={(e) => setEditForm({ ...editForm, recommended_response: e.target.value })}
                  className="sf-textarea"
                  rows={4}
                />
              </div>

              <div>
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[12.5px] font-medium text-slate-700">
                    提炼要点 <span className="text-[11.5px] font-normal text-slate-400">可选</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setEditForm({ ...editForm, key_points: [...editForm.key_points, ''] })}
                    className="sf-btn-secondary h-7 px-2.5 text-[12px]"
                  >
                    <Plus size={13} /> 添加要点
                  </button>
                </div>

                {editForm.key_points.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 py-4 text-center text-[12.5px] text-slate-400">
                    暂无要点，可点击右上角添加
                  </div>
                ) : (
                  <div className="space-y-2">
                    {editForm.key_points.map((point, idx) => (
                      <div key={idx} className="flex items-center gap-2">
                        <input
                          aria-label={`提炼要点 ${idx + 1}`}
                          value={point}
                          onChange={(e) => {
                            const next = [...editForm.key_points]
                            next[idx] = e.target.value
                            setEditForm({ ...editForm, key_points: next })
                          }}
                          className="sf-input flex-1"
                          placeholder="输入要点内容..."
                        />
                        <button
                          type="button"
                          aria-label={`删除要点 ${idx + 1}`}
                          onClick={() =>
                            setEditForm({
                              ...editForm,
                              key_points: editForm.key_points.filter((_, i) => i !== idx),
                            })
                          }
                          className="sf-icon-btn hover:bg-rose-50 hover:text-rose-600"
                        >
                          <X size={15} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <footer className="flex items-center justify-end gap-2 border-t border-slate-100 bg-slate-50/70 px-6 py-3.5">
              <button type="button" onClick={() => setShowEditDialog(false)} className="sf-btn-secondary">
                取消
              </button>
              <button type="button" onClick={() => void handleSaveEdit()} className="sf-btn-primary">
                <Save size={14} /> 保存修改
              </button>
            </footer>
          </div>
        </div>
      )}

      <ConfirmDialog
        isOpen={deletingId != null}
        title="删除知识条目"
        message="确定要删除这条提炼的知识吗？删除后无法恢复。"
        confirmText="确认删除"
        variant="danger"
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeletingId(null)}
      />
    </div>
  )
}
