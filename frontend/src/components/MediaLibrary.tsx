import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ArrowUpRight, FileText, RefreshCw, Search, Upload } from 'lucide-react'
import api, { submitMaterialAnalysis } from '../api'
import type { Material } from '../types'
import './mediaLibrary.css'

const LegacyMaterials = lazy(() => import('./MaterialView'))
const MediaSources = lazy(() => import('./MediaSources'))
const root = '/media-library'
export const purposes: Record<Purpose, string> = { knowledge: '知识检索', staff_learning: '员工学习', assessment: '考核', finetune: '训练语料' }
export type Purpose = 'knowledge' | 'staff_learning' | 'assessment' | 'finetune'
type Locator = { page: number; regions: number[][] }
type Details = { kind: string; scene: string; shop: string | null; platform: string | null; sku: string | null }
type Page = { id: number; status: string; version: number; content: string | null; details: Details | null; locator: Locator
  issues: string[]; duplicate_of: number | null; publications: { id: number; purpose: Purpose }[] }
export type Job = { id: number; title: string; status: string; failure?: string; attempts: number; source_id: number | null
  allowed_uses: Purpose[]; media_type: string; pages?: Page[] }
type Source = Locator & { title: string; media_type: string; original_available: boolean; source_url: string | null; captured_at: string }
type Hit = { publication_id: number; version: number; content: string; source: Source; scope: Details }
type Preview = { key: string; url: string; mime: string; locator: Locator; title: string }
const jobStatus: Record<string, string> = { queued: '等待解析', processing: '解析中', ready: '解析完成', failed: '解析失败' }
const pageStatus: Record<string, string> = { pending: '待审核', approved: '已通过', rejected: '已退回', failed: '待补正文' }
const errorLabels: Record<string, string> = {
  unsupported_type: '请选择图片、PDF 或文本文件。',
  no_text: '未识别到文字，请检查原件清晰度后重试。',
  object_store_unavailable: '对象存储暂不可用。',
  object_integrity: '原件校验失败，请核对存储中的文件。',
  pdf_tool_missing: '解析服务缺少 PDF 组件。',
  pdf_invalid_or_encrypted: 'PDF 无法读取，请检查文件或解除密码保护。',
  pdf_page_limit: 'PDF 最多支持 30 页。', text_limit: '识别出的正文超过 30,000 字。',
  image_too_large_or_animated: '请选择不超过 1600 万像素的静态图片。',
  processing_failed: '解析失败，可以单独重试。',
}

