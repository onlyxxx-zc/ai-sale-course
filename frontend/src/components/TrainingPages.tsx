import { Activity, ArrowRight, BookOpen, CheckCircle2, HelpCircle, History, ListChecks, Loader2 } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { AttemptSummary, LearningMaterial, WeakPoint } from '../staffTrainingApi'

export const trainingPanel = 'min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white'
export const trainingMaterialPath = (id: number) => `/training/materials/${id}`

export function TrainingLoading({ text }: { text: string }) {
  return <p role="status" className="flex items-center gap-2 text-sm text-slate-600">
    <Loader2 size={16} className="animate-spin" aria-hidden /> {text}
  </p>
}

export function LearningLibrary({ materials }: { materials: LearningMaterial[] }) {
  const complete = materials.filter((item) => item.completed).length
  return (
    <section aria-label="已发布资料" className={trainingPanel}>
      <header className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 border-b border-slate-200 px-5 py-4">
        <h2 className="font-semibold text-slate-900">已发布资料</h2>
        {materials.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-600">
            <span className="tnum">已学 {complete} / {materials.length}</span>
            <progress className="h-1.5 w-24 overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-slate-200 [&::-webkit-progress-value]:bg-cobalt-600" aria-label="资料学习进度" value={complete} max={materials.length} />
          </div>
        )}
      </header>
      {materials.length ? (
        <ul className="divide-y divide-slate-100">
          {materials.map((item) => (
            <li key={item.publication_id}>
              <Link to={trainingMaterialPath(item.publication_id)} className="flex min-h-[68px] items-center gap-3 px-5 py-3 hover:bg-slate-50 focus-visible:ring-inset">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-cobalt-50 text-cobalt-700"><BookOpen size={17} aria-hidden /></span>
                <span className="min-w-0 flex-1">
                  <span className="block break-words text-sm font-semibold text-slate-900">{item.scene}</span>
                  <span className="mt-1 block text-xs text-slate-600">
                    {[item.kind === 'sop' ? 'SOP' : item.kind === 'policy' ? '业务规则' : '学习资料',
                      item.scope.shop, item.scope.platform, `版本 ${item.version}`].filter(Boolean).join(' · ')}
                  </span>
                </span>
                <span className={item.completed ? 'flex shrink-0 items-center gap-1 text-xs text-emerald-800' : 'shrink-0 text-xs text-slate-600'}>
                  {item.completed && <CheckCircle2 size={14} aria-hidden />}{item.completed ? '已学' : '待学'}
                </span>
                <ArrowRight size={16} className="hidden shrink-0 text-slate-500 sm:block" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <div className="px-5 py-10 sm:px-7">
          <BookOpen size={25} className="mb-4 text-cobalt-700" aria-hidden />
          <p className="font-medium text-slate-900">还没有已发布的学习资料</p>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">发布为员工学习用途的资料会自动出现在这里。</p>
          <Link to="/training/practice" className="sf-btn-secondary mt-5 min-h-11">查看情境练习 <ArrowRight size={15} aria-hidden /></Link>
        </div>
      )}
    </section>
  )
}

export function PracticeHome({ materials, history, historyError, busy, resumeDiagnostic, onStudy, onDiagnostic, onPractice, onRetry, onOpen, kindLabels, statuses }: {
  materials: LearningMaterial[]
  history: AttemptSummary[] | null
  historyError: string
  busy: boolean
  resumeDiagnostic: boolean
  onStudy: () => void
  onDiagnostic: () => void
  onPractice: (item: LearningMaterial) => void
  onRetry: () => void
  onOpen: (id: number) => void
  kindLabels: Record<AttemptSummary['kind'], string>
  statuses: Record<AttemptSummary['state'], string>
}) {
  const ready = materials.filter((item) => item.completed && item.practice_available)
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <section className={trainingPanel}>
        <h2 className="border-b border-slate-200 px-5 py-4 font-semibold text-slate-900">开始练习</h2>
        <div className="divide-y divide-slate-100">
          <div className="flex flex-wrap items-center gap-3 px-5 py-4">
            <ListChecks size={19} className="shrink-0 text-cobalt-700" aria-hidden />
            <div className="min-w-[145px] flex-1">
              <h3 className="text-sm font-semibold text-slate-900">自主摸底</h3>
              <p className="mt-1 text-sm text-slate-600">作答后查看评分与失分点。</p>
            </div>
            <button type="button" className="sf-btn-primary min-h-11" disabled={busy} onClick={onDiagnostic}>{resumeDiagnostic ? '继续摸底' : '开始摸底'}</button>
          </div>
          <div className="flex flex-wrap items-center gap-3 px-5 py-4">
            <HelpCircle size={19} className="shrink-0 text-cobalt-700" aria-hidden />
            <div className="min-w-[145px] flex-1">
              <h3 className="text-sm font-semibold text-slate-900">随机自学题</h3>
              <p className="mt-1 text-sm text-slate-600">先想清楚怎么回答，再查看参考答案。</p>
            </div>
            <button type="button" className="sf-btn-secondary min-h-11" disabled={busy} onClick={onStudy}>抽一道题</button>
          </div>
          <div className="px-5 py-4">
            <h3 className="flex items-center gap-3 text-sm font-semibold text-slate-900"><BookOpen size={19} className="text-cobalt-700" aria-hidden /> 按学习资料练习</h3>
            {!ready.length ? <p className="mt-2 text-sm leading-relaxed text-slate-600">
              阅读带练习的资料并标记已学，即可按原场景作答。<Link className="ml-2 font-medium text-cobalt-700 underline underline-offset-2" to="/training">查看学习资料</Link>
            </p> : <ul className="mt-2 divide-y divide-slate-100">
              {ready.map((item) => <li key={item.publication_id}>
                <button type="button" disabled={busy} onClick={() => onPractice(item)} className="flex min-h-11 w-full items-center justify-between gap-3 py-2 text-left text-sm font-medium text-cobalt-700 hover:underline">
                  <span className="break-words">{item.scene}</span><ArrowRight size={16} className="shrink-0" aria-hidden />
                </button>
              </li>)}
            </ul>}
          </div>
        </div>
      </section>
      <section className={trainingPanel}>
        <h2 className="flex items-center gap-2 border-b border-slate-200 px-5 py-4 font-semibold text-slate-900"><History size={18} aria-hidden /> 最近作答</h2>
        {historyError ? <div className="p-5"><p role="alert" className="mb-3 text-sm text-rose-800">{historyError}</p><button type="button" className="sf-btn-secondary min-h-11" onClick={onRetry}>重新加载</button></div>
          : history === null ? <div className="p-5"><TrainingLoading text="正在读取作答记录…" /></div>
            : history.length ? <ul className="divide-y divide-slate-100">
              {history.map((item) => <li key={item.id}>
                <button type="button" disabled={busy} onClick={() => onOpen(item.id)} className="flex min-h-14 w-full items-center justify-between gap-3 px-5 py-3 text-left hover:bg-slate-50">
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-slate-900">{kindLabels[item.kind]}</span>
                    <span className="mt-1 block text-xs text-slate-600">{item.count} 题 · {new Date(item.created_at).toLocaleDateString('zh-CN')}</span>
                  </span>
                  <span className="shrink-0 text-xs text-slate-600">{statuses[item.state]}</span>
                </button>
              </li>)}
            </ul> : <p className="px-5 py-6 text-sm leading-relaxed text-slate-600">开始一次练习或摸底后，可以在这里继续作答、查看评分。</p>}
      </section>
    </div>
  )
}

export function WeaknessNotebook({ items, busy, onOpen, onPractice }: {
  items: WeakPoint[]
  busy: boolean
  onOpen: (id: number) => void
  onPractice: (id: number) => void
}) {
  if (!items.length) return (
    <section className={`${trainingPanel} p-6 sm:p-8`}>
      <Activity size={25} className="mb-4 text-cobalt-700" aria-hidden />
      <h2 className="font-semibold text-slate-900">还没有易错题</h2>
      <p className="mt-2 text-sm leading-relaxed text-slate-600">摸底评分完成后，失分点会显示在这里。</p>
      <Link to="/training/practice" className="sf-btn-secondary mt-5 min-h-11">前往情境练习 <ArrowRight size={15} aria-hidden /></Link>
    </section>
  )
  const pending = items.filter((item) => !item.mastered).length
  return (
    <section className={trainingPanel} aria-label="失分点">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-4">
        <h2 className="font-semibold text-slate-900">失分点</h2>
        <p className="tnum text-sm text-slate-600">待复练 {pending} · 已掌握 {items.length - pending}</p>
      </header>
      <ul className="divide-y divide-slate-100">
        {items.map((item) => <li key={`${item.skill}-${item.point_key}`} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <div>
            <p className="text-xs text-slate-600">{item.skill}</p>
            <h3 className="mt-1 text-sm font-semibold text-slate-900">{item.label}</h3>
            <p className="tnum mt-1 text-xs text-slate-600">{item.mastered ? '已掌握' : '待复练'} · 最近 {item.score} / 10 分 · 失分 {item.misses} 次
              {item.confirmed_redline ? ' · 触及红线' : item.pending_redline ? ' · 红线待复核' : ''}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="sf-btn-secondary min-h-11" disabled={busy} onClick={() => onOpen(item.attempt_id)}>查看评分</button>
            {!item.mastered && <button type="button" className="sf-btn-primary min-h-11" disabled={busy} onClick={() => onPractice(item.attempt_id)}>同题组复练</button>}
          </div>
        </li>)}
      </ul>
    </section>
  )
}
