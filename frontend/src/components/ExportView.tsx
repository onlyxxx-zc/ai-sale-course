import { useEffect, useRef, useState } from 'react'
import axios from 'axios'
import { Link } from 'react-router-dom'
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  Clock,
  Cloud,
  Database,
  Download,
  Eye,
  FileJson,
  Filter,
  Loader2,
  Sparkles,
  X,
} from 'lucide-react'
import { MetricTile, PageHeader } from './WorkspaceUI'
import { buildViewPath, WEFLOW_REVIEW_PATH } from '../appRoutes'
import { cn } from '../utils'

const http = axios.create({ timeout: 120000 })
http.interceptors.request.use((config) => {
  const token = localStorage.getItem('access_token')
  if (token && !config.headers.Authorization) {
    config.headers.Authorization = `Bearer ${token}`
  }
  return config
})

interface ExportViewProps {
  onClose: () => void
}

interface ExportFormat {
  id: string
  name: string
  description: string
  extension: string
}

interface ExportConfig {
  format: string
  categories: string[]
  include_system_prompt: boolean
  include_custom: boolean
  rag_mode: string
  distill_include_kb: boolean
  distill_expand_variants: boolean
}

interface PreviewData {
  preview: any[]
  statistics: {
    total: number
    previewed?: number
    by_quality?: Record<string, number>
    by_category?: Record<string, number>
    rag_quality?: Record<string, any>
    distill?: {
      input: number
      groups: number
      distilled: number
      skipped_small: number
      failed: number
      manual_entries: number
      output: number
    }
    avg_turns?: number
    avg_length?: number
    message?: string
  }
}

interface RagLLMTask {
  task_id: string
  status: 'running' | 'done' | 'error'
  total: number
  completed: number
  elapsed_seconds: number
  eta_seconds: number | null
  output_count?: number
  stats?: Record<string, any>
  error?: string
}

const FORMATS: ExportFormat[] = [
  { id: 'sharegpt', name: 'ShareGPT', description: '多轮对话格式，适用于 LLaMA-Factory', extension: 'json' },
  { id: 'alpaca', name: 'Alpaca', description: '经典指令微调格式', extension: 'json' },
  { id: 'openai', name: 'OpenAI Chat', description: 'OpenAI / 通用微调标准格式', extension: 'jsonl' },
  { id: 'jsonl', name: 'JSONL', description: '逐行 JSON 通用格式', extension: 'jsonl' },
  { id: 'rag', name: 'RAG 知识库', description: '问答对 CSV，适配火山引擎知识库', extension: 'csv' },
]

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

function ToggleSwitch({
  checked,
  label,
  onChange,
}: {
  checked: boolean
  label: string
  onChange: () => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      onClick={onChange}
      className={cn(
        'relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors duration-200',
        checked ? 'bg-cobalt-600' : 'bg-slate-200',
      )}
    >
      <span
        className={cn(
          'inline-block h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-200',
          checked ? 'translate-x-[22px]' : 'translate-x-0.5',
        )}
      />
    </button>
  )
}

