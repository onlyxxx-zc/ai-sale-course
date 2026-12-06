import { useEffect, useId, useRef, useState, type DragEvent } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { AlertCircle, CheckCircle2, Eye, EyeOff, FileJson, Link2, Loader2, Search, Upload, X } from 'lucide-react'
import { Link } from 'react-router-dom'
import {
  fetchWeFlowApiSessions, getLatestWeFlowVoiceJob, getWeFlowVoiceJob, importWeFlowFiles, startWeFlowVoiceJob, syncWeFlowApiSessions,
  type WeFlowApiSessionItem, type WeFlowImportStats, type WeFlowSyncOptions, type WeFlowVoiceJob,
} from '../api'
import { useToast } from '../contexts/ToastContext'
import { useAuth } from '../contexts/AuthContext'
import { WEFLOW_REVIEW_PATH } from '../appRoutes'
import { cn, formatDateTime } from '../utils'
import { forgetWeFlowCredential, readSavedWeFlowAddress, readSavedWeFlowToken, saveWeFlowCredential } from './weflowCredential'

interface WeFlowImportModalProps {
  isOpen: boolean
  onClose: () => void
  onImported: (stats: WeFlowImportStats) => Promise<void> | void
  onVoiceFinished: () => void
}

type ImportMode = 'file' | 'api'
type Pending = 'connect' | 'more' | 'import' | 'forget' | 'voice' | null
const DEFAULT_URL = 'http://127.0.0.1:5031'
const URL_STORAGE_KEY = 'weflow_api_base_url'
const VOICE_ISSUES: Record<string, string> = {
  upstream: 'WeFlow 附件读取失败',
  unmatched: '找不到对应的语音记录',
  no_audio: 'WeFlow 未提供可用音频',
  no_speech: '未识别到可读文字',
  recognition: '本机处理失败',
  record_changed: '消息已删除或已有转写',
}

