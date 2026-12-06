import { useEffect, useState } from 'react'
import { ArrowUpRight, RefreshCw } from 'lucide-react'
import api from '../api'
import type { Job, Purpose } from './MediaLibrary'
import { mediaError, purposes, UsageOptions } from './MediaLibrary'

const root = '/media-library/sources'
type Source = { id: number; url: string; title: string; interval_hours: number; next_check: string | null
  last_check: string | null; last_error: string | null; latest_job_id: number | null; allowed_uses: Purpose[] }
type Snapshot = Omit<Job, 'pages'> & { created_at: string; published: Purpose[]
  pages: { id: number; line: number; version: number; status: string; content: string | null }[] }
type History = { source: Source; snapshots: Snapshot[] }
const formatDate = (value: string) => new Date(/[zZ]|[+-]\d{2}:\d{2}$/.test(value) ? value : value + 'Z').toLocaleString('zh-CN')
const sourceErrors: Record<string, string> = {
  source_url_invalid: '请输入完整的 HTTPS 来源链接。',
  source_host_not_allowed: '此域名尚未加入素材中台允许名单。',
  source_address_not_public: '来源地址不允许访问。',
  source_redirect: '链接发生跳转，请添加最终落地页的地址。',
  source_http_error: '来源返回异常状态，请确认链接能直接访问。',
  source_unreachable: '暂时连不上此来源。',
  source_size: '来源内容过大或为空。',
  source_timeout: '读取来源超时。',
}