export default function ExportView({ onClose }: ExportViewProps) {
  const [dataSource, setDataSource] = useState<'reviewed' | 'custom'>('reviewed')
  const [config, setConfig] = useState<ExportConfig>({
    format: 'sharegpt',
    categories: [],
    include_system_prompt: true,
    include_custom: true,
    rag_mode: 'rule',
    distill_include_kb: true,
    distill_expand_variants: true,
  })
  const usesRagProcessing = config.format === 'rag' && dataSource === 'reviewed'
  const includesSystemPrompt = config.format !== 'rag' && config.format !== 'alpaca'
  const sourceLabel = dataSource === 'custom' ? '仅自建语料'
    : config.include_custom ? '已审核语料 + 自建语料' : '仅已审核语料'
  // The legacy generated endpoints actually return all enabled entries in the self-built library.
  const endpoint = dataSource === 'custom' ? '/api/export/generated' : '/api/export/labeled'
  const baseRequest = {
    format: config.format,
    include_system_prompt: includesSystemPrompt && config.include_system_prompt,
    categories: config.categories.length > 0 ? config.categories : null,
  }
  const exportRequest = dataSource === 'custom' ? baseRequest : {
    ...baseRequest,
    include_custom: config.include_custom,
    rag_mode: usesRagProcessing ? config.rag_mode : undefined,
    distill_include_kb: usesRagProcessing && config.rag_mode === 'distill' ? config.distill_include_kb : undefined,
    distill_expand_variants: usesRagProcessing && config.rag_mode === 'distill' ? config.distill_expand_variants : undefined,
  }

  const [preview, setPreview] = useState<PreviewData | null>(null)
  const [loading, setLoading] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [step, setStep] = useState<'config' | 'preview'>('config')
  const [tosResult, setTosResult] = useState<{ key: string; success: boolean } | null>(null)
  const [llmTask, setLlmTask] = useState<RagLLMTask | null>(null)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)

  useEffect(() => {
    return () => {
      if (pollRef.current) clearInterval(pollRef.current)
    }
  }, [])

  const handlePreview = async () => {
    setLoading(true)
    setError(null)
    try {
      const response = await http.post(endpoint + '/preview', exportRequest, { params: { limit: 10 } })
      setPreview(response.data)
      setStep('preview')
    } catch (err: any) {
      const detail = err.response?.data?.detail
      if (err.response?.status === 404) {
        setError(
          dataSource === 'custom'
            ? '没有可导出的自建语料，请先录入或启用样本。'
            : '没有可导出的语料，请先到「清洗与审核」通过对话。',
        )
      } else {
        setError(detail ? `预览失败: ${detail}` : '预览失败，请检查后端服务是否正常运行')
      }
    } finally {
      setLoading(false)
    }
  }

  const startRagLLMTask = async () => {
    setExporting(true)
    setError(null)
    setLlmTask(null)
    setStep('config')
    try {
      const response = await http.post('/api/export/rag-llm/start', {
        categories: config.categories.length > 0 ? config.categories : null,
        exclude_price_data: true,
        include_custom: config.include_custom,
        rag_min_confidence: 0.4,
        rag_filter_noise: true,
      })
      const taskId = response.data.task_id
      setLlmTask({
        task_id: taskId,
        status: 'running',
        total: response.data.total,
        completed: 0,
        elapsed_seconds: 0,
        eta_seconds: null,
      })
      pollRef.current = setInterval(async () => {
        try {
          const statusRes = await http.get(`/api/export/rag-llm/status/${taskId}`)
          const taskStatus: RagLLMTask = statusRes.data
          setLlmTask(taskStatus)
          if (taskStatus.status === 'done') {
            if (pollRef.current) clearInterval(pollRef.current)
            pollRef.current = null
            setExporting(false)
          } else if (taskStatus.status === 'error') {
            if (pollRef.current) clearInterval(pollRef.current)
            pollRef.current = null
            setExporting(false)
            setError(taskStatus.error || 'LLM 改写任务失败')
          }
        } catch {
          /* ignore transient poll error */
        }
      }, 2000)
    } catch (err: any) {
      setExporting(false)
      setError(err.response?.data?.detail || 'LLM 改写任务启动失败')
    }
  }

  const triggerBlobDownload = (data: BlobPart, headers: any, fallbackFilename: string) => {
    const tosKey = headers['x-tos-key']
    if (tosKey) setTosResult({ key: tosKey, success: true })
    let filename = fallbackFilename
    const cd = headers['content-disposition']
    if (cd) {
      const match = cd.match(/filename=(.+)/)
      if (match) filename = match[1]
    }
    const url = window.URL.createObjectURL(new Blob([data]))
    const link = document.createElement('a')
    link.href = url
    link.setAttribute('download', filename)
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.URL.revokeObjectURL(url)
  }

  const downloadLLMResult = async () => {
    if (!llmTask?.task_id) return
    setTosResult(null)
    try {
      const response = await http.get(`/api/export/rag-llm/download/${llmTask.task_id}`, {
        responseType: 'blob',
      })
      triggerBlobDownload(response.data, response.headers, 'rag_llm_rewritten.csv')
    } catch {
      setError('下载失败')
    }
  }

  const handleExport = async () => {
    if (usesRagProcessing && config.rag_mode === 'llm') {
      await startRagLLMTask()
      return
    }
    setExporting(true)
    setError(null)
    setTosResult(null)
    try {
      const response = await http.post(endpoint + '/dataset', exportRequest, { responseType: 'blob' })
      const ext =
        config.format === 'rag'
          ? 'csv'
          : config.format === 'openai' || config.format === 'jsonl'
            ? 'jsonl'
            : 'json'
      triggerBlobDownload(response.data, response.headers, `training_data.${ext}`)
    } catch {
      setError(
        dataSource === 'custom'
          ? '导出失败，请确认有符合条件且已启用的自建语料'
          : '导出失败，请确保有已通过的标注数据',
      )
    } finally {
      setExporting(false)
    }
  }

  const toggleCategory = (id: string) => {
    setConfig((prev) => ({
      ...prev,
      categories: prev.categories.includes(id)
        ? prev.categories.filter((c) => c !== id)
        : [...prev.categories, id],
    }))
  }

  const formatTime = (seconds: number) => {
    const m = Math.floor(seconds / 60)
    const s = seconds % 60
    return `${m}:${s.toString().padStart(2, '0')}`
  }

  const exportButtonLabel =
    usesRagProcessing && config.rag_mode === 'llm'
      ? '启动 LLM 后台改写'
      : usesRagProcessing && config.rag_mode === 'distill'
        ? '启动知识蒸馏导出'
        : '直接导出数据集'

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-white">
      <PageHeader
        icon={Download}
        title="训练数据导出"
        description="选择已审核语料或已启用的自建语料，预览后导出训练样本。"
        onBack={onClose}
        badge={
          <span className="rounded-full bg-cobalt-50 px-2.5 py-0.5 text-[11.5px] font-medium text-cobalt-700">
            {step === 'config' ? '第 1 步 · 配置参数' : '第 2 步 · 样本预览'}
          </span>
        }
      />

      <div className="min-h-0 flex-1 overflow-y-auto bg-subtle/40 px-5 py-6 sm:px-6">
        <div className="mx-auto max-w-4xl pb-10">
          {step === 'config' ? (
            <div className="space-y-6">
              {/* Background RAG LLM Task Monitor */}
              {llmTask && (
                <div
                  className={cn(
                    'rounded-2xl border p-5 shadow-card',
                    llmTask.status === 'running'
                      ? 'border-amber-200 bg-amber-50/60'
                      : llmTask.status === 'done'
                        ? 'border-emerald-200 bg-emerald-50/60'
                        : 'border-rose-200 bg-rose-50/60',
                  )}
                >
                  {llmTask.status === 'running' && (
                    <>
                      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                        <span className="flex items-center gap-2 text-[13.5px] font-semibold text-amber-800">
                          <Loader2 size={15} className="animate-spin text-amber-600" />
                          LLM 知识改写进行中...
                        </span>
                        <span className="tnum flex items-center gap-1 text-[12px] text-amber-700">
                          <Clock size={12} />
                          已用 {formatTime(llmTask.elapsed_seconds)}
                          {llmTask.eta_seconds != null &&
                            ` · 预计剩余 ${formatTime(llmTask.eta_seconds)}`}
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-amber-200/70">
                        <div
                          className="h-full rounded-full bg-amber-500 transition-all duration-500"
                          style={{
                            width: `${llmTask.total > 0 ? (llmTask.completed / llmTask.total) * 100 : 0}%`,
                          }}
                        />
                      </div>
                      <p className="tnum mt-2 text-[12px] text-amber-700">
                        {llmTask.completed} / {llmTask.total} 条 (
                        {llmTask.total > 0 ? Math.round((llmTask.completed / llmTask.total) * 100) : 0}
                        %)
                      </p>
                    </>
                  )}

                  {llmTask.status === 'done' && (
                    <div className="space-y-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="flex items-center gap-2 text-[14px] font-semibold text-emerald-800">
                          <Check size={16} className="text-emerald-600" />
                          LLM 改写任务已完成
                        </span>
                        <span className="tnum text-[12px] text-emerald-700">
                          共 {llmTask.output_count} 条有效数据 · 耗时 {formatTime(llmTask.elapsed_seconds)}
                        </span>
                      </div>
                      {llmTask.stats && (
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                          <div className="rounded-xl bg-white p-2.5 text-center ring-1 ring-emerald-200/70">
                            <p className="tnum text-[16px] font-semibold text-slate-900">
                              {llmTask.stats.input}
                            </p>
                            <p className="text-[11px] text-slate-500">输入</p>
                          </div>
                          <div className="rounded-xl bg-white p-2.5 text-center ring-1 ring-emerald-200/70">
                            <p className="tnum text-[16px] font-semibold text-emerald-600">
                              {llmTask.stats.rewritten}
                            </p>
                            <p className="text-[11px] text-slate-500">改写成功</p>
                          </div>
                          <div className="rounded-xl bg-white p-2.5 text-center ring-1 ring-emerald-200/70">
                            <p className="tnum text-[16px] font-semibold text-amber-600">
                              {llmTask.stats.noise_filtered +
                                (llmTask.stats.noise_post_filtered || 0)}
                            </p>
                            <p className="text-[11px] text-slate-500">噪声过滤</p>
                          </div>
                          <div className="rounded-xl bg-white p-2.5 text-center ring-1 ring-emerald-200/70">
                            <p className="tnum text-[16px] font-semibold text-rose-600">
                              {llmTask.stats.failed}
                            </p>
                            <p className="text-[11px] text-slate-500">失败</p>
                          </div>
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => void downloadLLMResult()}
                        className="sf-btn-primary w-full"
                      >
                        <Download size={15} />
                        下载改写结果 CSV ({llmTask.output_count} 条)
                      </button>
                    </div>
                  )}

                  {llmTask.status === 'error' && (
                    <div className="flex items-center gap-2 text-[13px] text-rose-700">
                      <X size={16} />
                      <span>{llmTask.error || '改写任务失败'}</span>
                    </div>
                  )}
                </div>
              )}

              {/* Data Source */}
              <section className="rounded-2xl border border-slate-200/85 bg-white p-5 shadow-card">
                <h2 className="mb-3.5 flex items-center gap-2 text-[14px] font-semibold text-slate-900">
                  <Database size={16} className="text-cobalt-600" />
                  数据来源
                </h2>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <button
                    type="button"
                    aria-pressed={dataSource === 'reviewed'}
                    onClick={() => setDataSource('reviewed')}
                    className={cn(
                      'rounded-xl border p-4 text-left transition-all',
                      dataSource === 'reviewed'
                        ? 'border-cobalt-500 bg-cobalt-50/50 ring-2 ring-cobalt-500/15'
                        : 'border-slate-200 bg-white hover:border-slate-300',
                    )}
                  >
                    <div className="flex items-center justify-between">
                      <span className="flex items-center gap-2 text-[13.5px] font-semibold text-slate-900">
                        <Database size={15} className="text-cobalt-600" />
                        已审核语料
                      </span>
                      {dataSource === 'reviewed' && <Check size={15} className="text-cobalt-600" />}
                    </div>
                    <p className="mt-1 text-[12px] text-slate-500">
                      包含审核通过的对话，可同时合并自建语料。
                    </p>
                  </button>

                  <button
                    type="button"
                    aria-pressed={dataSource === 'custom'}
                    onClick={() => setDataSource('custom')}
                    className={cn(
                      'rounded-xl border p-4 text-left transition-all',
                      dataSource === 'custom'
                        ? 'border-cobalt-500 bg-cobalt-50/50 ring-2 ring-cobalt-500/15'
                        : 'border-slate-200 bg-white hover:border-slate-300',
                    )}
                  >
                    <div className="flex items-center justify-between">
                      <span className="flex items-center gap-2 text-[13.5px] font-semibold text-slate-900">
                        <Database size={15} className="text-indigo-600" />
                        仅自建语料
                      </span>
                      {dataSource === 'custom' && <Check size={15} className="text-cobalt-600" />}
                    </div>
                    <p className="mt-1 text-[12px] text-slate-500">
                      导出已启用的手动样本和已入库的 AI 生成样本。
                    </p>
                  </button>
                </div>
                {dataSource === 'reviewed' ? (
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-slate-100 pt-3">
                    <label className="flex min-h-11 items-center gap-2 text-sm text-slate-800">
                      <input type="checkbox" checked={config.include_custom}
                        onChange={(event) => setConfig((prev) => ({ ...prev, include_custom: event.target.checked }))} />
                      同时包含已启用的自建语料
                    </label>
                    <Link to={WEFLOW_REVIEW_PATH} className="sf-btn-ghost min-h-11 px-2 text-cobalt-700">
                      审核微信语料 <ArrowRight size={15} aria-hidden />
                    </Link>
                  </div>
                ) : (
                  <Link to={buildViewPath('custom')} className="sf-btn-ghost mt-2 min-h-11 px-2 text-cobalt-700">
                    管理自建语料 <ArrowRight size={15} aria-hidden />
                  </Link>
                )}
              </section>

              {/* Export Format */}
              <section className="rounded-2xl border border-slate-200/85 bg-white p-5 shadow-card">
                <h2 className="mb-3.5 flex items-center gap-2 text-[14px] font-semibold text-slate-900">
                  <FileJson size={16} className="text-cobalt-600" />
                  导出格式
                </h2>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {FORMATS.map((format) => {
                    const active = config.format === format.id
                    return (
                      <button
                        key={format.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setConfig((prev) => ({ ...prev, format: format.id }))}
                        className={cn(
                          'rounded-xl border p-3.5 text-left transition-all',
                          active
                            ? 'border-cobalt-500 bg-cobalt-50/50 ring-2 ring-cobalt-500/15'
                            : 'border-slate-200 bg-white hover:border-slate-300',
                        )}
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-[13.5px] font-semibold text-slate-900">
                            {format.name}
                          </span>
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-500">
                            .{format.extension}
                          </span>
                        </div>
                        <p className="mt-1.5 text-[12px] text-slate-500">{format.description}</p>
                      </button>
                    )
                  })}
                </div>

                {/* RAG Mode Sub-config */}
                {usesRagProcessing && (
                  <div className="mt-5 space-y-3 border-t border-slate-100 pt-4">
                    <h3 className="flex items-center gap-1.5 text-[13px] font-semibold text-slate-800">
                      <Sparkles size={14} className="text-emerald-600" />
                      RAG 知识库清洗模式
                    </h3>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {[
                        { id: 'distill', name: '知识蒸馏（推荐）', desc: '按意图聚合提炼标准知识，并合并手写知识库' },
                        { id: 'rule', name: '规则清洗', desc: '快速去重、过滤噪声并补齐检索元数据' },
                        { id: 'llm', name: '模型改写', desc: '逐条由大模型改写为问答对（后台异步执行）' },
                        { id: 'raw', name: '原始数据', desc: '保留原样直接导出，不做清洗变换' },
                      ].map((mode) => {
                        const active = config.rag_mode === mode.id
                        return (
                          <button
                            key={mode.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() => setConfig((prev) => ({ ...prev, rag_mode: mode.id }))}
                            className={cn(
                              'rounded-xl border p-3 text-left transition-all',
                              active
                                ? 'border-emerald-500 bg-emerald-50/50 ring-1 ring-emerald-500/20'
                                : 'border-slate-200 bg-slate-50/40 hover:border-slate-300',
                            )}
                          >
                            <span className="text-[13px] font-semibold text-slate-900">
                              {mode.name}
                            </span>
                            <p className="mt-0.5 text-[11.5px] text-slate-500">{mode.desc}</p>
                          </button>
                        )
                      })}
                    </div>

                    {config.rag_mode === 'distill' && (
                      <div className="space-y-3 rounded-xl border border-cobalt-200/80 bg-cobalt-50/40 p-3.5">
                        <div className="flex items-center justify-between gap-3">
                          <div>
                            <p className="text-[13px] font-medium text-slate-900">合并标准知识条目</p>
                            <p className="text-[11.5px] text-slate-500">
                              将系统内置的手写知识一起导出
                            </p>
                          </div>
                          <ToggleSwitch
                            label="合并标准知识条目"
                            checked={config.distill_include_kb}
                            onChange={() =>
                              setConfig((p) => ({ ...p, distill_include_kb: !p.distill_include_kb }))
                            }
                          />
                        </div>
                        <div className="flex items-center justify-between gap-3">
                          <div>
                            <p className="text-[13px] font-medium text-slate-900">展开问法变体</p>
                            <p className="text-[11.5px] text-slate-500">
                              每个 variant 独立成行，提升火山引擎知识库召回率
                            </p>
                          </div>
                          <ToggleSwitch
                            label="展开问法变体"
                            checked={config.distill_expand_variants}
                            onChange={() =>
                              setConfig((p) => ({
                                ...p,
                                distill_expand_variants: !p.distill_expand_variants,
                              }))
                            }
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </section>

              <section className="rounded-2xl border border-slate-200/85 bg-white p-5 shadow-card">
                  <h2 className="mb-3 flex items-center gap-2 text-[14px] font-semibold text-slate-900">
                    <Filter size={15} className="text-cobalt-600" />
                    内容分类筛选
                    <span className="text-[12px] font-normal text-slate-400">（不选则默认全部）</span>
                  </h2>
                  <div className="flex flex-wrap gap-2">
                    {CATEGORIES.map((cat) => {
                      const active = config.categories.includes(cat.id)
                      return (
                        <button
                          key={cat.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => toggleCategory(cat.id)}
                          className={cn(
                            'rounded-lg border px-3 py-1.5 text-[12.5px] font-medium transition-colors',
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
              </section>

              {includesSystemPrompt && (
                <section className="rounded-2xl border border-slate-200/85 bg-white p-5 shadow-card">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h2 className="text-[14px] font-semibold text-slate-900">包含系统提示词</h2>
                      <p className="mt-1 text-xs text-slate-500">在对话开头添加与分类对应的角色提示词。</p>
                    </div>
                    <ToggleSwitch
                      label="包含系统提示词"
                      checked={config.include_system_prompt}
                      onChange={() =>
                        setConfig((p) => ({ ...p, include_system_prompt: !p.include_system_prompt }))
                      }
                    />
                  </div>
                </section>
              )}

              {error && (
                <div
                  role="alert"
                  className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-[13px] text-rose-700"
                >
                  <AlertCircle size={15} className="shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              {tosResult && tosResult.success && (
                <div className="flex items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50/70 p-4">
                  <Cloud size={18} className="mt-0.5 shrink-0 text-emerald-600" />
                  <div>
                    <p className="text-[13.5px] font-semibold text-emerald-800">
                      已同步上传至 TOS 对象存储
                    </p>
                    <p className="mt-0.5 break-all font-mono text-[12px] text-emerald-700">
                      {tosResult.key}
                    </p>
                    <p className="mt-0.5 text-[11.5px] text-emerald-600">
                      火山引擎知识库可直接从 TOS 导入此文件
                    </p>
                  </div>
                </div>
              )}

              {/* Primary Action Bar */}
              <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => void handlePreview()}
                  disabled={loading}
                  className="sf-btn-secondary h-10 px-5"
                >
                  {loading ? <Loader2 size={15} className="animate-spin" /> : <Eye size={15} />}
                  <span>预览样本</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleExport()}
                  disabled={exporting}
                  className="sf-btn-primary h-10 px-6"
                >
                  {exporting ? (
                    <Loader2 size={15} className="animate-spin" />
                  ) : (
                    <Download size={15} />
                  )}
                  <span>{exportButtonLabel}</span>
                </button>
              </div>
            </div>
          ) : (
            /* Step 2: Preview View */
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <button type="button" onClick={() => setStep('config')} className="sf-btn-secondary">
                  <ArrowLeft size={14} /> 返回参数配置
                </button>
                {preview && preview.statistics.total > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleExport()}
                    disabled={exporting}
                    className="sf-btn-primary"
                  >
                    {exporting ? (
                      <Loader2 size={15} className="animate-spin" />
                    ) : (
                      <Download size={15} />
                    )}
                    <span>
                      {usesRagProcessing && config.rag_mode === 'llm'
                        ? '启动 LLM 改写'
                        : usesRagProcessing && config.rag_mode === 'distill'
                          ? '蒸馏并导出'
                          : '确认导出'}
                    </span>
                  </button>
                )}
              </div>

              {preview && (
                <>
                  {preview.statistics.total === 0 && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-[13px] text-amber-800">
                      <p className="font-medium">
                        没有符合条件的可导出语料。
                      </p>
                      <p className="mt-1 text-[12px] text-amber-700">
                        {config.categories.length > 0 ? '可以清空内容分类筛选后重试。'
                          : dataSource === 'custom' ? '请先添加或启用自建样本。' : '请先审核导入的对话，或合并已启用的自建语料。'}
                      </p>
                      <Link className="mt-2 inline-flex min-h-11 items-center gap-1.5 font-medium underline"
                        to={dataSource === 'custom' ? buildViewPath('custom') : WEFLOW_REVIEW_PATH}>
                        {dataSource === 'custom' ? '管理自建语料' : '审核微信语料'} <ArrowRight size={14} aria-hidden />
                      </Link>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <MetricTile label="候选样本" value={preview.statistics.total} tone="cobalt" />
                    <MetricTile label="当前预览条数" value={preview.preview.length} />
                    <MetricTile label="语料来源" value={sourceLabel} />
                  </div>

                  {preview.statistics.distill && (
                    <div className="rounded-2xl border border-slate-200/85 bg-white p-5 shadow-card">
                      <h3 className="mb-3 flex items-center gap-1.5 text-[13.5px] font-semibold text-slate-900">
                        <Sparkles size={15} className="text-cobalt-600" />
                        知识蒸馏统计
                      </h3>
                      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                        {[
                          ['输入', preview.statistics.distill.input, 'text-slate-900'],
                          ['分组', preview.statistics.distill.groups, 'text-cobalt-700'],
                          ['蒸馏', preview.statistics.distill.distilled, 'text-emerald-600'],
                          ['手写合并', preview.statistics.distill.manual_entries, 'text-indigo-600'],
                          ['最终输出', preview.statistics.distill.output, 'text-emerald-700'],
                        ].map(([label, val, tone]) => (
                          <div
                            key={label as string}
                            className="rounded-xl border border-slate-100 bg-slate-50/80 p-3 text-center"
                          >
                            <p className={cn('tnum text-[18px] font-semibold', tone as string)}>
                              {val as number}
                            </p>
                            <p className="mt-0.5 text-[11px] text-slate-500">{label as string}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {preview.statistics.rag_quality && (
                    <div className="rounded-2xl border border-slate-200/85 bg-white p-5 shadow-card">
                      <h3 className="mb-3 flex items-center gap-1.5 text-[13.5px] font-semibold text-slate-900">
                        <Sparkles size={15} className="text-emerald-600" />
                        RAG 质量分析
                      </h3>
                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <div className="rounded-xl bg-slate-50/80 p-3.5">
                          <p className="mb-2 text-[11.5px] font-semibold text-slate-500">内容形态</p>
                          <div className="space-y-1.5">
                            {Object.entries(
                              preview.statistics.rag_quality.by_content_type || {},
                            ).map(([k, v]) => (
                              <div key={k} className="flex items-center justify-between text-[12.5px]">
                                <span className="text-slate-600">{k}</span>
                                <span className="tnum font-semibold text-slate-900">{v as number}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                        <div className="rounded-xl bg-slate-50/80 p-3.5">
                          <p className="mb-2 text-[11.5px] font-semibold text-slate-500">置信度分桶</p>
                          <div className="space-y-1.5">
                            {Object.entries(
                              preview.statistics.rag_quality.by_confidence || {},
                            ).map(([k, v]) => (
                              <div key={k} className="flex items-center justify-between text-[12.5px]">
                                <span className="text-slate-600">{k}</span>
                                <span className="tnum font-semibold text-slate-900">{v as number}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>
                      <div className="tnum mt-3 flex flex-wrap gap-4 border-t border-slate-100 pt-3 text-[12px] text-slate-500">
                        <span>
                          Source 覆盖：
                          <strong className="text-slate-800">
                            {preview.statistics.rag_quality.source_coverage}
                          </strong>
                        </span>
                        <span>
                          Tags 覆盖：
                          <strong className="text-slate-800">
                            {preview.statistics.rag_quality.tags_coverage}
                          </strong>
                        </span>
                      </div>
                    </div>
                  )}

                  {preview.statistics.by_category &&
                    Object.keys(preview.statistics.by_category).length > 0 && (
                      <div className="rounded-2xl border border-slate-200/85 bg-white p-5 shadow-card">
                        <h3 className="mb-3 text-[13.5px] font-semibold text-slate-900">类别分布</h3>
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                          {Object.entries(preview.statistics.by_category).map(([key, value]) => (
                            <div
                              key={key}
                              className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-[12.5px]"
                            >
                              <span className="text-slate-600">
                                {CATEGORIES.find((c) => c.id === key)?.name || key}
                              </span>
                              <span className="tnum font-semibold text-slate-900">{value}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                  {/* Sample Preview JSON */}
                  <div className="rounded-2xl border border-slate-200/85 bg-white p-5 shadow-card">
                    <h3 className="mb-3 text-[13.5px] font-semibold text-slate-900">导出样本预览</h3>
                    <div className="max-h-[420px] space-y-3 overflow-y-auto">
                      {preview.preview.map((item, index) => (
                        <div
                          key={index}
                          className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5"
                        >
                          <div className="mb-2 flex flex-wrap items-center gap-1.5">
                            <span className="rounded-md bg-cobalt-50 px-2 py-0.5 text-[11px] font-semibold text-cobalt-700">
                              {item.category || 'unknown'}
                            </span>
                            {item.content_type && (
                              <span className="rounded-md bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                                {item.content_type}
                              </span>
                            )}
                            {item.confidence && (
                              <span className="rounded-md bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-700">
                                {item.confidence}
                              </span>
                            )}
                            <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                              {item.quality || 'medium'}
                            </span>
                          </div>
                          <pre className="overflow-x-auto whitespace-pre-wrap font-mono text-[12px] leading-relaxed text-slate-800">
                            {JSON.stringify(
                              item.question
                                ? {
                                    question: item.question,
                                    answer: item.answer,
                                    category: item.category,
                                  }
                                : item.conversations?.slice(0, 3) || item,
                              null,
                              2,
                            )}
                          </pre>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
