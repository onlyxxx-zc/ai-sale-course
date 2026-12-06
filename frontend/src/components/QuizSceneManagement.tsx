import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { ArrowLeft, Layers, Plus } from 'lucide-react'
import { Link } from 'react-router-dom'
import { getQuizSceneCatalog, saveQuizScene, type QuizScene, type QuizSceneInput } from '../api'
import { useAuth } from '../contexts/AuthContext'
import { getErrorMessage } from '../utils/errorMessage'
import { PageHeader } from './WorkspaceUI'

const emptyScene: QuizSceneInput = { label: '', group: '', description: '', weight: 1, enabled: true }

export default function QuizSceneManagement() {
  const { user } = useAuth()
  const isAdmin = user?.role === 'admin'
  const [scenes, setScenes] = useState<QuizScene[] | null>(null)
  const [id, setId] = useState<string>()
  const [draft, setDraft] = useState(emptyScene)
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [notice, setNotice] = useState('')

  const load = useCallback(async () => {
    setLoadError('')
    try {
      setScenes(await getQuizSceneCatalog())
    } catch (error) {
      setLoadError(getErrorMessage(error, '暂时无法读取出题场景。'))
    }
  }, [])

  useEffect(() => { if (isAdmin) void load() }, [isAdmin, load])

  const select = (scene?: QuizScene) => {
    setId(scene?.id)
    setDraft(scene ? {
      label: scene.label, group: scene.group, description: scene.description, weight: scene.weight, enabled: scene.enabled,
    } : emptyScene)
    setSaveError('')
    setNotice('')
  }

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setSaveError('')
    setNotice('')
    try {
      const scene = await saveQuizScene(draft, id)
      select(scene)
      setNotice(`已保存「${scene.label}」。`)
      await load()
    } catch (error) {
      setSaveError(getErrorMessage(error, '保存失败，请重试。'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader icon={Layers} title="出题场景管理" actions={
        <Link to="/quiz" className="sf-btn-secondary min-h-11"><ArrowLeft size={16} aria-hidden /> 返回 AI 考核</Link>
      } />
      <div className="min-h-0 flex-1 overflow-auto bg-slate-50/65 p-4 sm:p-6">
        {!isAdmin ? <p className="text-sm text-slate-700">管理员可以维护出题场景。</p> : (
          <div className="mx-auto grid max-w-[1440px] items-start gap-5 xl:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
            <section className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white">
              <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
                <h2 className="font-semibold text-slate-900">场景目录</h2>
                <button type="button" className="sf-btn-secondary min-h-11" disabled={busy}
                  onClick={() => { select(); document.getElementById('scene-label')?.focus() }}>
                  <Plus size={16} aria-hidden /> 新增场景
                </button>
              </header>
              {loadError ? <div className="space-y-3 p-5">
                <p role="alert" className="text-sm text-rose-800">{loadError}</p>
                <button type="button" className="sf-btn-secondary min-h-11" onClick={() => void load()}>重新加载</button>
              </div> : scenes === null ? <p className="p-5 text-sm text-slate-600" role="status">正在读取场景…</p> : (
                <ul className="divide-y divide-slate-100">
                  {scenes.map((scene) => (
                    <li key={scene.id}>
                      <button type="button" aria-pressed={scene.id === id} disabled={busy} onClick={() => {
                        select(scene)
                        document.getElementById('scene-label')?.focus()
                      }} className={`flex min-h-14 w-full flex-wrap items-center justify-between gap-x-5 gap-y-1 px-5 py-3 text-left text-sm hover:bg-slate-50 ${scene.id === id ? 'bg-cobalt-50/70' : ''}`}>
                        <span className="break-words font-medium text-slate-900">{scene.label} <span className="ml-1 text-xs font-normal text-slate-600">{scene.group}</span></span>
                        <span className="tnum text-xs text-slate-600">{scene.enabled ? '已启用' : '已停用'} · 权重 {scene.weight} · 资料 {scene.source_count} 份</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <form onSubmit={(event) => void save(event)} className="min-w-0 rounded-xl border border-slate-200 bg-white p-5">
              <h2 className="mb-4 font-semibold text-slate-900">{id ? '编辑场景' : '新增场景'}</h2>
              <fieldset disabled={busy} className="min-w-0 space-y-4">
                <label className="block text-sm font-medium text-slate-800">场景名称
                  <input id="scene-label" className="sf-input mt-1.5 min-h-11 w-full" required maxLength={40}
                    value={draft.label} onChange={(event) => setDraft({ ...draft, label: event.target.value })} />
                </label>
                <label className="block text-sm font-medium text-slate-800">业务阶段
                  <input className="sf-input mt-1.5 min-h-11 w-full" required maxLength={40} list="scene-groups"
                    placeholder="例如：履约" value={draft.group} onChange={(event) => setDraft({ ...draft, group: event.target.value })} />
                  <datalist id="scene-groups">{[...new Set(['售前', '成交', '履约', '售后', ...(scenes ?? []).map((scene) => scene.group)])]
                    .map((group) => <option key={group} value={group} />)}</datalist>
                </label>
                <label className="block text-sm font-medium text-slate-800">适用范围
                  <textarea className="sf-textarea mt-1.5 w-full" rows={3} maxLength={300}
                    placeholder="例如：包裹已发出，物流停滞、签收异常或丢件"
                    value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} />
                </label>
                <div>
                  <label className="block text-sm font-medium text-slate-800" htmlFor="scene-weight">出题权重</label>
                  <input id="scene-weight" className="sf-input mt-1.5 min-h-11 w-24" type="number" min={1} max={10} required
                    aria-describedby="scene-weight-help" value={Number.isNaN(draft.weight) ? '' : draft.weight}
                    onChange={(event) => setDraft({ ...draft, weight: event.target.valueAsNumber })} />
                  <p id="scene-weight-help" className="mt-2 text-sm text-slate-600">每个入选场景先分 1 题，剩余题量按权重分配。</p>
                </div>
                <label className="flex min-h-11 items-center gap-2 text-sm text-slate-800">
                  <input className="h-4 w-4 accent-cobalt-600" type="checkbox" checked={draft.enabled}
                    onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })} />
                  启用后纳入全场景出题
                </label>
                <button type="submit" className="sf-btn-primary min-h-11">{busy ? '正在保存…' : '保存场景'}</button>
              </fieldset>
              {saveError && <p role="alert" className="mt-3 text-sm text-rose-800">{saveError}</p>}
              {notice && <p role="status" className="mt-3 text-sm text-emerald-800">{notice}</p>}
              <p className="mt-4 text-sm text-slate-600">已有处理规则可以在知识提炼中归入该场景并标为已验证。</p>
              <Link to="/extractor" className="mt-1 inline-flex min-h-11 items-center text-sm font-medium text-cobalt-700 underline underline-offset-2">前往知识提炼</Link>
            </form>
          </div>
        )}
      </div>
    </div>
  )
}