export default function MediaSources({ canReview, openJob, notice }: {
  canReview: boolean; openJob: (id: number) => void; notice: (message: string) => void
}) {
  const [sources, setSources] = useState<Source[]>([])
  const [selection, select] = useState<number | null>(null)
  const [history, setHistory] = useState<History | null>(null)
  const [title, setTitle] = useState('')
  const [url, setUrl] = useState('')
  const [interval, setIntervalHours] = useState(24)
  const [choices, setChoices] = useState<Purpose[]>(['knowledge'])
  const [purpose, setPurpose] = useState<Purpose>('knowledge')
  const [share, setShare] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  function showError(failure: unknown) {
    const message = mediaError(failure)
    setError(sourceErrors[message] || message)
  }
  async function refresh(id: number | null) {
    const [list, detail] = await Promise.all([api.get<Source[]>(root),
      id === null ? null : api.get<History>(root + '/' + id + '/history')])
    setSources(list.data)
    if (detail) setHistory(previous => previous?.source.id === id || previous === null ? detail.data : previous)
  }
  useEffect(() => {
    let alive = true
    async function load() {
      try {
        const [list, detail] = await Promise.all([api.get<Source[]>(root),
          selection === null ? null : api.get<History>(root + '/' + selection + '/history')])
        if (alive) { setSources(list.data); setHistory(detail?.data || null) }
      } catch (failure) { if (alive) showError(failure) }
    }
    void load()
    const timer = window.setInterval(load, 5000)
    return () => { alive = false; window.clearInterval(timer) }
  }, [selection])

  async function action(call: () => Promise<unknown>, message: string) {
    setBusy(true); setError('')
    try { await call(); notice(message); await refresh(selection) }
    catch (failure) { showError(failure) }
    finally { setBusy(false) }
  }
  const latest = history?.snapshots[0]
  const prior = history?.snapshots.find(item => item.id !== latest?.id && item.published.includes(purpose))
    || history?.snapshots[1]
  const ready = !!latest?.pages.length && latest.pages.every(page => page.status === 'approved')
  const path = history ? root + '/' + history.source.id : root

  return <div className="ml-columns">
    <div>
      <form className="ml-card" onSubmit={event => {
        event.preventDefault()
        void action(async () => {
          const response = await api.post<Source>(root, { title, url, interval_hours: interval, allowed_uses: choices })
          setTitle(''); setUrl(''); setHistory(null); setShare(false); select(response.data.id)
          setPurpose(choices[0] || 'knowledge')
        }, '来源已添加，首次同步已排队。')
      }}>
        <h2>定期检查网页内容</h2>
        <p className="ml-muted">适合需要跟踪更新的平台规则。网页内容有变化时，系统会生成一份待审核的新版本。</p>
        <label>名称<input placeholder="例如：平台退货规则" value={title} maxLength={120} required onChange={event => setTitle(event.target.value)} /></label>
        <label>公开网页链接<input type="url" placeholder="https://…" value={url} maxLength={1000} required onChange={event => setUrl(event.target.value)} /></label>
        <label>每隔多少小时检查一次<input type="number" min={1} max={720} required value={interval}
          onChange={event => setIntervalHours(Number(event.target.value))} /></label>
        <UsageOptions choices={choices} onChange={setChoices} />
        <button type="submit" className="ml-primary" disabled={busy}>添加并同步</button>
      </form>
      <section className="ml-card">
        <h2>已添加来源</h2>
        {!sources.length && <p className="ml-muted">暂无来源。</p>}
        {sources.map(source => <button key={source.id} className="ml-task" aria-pressed={selection === source.id}
          onClick={() => { if (selection !== source.id) { setHistory(null); select(source.id); setError(''); setShare(false)
            setPurpose(source.allowed_uses[0] || 'knowledge') } }}>
          <span>{source.title}</span><span className="ml-state">{!source.next_check ? '已暂停' : source.last_error ? '同步异常' : '已启用'}</span>
        </button>)}
      </section>
    </div>
    <section className="ml-card">
      <h2>{history?.source.title || '同步记录'}</h2>
      {error && <p role="alert" className="ml-error">{error}</p>}
      {!history && <p className="ml-muted">{selection ? '正在加载来源…' : '添加网页后，选择它就能看到检查记录和内容变化。'}</p>}
      {history && <>
        <a href={history.source.url} target="_blank" rel="noreferrer">打开来源网页 <ArrowUpRight size={16} /></a>
        <p>上次检查 {history.source.last_check ? formatDate(history.source.last_check) : '等待首次同步'}</p>
        <p>下次检查 {history.source.next_check ? formatDate(history.source.next_check) : '已暂停'}</p>
        {history.source.last_error && <p role="status" className="ml-error">
          {sourceErrors[history.source.last_error] || mediaError({ response: { data: { detail: history.source.last_error } } })}</p>}
        <div className="ml-flex">
          <button disabled={busy || !history.source.next_check}
            onClick={() => void action(() => api.post(path + '/sync'), '同步已排队。')}><RefreshCw size={16} />立即同步</button>
          <button disabled={busy} onClick={() => void action(() => api.put(path, {
            paused: !!history.source.next_check, interval_hours: history.source.interval_hours,
          }), history.source.next_check ? '已暂停同步。' : '已恢复同步。')}>{history.source.next_check ? '暂停同步' : '恢复同步'}</button>
        </div>
        {latest && <>
          <div className="ml-editor">
            <h2>快照记录</h2>
            {history.snapshots.map(snapshot => <button className="ml-task" key={snapshot.id} onClick={() => openJob(snapshot.id)}>
              <span>{formatDate(snapshot.created_at)} · #{snapshot.id}</span>
              <span className="ml-state">{snapshot.published.length ? '已发布：' + snapshot.published.map(value => purposes[value]).join('、')
                : snapshot.status === 'ready' ? '查看审核稿' : snapshot.status === 'failed' ? '解析失败'
                  : snapshot.status === 'processing' ? '解析中' : '等待解析'}</span>
            </button>)}
          </div>
          {prior && latest.pages.length > 0 && <div className="ml-editor">
            <h2>版本对照</h2>
            <div className="ml-fields">
              {[prior, latest].map((snapshot, index) => <div key={snapshot.id}>
                <strong>{index === 0 ? '对照快照' : '最新快照'} #{snapshot.id}</strong>
                <p className="ml-content">{snapshot.pages.map(page => page.content).join('\n\n')}</p>
              </div>)}
            </div>
          </div>}
          {canReview && latest.allowed_uses.length > 0 && <div className="ml-actions ml-editor">
            <label>整版发布用途<select value={purpose} onChange={event => { setPurpose(event.target.value as Purpose); setShare(false) }}>
              {latest.allowed_uses.map(value => <option key={value} value={value}>{purposes[value]}</option>)}
            </select></label>
            {purpose === 'knowledge' && latest.media_type !== 'text/html' && <label className="ml-check">
              <input type="checkbox" checked={share} onChange={event => setShare(event.target.checked)} /> 已核对整个原件，可让员工预览</label>}
            {!ready && <p className="ml-muted">所有审核稿通过后，可整版发布。</p>}
            <button className="ml-primary" disabled={busy || !ready || latest.published.includes(purpose)}
              onClick={() => void action(() => api.post(path + '/activate', { job_id: latest.id, purpose,
                versions: Object.fromEntries(latest.pages.map(page => [page.id, page.version])),
                allow_original: share && purpose === 'knowledge' && latest.media_type !== 'text/html' }), '新版已发布。')}>
              {latest.published.includes(purpose) ? '已按此用途发布' : '发布最新快照'}
            </button>
          </div>}
        </>}
      </>}
    </section>
  </div>
}