export function mediaError(error: unknown) {
  const detail = (error as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
  if (typeof detail === 'string') return errorLabels[detail] || detail
  return '操作未完成，请检查输入或稍后重试。'
}

export function UsageOptions({ choices, onChange }: { choices: Purpose[]; onChange: (uses: Purpose[]) => void }) {
  return <fieldset className="ml-options"><legend>允许用途</legend>
    <p className="ml-muted ml-full-row">勾选的是审核通过后可以发布到哪里。上传本身只会生成识别结果。</p>
    {(Object.entries(purposes) as [Purpose, string][]).filter(([key]) => key !== 'finetune').map(([key, label]) =>
      <label key={key}><input type="checkbox" checked={choices.includes(key)}
        onChange={event => onChange(event.target.checked ? [...choices, key] : choices.filter(value => value !== key))} /> {label}</label>)}
  </fieldset>
}

function SourcePreview({ preview, close }: { preview: Preview; close: () => void }) {
  const [imageError, setImageError] = useState(false)
  const [showRegions, setShowRegions] = useState(false)
  const isImage = preview.mime.startsWith('image/')
  return <section className="ml-preview" aria-label="原件预览">
    <div className="ml-row"><strong>{isImage ? '原图预览' : '原件预览'}</strong><button type="button" onClick={close}>收起原件</button></div>
    {isImage && !imageError ? <>
      <div className="ml-image">
        <img src={preview.url} alt={preview.title} onError={() => setImageError(true)} />
        {showRegions && preview.locator.regions.map(([left, top, right, bottom], index) =>
          <span key={index} className="ml-ocr-region" aria-hidden="true" style={{ left: left * 100 + '%', top: top * 100 + '%',
            width: (right - left) * 100 + '%', height: (bottom - top) * 100 + '%' }} />)}
      </div>
      {preview.locator.regions.length > 0 && (
        <label className="ml-check ml-show-regions">
          <input type="checkbox" checked={showRegions} onChange={(event) => setShowRegions(event.currentTarget.checked)} />
          显示识别位置
        </label>
      )}
    </> : <>
      {imageError && <p role="alert" className="ml-error">这张图片无法在页面显示。</p>}
      {preview.mime === 'application/pdf' && <p className="ml-muted">在新标签页查看 PDF 原件的对应页。</p>}
    </>}
    <a href={preview.url + (preview.mime === 'application/pdf' ? '#page=' + preview.locator.page : '')}
      target="_blank" rel="noreferrer">在新标签页打开{preview.mime === 'application/pdf' ? '第 ' + preview.locator.page + ' 页' : isImage ? '原图' : '原件'}<ArrowUpRight size={16} /></a>
  </section>
}

function Editor({ item, mayReview, job, done }: { item: Page; mayReview: boolean; job: Job; done: (message: string) => void }) {
  const [content, setContent] = useState(item.content || '')
  const [details, setDetails] = useState<Details>(item.details || { kind: 'other', scene: job.title, shop: null, platform: null, sku: null })
  const [reason, setReason] = useState('')
  const [checked, setChecked] = useState(false)
  const [share, setShare] = useState(false)
  const [validUntil, setValidUntil] = useState('')
  const [purpose, setPurpose] = useState<Purpose>(job.allowed_uses[0] || 'knowledge')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const assetPath = root + '/assets/' + item.id
  const hasChanges = content !== (item.content || '') ||
    JSON.stringify(details) !== JSON.stringify(item.details ?? { kind: 'other', scene: job.title, shop: null, platform: null, sku: null })
  async function action(call: () => Promise<unknown>, message: string) {
    setError('')
    setBusy(true)
    try { await call(); done(message) }
    catch (failure) { setError(mediaError(failure)) }
    finally { setBusy(false) }
  }
  return <section className="ml-editor" aria-label={'第 ' + item.locator.page + ' 页审核'}>
    <div className="ml-row"><strong>{job.media_type === 'application/pdf' ? '第 ' + item.locator.page + ' 页 · 识别文字' : '识别文字'}</strong>
      <span className="ml-state">{pageStatus[item.status] || item.status}</span></div>
    <form onSubmit={event => { event.preventDefault(); void action(() => api.put(assetPath,
      { version: item.version, content, details }), '已保存新审核稿。') }}>
      <label>正文<textarea rows={7} maxLength={30000} required value={content} onChange={event => setContent(event.target.value)} /></label>
      <details className="ml-details">
      <summary>补充分类和适用范围</summary>
      <div className="ml-fields">
        <label>类别<select value={details.kind} onChange={event => setDetails({ ...details, kind: event.target.value })}>
          <option value="other">其他</option><option value="policy">规则</option><option value="sop">SOP</option>
          <option value="product">商品资料</option><option value="case">参考案例</option><option value="training">培训资料</option>
          <option value="dialogue">对话案例</option>
        </select></label>
        <label>主题<input required maxLength={120} value={details.scene} onChange={event => setDetails({ ...details, scene: event.target.value })} /></label>
        {([['shop', '店铺'], ['platform', '平台'], ['sku', '商品 SKU']] as const).map(([field, label]) => <label key={field}>{label}
          <input maxLength={120} value={details[field] || ''} onChange={event => setDetails({ ...details, [field]: event.target.value || null })} /></label>)}
      </div>
      </details>
      {hasChanges && <button disabled={busy} type="submit">保存修改</button>}
    </form>
    {mayReview && item.status === 'pending' && <div className="ml-actions">
      <p className="ml-muted">{hasChanges ? '先保存修改，再确认这份正文。' : '核对文字并确认内容可以使用后，再通过审核。'}</p>
      <label>审核备注<input value={reason} maxLength={120} placeholder="退回时请填写原因" onChange={event => setReason(event.target.value)} /></label>
      {(item.duplicate_of || item.issues.includes('policy_scope_overlap')) ? <label className="ml-check">
        <input type="checkbox" checked={checked} onChange={event => setChecked(event.target.checked)} /> 已核对重复来源或规则差异</label> : null}
      <div className="ml-flex">{[true, false].map(approve => <button type="button" key={String(approve)}
        disabled={busy || hasChanges || (!approve && !reason.trim())} className={approve ? 'ml-primary' : ''}
        onClick={() => void action(() => api.post(assetPath + '/review', {
          version: item.version, approve, reason: reason.trim() || '已核对识别正文',
          duplicate_checked: checked, scope_checked: checked,
        }), approve ? '已通过审核。' : '已退回。')}>{approve ? '通过审核' : '退回'}</button>)}</div>
    </div>}
    {mayReview && item.status === 'approved' && !job.source_id && job.allowed_uses.length > 0 && <div className="ml-actions">
      <p className="ml-muted">发布后，其他账号才能在对应入口使用这份素材。</p>
      <label>发布用途<select value={purpose} onChange={event => setPurpose(event.target.value as Purpose)}>
        {job.allowed_uses.map(value => <option key={value} value={value}>{purposes[value]}</option>)}
      </select></label>
      <label>失效时间（选填）<input type="datetime-local" value={validUntil}
        onChange={event => setValidUntil(event.target.value)} /></label>
      {purpose === 'knowledge' && <label className="ml-check"><input type="checkbox" checked={share}
        onChange={event => setShare(event.target.checked)} /> 已核对整个原件，可让员工预览</label>}
      <button className="ml-primary" disabled={busy} onClick={() => void action(() => api.post(assetPath + '/publish',
        { version: item.version, purpose, allow_original: purpose === 'knowledge' && share,
          valid_until: validUntil ? new Date(validUntil).toISOString() : null }), '已发布。')}>发布</button>
    </div>}
    {mayReview && item.publications.map(publication => <button disabled={busy} key={publication.id}
      onClick={() => void action(() => api.post(root + '/publications/' + publication.id + '/withdraw'), '已撤回发布。')}>
      撤回{purposes[publication.purpose] || publication.purpose}</button>)}
    {error && <p className="ml-error" role="alert">{error}</p>}
  </section>
}

export default function MediaLibrary({ onClose }: { onClose: () => void }) {
  const [view, setView] = useState<'search' | 'jobs' | 'sources' | 'legacy'>('search')
  const [auth, setAuth] = useState({ edit: false, review: false })
  const [permissionError, setPermissionError] = useState('')
  const [jobs, setJobs] = useState<Job[]>([])
  const [job, setJob] = useState<Job | null>(null)
  const [selected, setSelected] = useState<number | null>(null)
  const [files, setFiles] = useState<File[]>([])
  const [choices, setChoices] = useState<Purpose[]>(['knowledge'])
  const [uploading, setUploading] = useState(false)
  const [fileErrors, setFileErrors] = useState<string[]>([])
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState({ shop: '', platform: '', sku: '' })
  const [hits, setHits] = useState<Hit[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [previewStatus, setPreviewStatus] = useState<{ key: string; state: 'loading' | 'failed' } | null>(null)
  const previewRequest = useRef(0)
  const analysisInFlight = useRef(false)

  useEffect(() => {
    api.get(root + '/permissions').then(({ data }) => setAuth(data), failure => setPermissionError(mediaError(failure)))
  }, [])
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url) }, [preview])
  async function refresh() {
    const { data } = await api.get<Job[]>(root + '/jobs')
    setJobs(data)
  }
  function closePreview() {
    previewRequest.current += 1
    setPreview(null)
    setPreviewStatus(null)
  }
  function openJob(id: number) { setJob(null); setSelected(id); closePreview(); setError(''); setView('jobs') }
  useEffect(() => {
    if (view !== 'jobs' || !auth.edit) return
    void refresh().catch(failure => setError(mediaError(failure)))
  }, [view, auth.edit])
  useEffect(() => {
    if (view !== 'jobs' || selected === null) return
    let cancelled = false
    function load() {
      api.get<Job>(root + '/jobs/' + selected).then(({ data }) => { if (!cancelled) setJob(data) },
        failure => { if (!cancelled) setError(mediaError(failure)) })
    }
    load()
    const timer = window.setInterval(load, 3500)
    return () => { window.clearInterval(timer); cancelled = true }
  }, [selected, view, message])
  useEffect(() => {
    if (view !== 'jobs' || !jobs.some(item => item.status === 'queued' || item.status === 'processing')) return
    const timer = window.setInterval(() => void refresh().catch(failure => setError(mediaError(failure))), 3500)
    return () => window.clearInterval(timer)
  }, [jobs, view])

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!files.length) return
    setUploading(true); setFileErrors([]); setError('')
    let added = 0
    const errors: string[] = []
    const rejected: File[] = []
    for (const [index, file] of files.entries()) {
      setMessage('正在上传 ' + (index + 1) + ' / ' + files.length + '：' + file.name)
      const form = new FormData()
      form.append('file', file)
      choices.forEach(choice => form.append('allowed_uses', choice))
      try {
        const result = await api.post<Job>(root + '/uploads', form, { timeout: 65000 })
        added += 1
        setSelected(result.data.id)
      } catch (failure) { errors.push(file.name + '：' + mediaError(failure)); rejected.push(file) }
    }
    setFiles(rejected); setFileErrors(errors); setUploading(false)
    setMessage(added ? '已提交 ' + added + ' 份素材，后台将自动解析。' : '没有文件提交成功。')
    void refresh().catch(failure => setError(mediaError(failure)))
  }
  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!query.trim()) return
    setSearching(true); setError(''); setHits(null); closePreview()
    try {
      const result = await api.get<{ items: Hit[] }>(root + '/search',
        { params: { q: query.trim(), ...Object.fromEntries(Object.entries(scope).filter(([, value]) => value.trim())) } })
      setHits(result.data.items)
    } catch (failure) { setError(mediaError(failure)) }
    finally { setSearching(false) }
  }
  async function showOriginal(path: string, mime: string, locator: Locator, title: string) {
    closePreview()
    const key = path + '#' + locator.page
    const requestId = previewRequest.current
    setPreviewStatus({ key, state: 'loading' })
    try {
      const { data } = await api.get<Blob>(root + path + '/original', { responseType: 'blob', timeout: 65000 })
      if (previewRequest.current !== requestId) return
      setPreview({ key, url: URL.createObjectURL(data), mime, locator, title })
      setPreviewStatus(null)
    } catch {
      if (previewRequest.current === requestId) setPreviewStatus({ key, state: 'failed' })
    }
  }
  function originalControl(path: string, mime: string, locator: Locator, title: string) {
    const key = path + '#' + locator.page
    const loading = previewStatus?.key === key && previewStatus.state === 'loading'
    if (preview?.key === key) return <SourcePreview key={preview.url} preview={preview} close={closePreview} />
    return <div className="ml-original-control">
      <button type="button" disabled={loading} onClick={() => void showOriginal(path, mime, locator, title)}>
        <FileText size={16} aria-hidden />{loading ? '正在读取原件…' : mime.startsWith('image/') ? '查看原图' : '查看原件'}
      </button>
      {loading && <span role="status" className="sr-only">正在读取原件</span>}
      {previewStatus?.key === key && previewStatus.state === 'failed' &&
        <p role="alert" className="ml-error">原件暂时打不开，请重新点击查看。</p>}
    </div>
  }
  function update(text: string) { setMessage(text); if (selected !== null) void api.get<Job>(root + '/jobs/' + selected)
    .then(({ data }) => setJob(previous => previous?.id === data.id ? data : previous))
    .catch(failure => setError(mediaError(failure))) }
  function changeView(next: typeof view) { setError(''); setMessage(''); closePreview(); setView(next) }

  async function analyzeMaterial(material: Material) {
    if (material.analysis_job_id) {
      openJob(material.analysis_job_id)
      return
    }
    if (analysisInFlight.current) return
    analysisInFlight.current = true
    setError('')
    setMessage('正在提交「' + (material.title || material.filename) + '」…')
    try {
      const record = await submitMaterialAnalysis(material.id)
      if (!record.analysis_job_id) throw new Error('素材没有解析任务')
      openJob(record.analysis_job_id)
      setMessage('截图已提交，解析完成后可查看正文。')
    } catch (failure) {
      setMessage('')
      setError(mediaError(failure))
    } finally {
      analysisInFlight.current = false
    }
  }

  return <div className="ml-shell">
    <div className="ml-workspace">
    <header><h1>素材库</h1><p>{auth.edit ? '检索已发布资料，或提交原件进行云端解析。' : '检索已发布资料。'}</p></header>
    <nav aria-label="素材库功能">
      <button aria-pressed={view === 'search'} onClick={() => changeView('search')}>素材检索</button>
      <button aria-pressed={view === 'jobs'} onClick={() => changeView('jobs')}>导入与审核</button>
      {auth.edit && <button aria-pressed={view === 'sources'} onClick={() => changeView('sources')}>线上来源</button>}
      <button aria-pressed={view === 'legacy'} onClick={() => changeView('legacy')}>历史素材</button>
    </nav>
    {permissionError && view !== 'legacy' && <p className="ml-error" role="alert">{permissionError}</p>}
    {error && <p className="ml-error" role="alert">{error}</p>}
    {message && <p role="status" className="ml-notice">{message}</p>}
    {view === 'search' && <section>
      <form className="ml-card" onSubmit={search}>
        <label>搜索已发布素材<input type="search" required maxLength={200} placeholder="例如：拆封后还能退吗" value={query} onChange={event => setQuery(event.target.value)} /></label>
        <div className="ml-fields">{([['shop', '店铺'], ['platform', '平台'], ['sku', '商品 SKU']] as const).map(([key, label]) =>
          <label key={key}>{label}<input value={scope[key]} maxLength={120} onChange={event => setScope({ ...scope, [key]: event.target.value })} /></label>)}</div>
        <button className="ml-primary" disabled={searching || !!permissionError}><Search size={16} />{searching ? '搜索中…' : '搜索'}</button>
      </form>
      <div role="status">{hits && <p>{hits.length ? '找到 ' + hits.length + ' 条资料' : '未找到匹配的已发布资料。'}</p>}</div>
      {hits?.map(hit => <article className="ml-card" key={hit.publication_id}>
        <div className="ml-row"><h2>{hit.source.title}</h2><span className="ml-state">
          {hit.source.media_type === 'application/pdf' ? '第 ' + hit.source.page + ' 页 · ' : ''}版本 {hit.version}</span></div>
        <p className="ml-content">{hit.content}</p>
        <div className="ml-flex">
          {hit.scope.platform && <span>平台 {hit.scope.platform}</span>}
          {hit.scope.shop && <span>店铺 {hit.scope.shop}</span>}{hit.scope.sku && <span>SKU {hit.scope.sku}</span>}
          {hit.source.source_url && <a href={hit.source.source_url} target="_blank" rel="noreferrer">查看来源网页 <ArrowUpRight size={16} /></a>}
        </div>
        {hit.source.original_available && originalControl('/publications/' + hit.publication_id,
          hit.source.media_type, hit.source, hit.source.title)}
      </article>)}
    </section>}
    {view === 'jobs' && !auth.edit && !permissionError && (
      <section className="ml-card">
        <h2>处理任务</h2>
        <p>解析正文和审核稿仅对素材编辑员、审核员和管理员开放。</p>
      </section>
    )}
    {view === 'jobs' && auth.edit && <div className="ml-columns">
      <div>
        <form className="ml-card" onSubmit={upload}>
          <h2>从文件提取文字</h2>
          <label>选择文件<input type="file" multiple accept=".png,.jpg,.jpeg,.webp,.pdf,.txt,.md" disabled={uploading}
            onChange={event => { setFiles(Array.from(event.target.files || [])); event.target.value = '' }} /></label>
          <p className="ml-muted">{files.length ? files.map(file => file.name).join('、') : '图片、PDF 或文本，每份最多 20 MiB。'}</p>
          <UsageOptions choices={choices} onChange={setChoices} />
          <button className="ml-primary" disabled={uploading || files.length === 0}><Upload size={16} />{uploading ? '上传中…' : '上传并解析'}</button>
          {fileErrors.length > 0 && <ul className="ml-error" role="alert">{fileErrors.map(item => <li key={item}>{item}</li>)}</ul>}
        </form>
        <section className="ml-card"><div className="ml-row"><h2>处理任务</h2><button onClick={() => void refresh()
          .catch(failure => setError(mediaError(failure)))}><RefreshCw size={16} />刷新</button></div>
          {!jobs.length && <p className="ml-muted">上传后，文件会出现在这里。也可以在历史素材里把截图送去解析。</p>}
          {jobs.map(item => <button type="button" className="ml-task" aria-pressed={selected === item.id} key={item.id}
            onClick={() => openJob(item.id)}><span>{item.title}</span><span className="ml-state">{jobStatus[item.status]}</span></button>)}
        </section>
      </div>
      <section className="ml-card">
        <h2>{job?.title || '识别结果'}</h2>
        {!job && <p className="ml-muted">{selected ? '正在读取任务…' : '从处理任务中选择一个文件，查看系统提取的文字。'}</p>}
        {(job?.status === 'queued' || job?.status === 'processing') &&
          <p role="status">{jobStatus[job.status]}。此页会自动刷新。</p>}
        {job?.status === 'failed' && <><p className="ml-error">{errorLabels[job.failure || ''] || '解析失败。'}</p>
          <button onClick={() => void api.post(root + '/jobs/' + job.id + '/retry').then(() => { update('已重新排队。'); return refresh() })
            .catch(failure => setError(mediaError(failure)))}>重试此文件</button></>}
        {job?.pages?.map(page => <div key={page.id} className="ml-result">
          {auth.review && originalControl('/jobs/' + job.id, job.media_type, page.locator, job.title)}
          <Editor key={page.id + ':' + page.version + ':' + page.status} item={page} job={job} mayReview={auth.review} done={update} />
        </div>)}
      </section>
    </div>}
    {view === 'sources' && <Suspense fallback={<p role="status">正在读取线上来源…</p>}>
      <MediaSources canReview={auth.review} openJob={openJob} notice={setMessage} />
    </Suspense>}
    </div>
    {view === 'legacy' && <Suspense fallback={<p role="status">正在打开历史素材…</p>}>
      <LegacyMaterials onClose={onClose} onOpenJobs={() => changeView('jobs')}
        onAnalyze={auth.edit ? (material) => void analyzeMaterial(material) : undefined} />
    </Suspense>}
  </div>
}