function dateInputValue(date: Date) {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function dateBoundary(value: string, followingDay = false): number | undefined {
  if (!value) return undefined
  const date = new Date(`${value}T00:00:00`)
  if (followingDay) date.setDate(date.getDate() + 1)
  return date.getTime() / 1000
}

function getError(error: unknown, fallback: string) {
  const err = error as { response?: { data?: { detail?: unknown } }; message?: string }
  const detail = err?.response?.data?.detail
  return typeof detail === 'string' ? detail : err?.message || fallback
}

export default function WeFlowImportModal({ isOpen, onClose, onImported, onVoiceFinished }: WeFlowImportModalProps) {
  const id = useId()
  const { showSuccess } = useToast()
  const { user } = useAuth()
  const credentialOwner = user ? JSON.stringify([user.id, user.username]) : ''
  const trigger = useRef<HTMLElement | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const [mode, setMode] = useState<ImportMode>('api')
  const [files, setFiles] = useState<File[]>([])
  const [url, setUrl] = useState(() => {
    try { return localStorage.getItem(URL_STORAGE_KEY) || DEFAULT_URL } catch { return DEFAULT_URL }
  })
  const [token, setToken] = useState('')
  const [tokenVisible, setTokenVisible] = useState(false)
  const [credentialStorageAvailable, setCredentialStorageAvailable] = useState(false)
  const [savedAddress, setSavedAddress] = useState<string>()
  const [rememberToken, setRememberToken] = useState(false)
  const [pending, setPending] = useState<Pending>(null)
  const [error, setError] = useState('')
  const [sessions, setSessions] = useState<WeFlowApiSessionItem[] | null>(null)
  const [cursor, setCursor] = useState<string>()
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')
  const [privateOnly, setPrivateOnly] = useState(false)
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [selfNames, setSelfNames] = useState('')
  const [limit, setLimit] = useState(500)
  const [autoPreprocess, setAutoPreprocess] = useState(true)
  const [autoVoice, setAutoVoice] = useState(true)
  const [voiceJob, setVoiceJob] = useState<WeFlowVoiceJob | null>(null)
  const lastVoiceOptions = useRef<Omit<WeFlowSyncOptions, 'token'> | null>(null)
  const [result, setResult] = useState<{ message: string; warnings: string[] } | null>(null)
  const refreshVoice = useRef(onVoiceFinished)
  refreshVoice.current = onVoiceFinished
  const activeVoiceId = voiceJob?.status === 'running' ? voiceJob.id : undefined
  useEffect(() => {
    if (!isOpen || !credentialOwner) return
    let active = true
    void getLatestWeFlowVoiceJob().then((job) => {
      if (active && job) setVoiceJob((current) => current ?? job)
    }).catch(() => { /* An unavailable status check does not block importing. */ })
    return () => { active = false }
  }, [isOpen, credentialOwner])

  useEffect(() => {
    if (!activeVoiceId) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const next = await getWeFlowVoiceJob(activeVoiceId)
        if (!active) return
        setVoiceJob(next)
        if (next.status !== 'running') {
          if (next.transcribed) refreshVoice.current()
          return
        }
      } catch (err) {
        if (!active) return
        if ((err as { response?: { status?: number } }).response?.status === 404) {
          setVoiceJob((job) => job && { ...job, status: 'failed', error: '上次转写任务已结束或中断，可重新导入同一批会话。' })
          return
        }
      }
      if (active) timer = setTimeout(poll, 2500)
    }
    void poll()
    return () => { active = false; clearTimeout(timer) }
  }, [activeVoiceId])

  useEffect(() => {
    if (!isOpen || !credentialOwner) return
    let active = true
    readSavedWeFlowAddress(credentialOwner).then((address) => {
      if (!active) return
      setSavedAddress(address)
      setCredentialStorageAvailable(true)
    }).catch(() => {
      if (!active) return
      setSavedAddress(undefined)
      setCredentialStorageAvailable(false)
    })
    return () => { active = false }
  }, [isOpen, credentialOwner])

  const isFileMode = mode === 'file'
  const baseUrl = url.trim() || DEFAULT_URL
  const typedToken = token.trim()
  const hasSavedToken = baseUrl === savedAddress
  const canRetryVoice = voiceJob && !activeVoiceId && lastVoiceOptions.current?.base_url === baseUrl
    && (voiceJob.status === 'failed' || voiceJob.failed > 0 || voiceJob.unavailable > 0)
  const keyword = query.trim().toLowerCase()
  const visible = (sessions ?? []).filter((session) =>
    (!privateOnly || !session.is_chatroom) &&
    (!keyword || [session.display_name, session.session_id].some((v) => v.toLowerCase().includes(keyword))),
  )
  const dateError = !!(start && end && start > end)
  const canImport = !pending && (isFileMode ? files.length > 0 : checked.size > 0 && !dateError)
  const allVisibleChecked = visible.length > 0 && visible.every((session) => checked.has(session.session_id))
  const selectionHint = isFileMode
    ? files.length ? `已选 ${files.length} 个文件` : '先选择要导入的导出文件'
    : checked.size ? `已选 ${checked.size} 个会话` : '先读取并勾选要导入的会话'

  const clearFeedback = () => {
    setError('')
    setResult(null)
  }

  const clearSource = () => {
    setSessions(null)
    setCursor(undefined)
    setChecked(new Set())
    setQuery('')
    clearFeedback()
  }

  const addFiles = (incoming: FileList | File[]) => {
    const accepted = Array.from(incoming).filter((file) => /\.(json|jsonl|csv)$/i.test(file.name))
    if (!accepted.length) {
      setError('请选择 WeFlow 导出的 JSON、JSONL 或 CSV 文件。')
      return
    }
    clearFeedback()
    setFiles(Array.from(new Map([...files, ...accepted].map((file) =>
      [`${file.name}-${file.size}-${file.lastModified}`, file],
    )).values()))
  }

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    if (!pending && event.dataTransfer.files.length) addFiles(event.dataTransfer.files)
  }

  const connectionToken = async () => {
    if (typedToken) return typedToken
    try {
      const savedToken = await readSavedWeFlowToken(credentialOwner, baseUrl)
      if (savedToken) return savedToken
      setSavedAddress(await readSavedWeFlowAddress(credentialOwner))
    } catch {
      throw new Error('无法读取已保存的凭证，请重新填写 Token。')
    }
    throw new Error('当前地址没有已保存的凭证，请填写 Token。')
  }

  const clearSavedToken = async () => {
    setPending('forget')
    try {
      await forgetWeFlowCredential(credentialOwner)
      setSavedAddress(undefined)
      setRememberToken(false)
      setToken('')
      setTokenVisible(false)
      clearSource()
    } catch {
      setError('无法清除已保存的凭证，请重试。')
    } finally {
      setPending(null)
    }
  }

  const loadSessions = async (more = false) => {
    if (!more) clearSource()
    setError('')
    setPending(more ? 'more' : 'connect')
    try {
      const response = await fetchWeFlowApiSessions({
        base_url: baseUrl, token: await connectionToken(), limit: 200, paginated: true,
        cursor: more ? cursor : undefined,
      })
      try { localStorage.setItem(URL_STORAGE_KEY, baseUrl) } catch { /* storage unavailable */ }
      setSessions((prev) => Array.from(new Map([...(more ? prev ?? [] : []), ...response.sessions]
        .map((session) => [session.session_id, session])).values()))
      setCursor(response.next_cursor || undefined)
      if (!more && typedToken && rememberToken && credentialStorageAvailable) {
        try {
          await saveWeFlowCredential(credentialOwner, baseUrl, typedToken)
          setSavedAddress(baseUrl)
          setToken('')
          setTokenVisible(false)
          setRememberToken(false)
        } catch {
          setError('已读取会话，但浏览器未能保存凭证。')
        }
      }
    } catch (e) {
      setError(getError(e, '读取会话失败，请重试。'))
    } finally {
      setPending(null)
    }
  }

  const toggleVisible = () => setChecked((prev) => {
    const next = new Set(prev)
    for (const session of visible) {
      if (allVisibleChecked) next.delete(session.session_id)
      else next.add(session.session_id)
    }
    return next
  })

  const setRecent = (days: number) => {
    const today = new Date()
    setEnd(dateInputValue(today))
    today.setDate(today.getDate() - days + 1)
    setStart(dateInputValue(today))
  }

  const runImport = async () => {
    if (!canImport) return
    setPending('import')
    clearFeedback()
    if (!activeVoiceId) setVoiceJob(null)
    try {
      const fileResponse = isFileMode ? await importWeFlowFiles(files, {
        selfNames, skipGroups: false, autoPreprocess,
      }) : null
      const apiOptions = isFileMode ? null : {
        base_url: baseUrl, token: await connectionToken(),
        sessions: (sessions ?? []).filter((s) => checked.has(s.session_id))
          .map(({ session_id, display_name, is_chatroom }) => ({ session_id, display_name, is_chatroom })),
        self_names: selfNames, limit_per_session: limit, auto_preprocess: autoPreprocess,
        start_time: dateBoundary(start), end_time: dateBoundary(end, true),
      }
      const response = apiOptions ? await syncWeFlowApiSessions(apiOptions) : fileResponse!
      const fileWarnings = (fileResponse?.files ?? [])
        .filter((file) => file.error || !file.parsed)
        .map((file) => `${file.filename}：没有导入可识别的聊天记录`)
      if (fileResponse && !fileWarnings.length) setFiles([])
      setResult({ message: response.message, warnings: [...(response.stats.errors ?? []), ...fileWarnings] })
      showSuccess(response.message)
      if (response.stats.messages_inserted || response.stats.voice_transcripts_imported) await onImported(response.stats)
      if (apiOptions && autoVoice && !activeVoiceId) {
        try {
          await launchVoiceJob(apiOptions)
        } catch (e) {
          setError(getError(e, '聊天已同步，但未能启动语音转写。'))
        }
      }
    } catch (e) {
      setError(getError(e, '导入失败，请重试。'))
    } finally {
      setPending(null)
    }
  }

  const launchVoiceJob = async ({ token, ...options }: WeFlowSyncOptions) => {
    lastVoiceOptions.current = options
    const { id: jobId } = await startWeFlowVoiceJob({ ...options, token })
    setVoiceJob({ id: jobId, status: 'running', total: 0, transcribed: 0, unavailable: 0, failed: 0 })
  }

  const retryVoice = async () => {
    const options = lastVoiceOptions.current
    if (!options || pending || activeVoiceId) return
    setPending('voice')
    setError('')
    try {
      await launchVoiceJob({ ...options, token: await connectionToken() })
    } catch (error) {
      setError(getError(error, '无法重试本批语音。'))
    } finally {
      setPending(null)
    }
  }

  return (
    <Dialog.Root open={isOpen} onOpenChange={(open) => { if (!open && !pending) onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[2px]" />
        <Dialog.Content
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100dvh-1rem)] w-[calc(100%-1rem)] max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-popover outline-none"
          onOpenAutoFocus={() => { trigger.current = document.activeElement as HTMLElement | null }}
          onCloseAutoFocus={(e) => {
            e.preventDefault()
            const target = trigger.current?.isConnected ? trigger.current : document.getElementById('chat-import-trigger')
            target?.focus()
          }}
        >
          <header className="flex items-start justify-between gap-4 border-b border-slate-200 px-4 py-4 sm:px-6">
            <div>
              <Dialog.Title className="text-lg font-semibold text-slate-900">导入聊天记录</Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-slate-600">
                {isFileMode ? '按导出文件中的内容导入。需要限定联系人或日期时，请先在 WeFlow 里选好再导出。'
                  : '从 WeFlow 读取会话，选好联系人和日期后再导入。'}
              </Dialog.Description>
            </div>
            <Dialog.Close disabled={pending !== null} className="sf-icon-btn shrink-0" aria-label="关闭导入窗口">
              <X size={18} aria-hidden />
            </Dialog.Close>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
            <fieldset className="min-w-0 space-y-4" disabled={pending !== null}>
              <legend className="sr-only">导入设置</legend>
              <div className="grid grid-cols-2 gap-2" role="group" aria-label="记录来源">
                {([
                  ['api', '直连 WeFlow', Link2],
                  ['file', '上传导出文件', FileJson],
                ] as const).map(([value, label, Icon]) => (
                  <button type="button" key={value} aria-pressed={mode === value}
                    onClick={() => { if (mode !== value) { setMode(value); clearFeedback() } }}
                    className={cn('min-h-11 justify-center', mode === value ? 'sf-btn-primary' : 'sf-btn-secondary')}>
                    <Icon size={16} aria-hidden /> {label}
                  </button>
                ))}
              </div>

              {mode === 'api' ? (
                <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                  <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                    <label className="block min-w-0 text-sm font-medium text-slate-700">
                      服务地址
                      <input className="sf-input mt-1 w-full" value={url} onChange={(e) => { setUrl(e.target.value); clearSource() }} />
                    </label>
                    <div className="min-w-0">
                      <label htmlFor={`${id}-token`} className="block text-sm font-medium text-slate-700">API Token</label>
                      <div className="relative mt-1">
                        <input id={`${id}-token`} className={cn('sf-input w-full', token && 'pr-10')} type={tokenVisible ? 'text' : 'password'}
                          autoComplete="off" value={token} placeholder={hasSavedToken ? '凭证已保存，可直接连接' : '粘贴应用授权中的 Token'}
                          onChange={(e) => { setToken(e.target.value); clearSource() }} />
                        {token && <button type="button" className="sf-icon-btn absolute inset-y-0 right-0.5"
                          onClick={() => setTokenVisible((prev) => !prev)} aria-label={tokenVisible ? '隐藏 Token' : '显示 Token'}>
                          {tokenVisible ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
                        </button>}
                      </div>
                    </div>
                  </div>
                  {credentialStorageAvailable && <div className="flex flex-wrap items-center gap-x-4 text-sm text-slate-700">
                    {(!hasSavedToken || typedToken) && <label className="flex min-h-11 items-center gap-2">
                      <input type="checkbox" checked={rememberToken} onChange={(e) => setRememberToken(e.target.checked)} />
                      连接成功后记住凭证
                    </label>}
                    {savedAddress && <button type="button" className="sf-btn-ghost min-h-11" onClick={() => void clearSavedToken()}>
                      清除已保存的凭证
                    </button>}
                  </div>}
                  <p className="text-xs leading-relaxed text-slate-600">在 WeFlow-Lite 的集成中心启用本地服务，应用授权需允许「会话列表」和「消息分页」。</p>
                  <button type="button" className="sf-btn-secondary min-h-11" disabled={!typedToken && !hasSavedToken} onClick={() => void loadSessions()}>
                    {pending === 'connect' ? <><Loader2 size={16} className="animate-spin" aria-hidden /> 正在读取会话…</> : '连接并拉取会话'}
                  </button>
                </div>
              ) : (
                <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
                  <input ref={fileInput} type="file" accept=".json,.jsonl,.csv" multiple className="hidden"
                    onChange={(e) => { if (e.target.files?.length) addFiles(e.target.files); e.target.value = '' }} />
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" className="sf-btn-secondary min-h-11" onClick={() => fileInput.current?.click()}>
                      <Upload size={16} aria-hidden /> 选择导出文件
                    </button>
                    <span className="text-xs text-slate-600">也可拖入文件，支持 JSON、JSONL、CSV。</span>
                  </div>
                  {files.length > 0 && (
                    <ul className="max-h-28 space-y-1 overflow-auto text-sm">
                      {files.map((file, index) => (
                        <li key={`${file.name}-${index}`} className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-3 py-1">
                          <span className="min-w-0 break-words">{file.name}</span>
                          <button type="button" className="sf-icon-btn shrink-0" aria-label={`移除文件 ${file.name}`}
                            onClick={() => { setFiles(files.filter((_, i) => i !== index)); clearFeedback() }}><X size={16} aria-hidden /></button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {!isFileMode && sessions && (
                <section aria-label="选择联系人或群聊" className="space-y-2.5 rounded-xl border border-slate-200 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-900">选择联系人或群聊</h3>
                    <span className="text-xs text-slate-600" aria-live="polite">已加载 {sessions.length} 个 · 已选 {checked.size} 个</span>
                  </div>
                  <div className="relative">
                    <Search size={16} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
                    <input className="sf-input w-full pl-9" type="search" aria-label="搜索联系人或群聊" placeholder="输入联系人昵称、群聊名或微信 ID"
                      value={query} onChange={(e) => setQuery(e.target.value)} />
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-700">
                    <label className="inline-flex min-h-10 items-center gap-2">
                      <input type="checkbox" checked={privateOnly} onChange={(e) => setPrivateOnly(e.target.checked)} /> 仅看私聊
                    </label>
                    <button type="button" disabled={!visible.length} onClick={toggleVisible} className="sf-btn-ghost">
                      {allVisibleChecked ? '取消勾选当前结果' : '勾选当前结果'}
                    </button>
                    {checked.size > 0 && <button type="button" className="sf-btn-ghost" onClick={() => setChecked(new Set())}>清空已选</button>}
                  </div>
                  {visible.length ? (
                    <div className="max-h-56 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
                      {visible.map((session) => (
                        <label key={session.session_id} className={cn('flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 hover:bg-slate-50',
                          checked.has(session.session_id) && 'bg-cobalt-50/60')}>
                          <input type="checkbox" className="shrink-0" checked={checked.has(session.session_id)}
                            onChange={(e) => {
                              const selected = e.target.checked
                              setChecked((prev) => {
                                const next = new Set(prev)
                                if (selected) next.add(session.session_id)
                                else next.delete(session.session_id)
                                return next
                              })
                            }} />
                          <span className="min-w-0 flex-1">
                            <span className="block break-words text-sm font-medium text-slate-900">
                              {session.display_name}{session.is_chatroom ? ' · 群聊' : ''}
                            </span>
                            {session.display_name !== session.session_id && <span className="block break-all text-xs text-slate-600">{session.session_id}</span>}
                          </span>
                          {session.last_time > 0 && <span className="hidden shrink-0 text-xs text-slate-600 sm:inline">{formatDateTime(session.last_time)}</span>}
                        </label>
                      ))}
                    </div>
                  ) : (
                    <p className="rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-600">
                      {cursor ? '已加载的会话中没有匹配结果，可以继续加载。' : sessions.length ? '没有匹配的联系人或群聊。' : '没有可读取的会话，请检查应用授权范围。'}
                    </p>
                  )}
                  {cursor && <button type="button" className="sf-btn-secondary min-h-11" onClick={() => void loadSessions(true)}>
                    {pending === 'more' ? '正在加载…' : '加载更多会话'}
                  </button>}
                </section>
              )}

              {!isFileMode && <section aria-labelledby={`${id}-period-title`} className="space-y-2.5 rounded-xl border border-slate-200 p-3.5">
                <h3 id={`${id}-period-title`} className="text-sm font-semibold text-slate-900">选择日期范围</h3>
                <div className="flex flex-wrap gap-2" role="group" aria-label="快捷日期">
                  {[7, 30, 90].map((days) => (
                    <button type="button" className="sf-btn-secondary" key={days} onClick={() => setRecent(days)}>近 {days} 天</button>
                  ))}
                  <button type="button" className="sf-btn-ghost" onClick={() => { setStart(''); setEnd('') }}>不限日期</button>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <label className="min-w-0 text-sm text-slate-700">
                    开始日期
                    <input className="sf-input mt-1 w-full min-w-0" type="date" value={start} max={end || undefined}
                      aria-invalid={dateError} aria-describedby={dateError ? `${id}-dates-error` : undefined} onChange={(e) => setStart(e.target.value)} />
                  </label>
                  <label className="min-w-0 text-sm text-slate-700">
                    结束日期
                    <input className="sf-input mt-1 w-full min-w-0" type="date" value={end} min={start || undefined}
                      aria-invalid={dateError} aria-describedby={dateError ? `${id}-dates-error` : undefined} onChange={(e) => setEnd(e.target.value)} />
                  </label>
                </div>
                {dateError ? <p id={`${id}-dates-error`} role="alert" className="text-sm text-rose-700">开始日期不能晚于结束日期。</p> :
                  <p className="text-xs leading-relaxed text-slate-600">
                    含开始和结束当天。留空按已有进度增量同步。
                  </p>}
              </section>}

              {!isFileMode && <div className="rounded-xl border border-slate-200 px-3.5 py-2">
                <label className="flex min-h-11 items-center gap-2 text-sm font-medium text-slate-800">
                  <input type="checkbox" checked={autoVoice} disabled={!!activeVoiceId}
                    onChange={(e) => setAutoVoice(e.target.checked)} />
                  导入时自动批量转写语音
                </label>
                <p className="pb-1 text-xs leading-relaxed text-slate-600">已有文字直接导入，其余有音频的语音在本机转写。可以关闭窗口，任务会继续。</p>
              </div>}

              <details className="rounded-xl border border-slate-200 px-3.5 py-2.5">
                <summary className="cursor-pointer text-sm font-medium text-slate-700">导入选项</summary>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <label className="min-w-0 text-sm text-slate-700">我方昵称 / 微信 ID（可选）
                    <input className="sf-input mt-1 w-full" value={selfNames} onChange={(e) => setSelfNames(e.target.value)} />
                  </label>
                  {mode === 'api' && <label className="min-w-0 text-sm text-slate-700">每个会话单次上限
                    <input className="sf-input mt-1 w-full" type="number" min={10} max={5000} value={limit}
                      onChange={(e) => setLimit(Math.min(5000, Math.max(10, Number(e.target.value) || 10)))} />
                  </label>}
                  <label className="flex items-center gap-2 text-sm text-slate-700 sm:col-span-2">
                    <input type="checkbox" checked={autoPreprocess} onChange={(e) => setAutoPreprocess(e.target.checked)} />
                    导入后自动清洗，进入暂存区审核
                  </label>
                </div>
              </details>
            </fieldset>
          </div>
          {(error || result || voiceJob) && <div className="max-h-40 shrink-0 space-y-2 overflow-y-auto px-4 pb-3 sm:px-6">
            {voiceJob && <div role="status" className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
              {voiceJob.status === 'running' ? (voiceJob.total
                ? `正在批量转写：已处理 ${voiceJob.transcribed + voiceJob.unavailable + voiceJob.failed} / ${voiceJob.total} 条`
                : '正在检查导入的语音…')
                : voiceJob.status === 'failed' ? voiceJob.error
                : voiceJob.total === 0 ? '没有需要补转写的语音。'
                : `语音处理结束：新增转写 ${voiceJob.transcribed} 条，未完成 ${voiceJob.unavailable + voiceJob.failed} 条。`}
              {voiceJob.status !== 'running' && !!voiceJob.issues && Object.keys(voiceJob.issues).length > 0 && (
                <p className="mt-1 text-xs text-slate-600">
                  {Object.entries(voiceJob.issues).map(([code, count]) => `${VOICE_ISSUES[code] || '未完成'} ${count} 条`).join('；')}
                </p>
              )}
              {canRetryVoice && <button type="button" className="sf-btn-secondary mt-2" disabled={pending !== null}
                onClick={() => void retryVoice()}>重试未完成的语音</button>}
            </div>}
            {error && <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">
              <AlertCircle size={17} aria-hidden className="shrink-0" />{error}
            </div>}
            {result && <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
              <p className="flex items-center gap-2 font-medium"><CheckCircle2 size={17} aria-hidden className="shrink-0" />{result.message}</p>
              {!pending && <Link className="mt-1 inline-flex min-h-11 items-center underline underline-offset-2"
                to={WEFLOW_REVIEW_PATH} onClick={onClose}>查看微信语料的清洗与审核</Link>}
              {result.warnings.map((warning, index) => <p key={index} className="mt-1 text-amber-800">{warning}</p>)}
            </div>}
          </div>}

          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-6">
            <span className="text-sm text-slate-600" aria-live="polite">
              {selectionHint}
            </span>
            <div className="ml-auto flex items-center gap-2">
              <Dialog.Close className="sf-btn-secondary min-h-11" disabled={pending !== null}>关闭</Dialog.Close>
              <button type="button" className="sf-btn-primary min-h-11" disabled={!canImport} onClick={() => void runImport()}>
                {pending === 'import' && <Loader2 size={16} className="animate-spin" aria-hidden />}
                {pending === 'import' ? '正在导入…' : isFileMode ? '导入文件' : '导入所选会话'}
              </button>
            </div>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
