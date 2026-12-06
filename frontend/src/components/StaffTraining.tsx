import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, BookOpen, CheckCircle2, ClipboardList, ListChecks } from 'lucide-react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { staffApi, StaffApiError, type AttemptSummary, type LearningMaterial, type StaffAttempt, type StudyQuestion, type WeakPoint } from '../staffTrainingApi'
import { PageHeader } from './WorkspaceUI'
import { TrainingManagement } from './TrainingManagement'
import { LearningLibrary, PracticeHome, TrainingLoading, WeaknessNotebook, trainingMaterialPath } from './TrainingPages'

const statuses: Record<AttemptSummary['state'], string> = {
  answering: '待作答',
  submitted: '等待评分',
  ai_graded: 'AI 初评完成',
  manual_needed: '等待主管复核',
  reviewed: '主管已复核',
  published: '成绩已发布',
  cancelled: '已作废',
}
const examStatuses: Record<string, string> = {
  double_scoring: '等待双评分', ai_retry: '等待 AI 评分重试', human_pending: '等待管理员评分',
  needs_review: '分歧待复核', ready_to_publish: '待发布',
}
const kindLabels: Record<AttemptSummary['kind'], string> = {
  practice: '情境练习', exam: '岗位考核', diagnostic: '自主摸底', formal: '正式考核',
}
const card = 'min-w-0 rounded-xl border border-slate-200 bg-white p-4 sm:p-5'
const btn = 'sf-btn-secondary min-h-11'
const primary = 'sf-btn-primary min-h-11'

type TrainingPage = 'learning' | 'practice' | 'weaknesses'

const pageDetails = {
  learning: { icon: BookOpen, title: '学习资料', description: '阅读已发布的 SOP 和业务规则，记录自己的学习进度。' },
  practice: { icon: ListChecks, title: '情境练习', description: '通过自学题、自主摸底或资料练习检验掌握情况。' },
  weaknesses: { icon: ClipboardList, title: '我的易错题', description: '查看评分中的失分点，按题组复练。' },
}
const attemptPath = (id: number) => `/training/practice/attempts/${id}`

export default function StaffTraining({ page }: { page: TrainingPage }) {
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  const materialId = Number(pathname.match(/\/materials\/(\d+)\/?$/)?.[1]) || undefined
  const routedAttemptId = Number(pathname.match(/\/attempts\/(\d+)\/?$/)?.[1]) || undefined
  const resumeFrom = Number(new URLSearchParams(search).get('after')) || undefined
  const [role, setRole] = useState('')
  const [manage, setManage] = useState(false)
  const [study, setStudy] = useState<StudyQuestion>()
  const [weaknesses, setWeaknesses] = useState<WeakPoint[]>()
  const [draftStatus, setDraftStatus] = useState('')
  const [draftDirty, setDraftDirty] = useState(false)
  const [materials, setMaterials] = useState<LearningMaterial[] | null>(null)
  const [attempts, setAttempts] = useState<AttemptSummary[]>([])
  const [historyLoaded, setHistoryLoaded] = useState(false)
  const [attempt, setAttempt] = useState<StaffAttempt>()
  const [answers, setAnswers] = useState<Record<number, string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [overviewError, setOverviewError] = useState('')
  const [historyError, setHistoryError] = useState('')
  const [attemptError, setAttemptError] = useState('')
  const [retryingScoreFor, setRetryingScoreFor] = useState<number>()
  const refreshScore = useRef<() => void>()
  const draftQueue = useRef<Promise<unknown>>(Promise.resolve())

  const handleError = useCallback((e: unknown) => {
    setError(e instanceof StaffApiError ? e.message : '员工培训服务连接失败，请重试。')
  }, [])

  const [overviewRevision, setOverviewRevision] = useState(0)

  useEffect(() => {
    let cancelled = false
    try { sessionStorage.removeItem('staff_training_hub_token') } catch { /* Storage may be unavailable. */ }
    // Load the account first so the first visit creates a single training identity.
    staffApi.me().then(async (user) => {
      if (cancelled) return
      setRole(user.role)
      const reportOverview = (e: unknown) => e instanceof StaffApiError ? e.message : '加载失败，请重试。'
      await Promise.all([
        staffApi.learning().then((reading) => { if (!cancelled) setMaterials(reading) })
          .catch((e) => { if (!cancelled) setOverviewError(reportOverview(e)) }),
        staffApi.attempts().then((history) => {
          if (!cancelled) {
            setAttempts(history)
            setHistoryLoaded(true)
          }
        })
          .catch((e) => { if (!cancelled) setHistoryError(reportOverview(e)) }),
      ])
    }).catch((e) => { if (!cancelled) setOverviewError(e instanceof StaffApiError ? e.message : '无法连接员工培训服务。') })
    return () => { cancelled = true }
  }, [overviewRevision, handleError])

  useEffect(() => {
    setManage(false)
    setError('')
    setNotice('')
    setStudy(undefined)
  }, [page, materialId])

  useEffect(() => {
    let cancelled = false
    setAttempt(undefined)
    setAttemptError('')
    setAnswers({})
    setDraftDirty(false)
    setDraftStatus('')
    if (routedAttemptId) {
      staffApi.loadAttempt(routedAttemptId).then((item) => {
        if (cancelled) return
        setAnswers(item.draft || {})
        setAttempt(item)
      }).catch((e) => {
        if (!cancelled) setAttemptError(e instanceof StaffApiError ? e.message : '无法读取作答记录。')
      })
    }
    return () => { cancelled = true }
  }, [routedAttemptId, overviewRevision])

  useEffect(() => {
    if (page !== 'weaknesses') return
    let cancelled = false
    setWeaknesses(undefined)
    staffApi.weaknesses().then((items) => {
      if (!cancelled) setWeaknesses(items)
    }).catch((e) => { if (!cancelled) handleError(e) })
    return () => { cancelled = true }
  }, [page, overviewRevision, handleError])

  const waiting = attempt?.state === 'submitted' || attempt?.state === 'manual_needed' ||
    (attempt?.kind === 'formal' && attempt?.state === 'ai_graded')
  const attemptId = attempt?.id
  useEffect(() => {
    if (!waiting || !attemptId) return
    let stopped = false
    let inFlight = false
    let retryDelay = 3500
    let timer: number | undefined
    const schedule = (delay: number) => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => void refresh(), delay)
    }
    const refresh = async () => {
      if (stopped || inFlight) return
      window.clearTimeout(timer)
      inFlight = true
      try {
        const fresh = await staffApi.loadAttempt(attemptId)
        if (stopped) return
        retryDelay = 3500
        setRetryingScoreFor(undefined)
        setAttempt(fresh)
        setAttempts((prev) => prev.map((item) => item.id === fresh.id ? fresh : item))
        if (fresh.state === 'submitted' || fresh.state === 'manual_needed' ||
          (fresh.kind === 'formal' && fresh.state === 'ai_graded')) {
          schedule(fresh.state === 'submitted' ? 3500 : 15000)
        }
      } catch (e) {
        if (stopped) return
        if (e instanceof StaffApiError && e.retryable) {
          setRetryingScoreFor(attemptId)
          schedule(retryDelay)
          retryDelay = Math.min(retryDelay * 2, 15000)
        } else {
          setRetryingScoreFor(undefined)
          handleError(e)
        }
      } finally {
        inFlight = false
      }
    }
    const refreshNow = () => { void refresh() }
    refreshScore.current = refreshNow
    window.addEventListener('online', refreshNow)
    schedule(attempt?.state === 'manual_needed' ? 15000 : 3500)
    return () => {
      stopped = true
      window.clearTimeout(timer)
      window.removeEventListener('online', refreshNow)
      refreshScore.current = undefined
    }
  }, [waiting, attemptId, attempt?.state, handleError])

  const structuredAnswer = attempt?.state === 'answering' && ['diagnostic', 'formal'].includes(attempt.kind)
  const queueDraft = useCallback((id: number, snapshot: Record<number, string>) => {
    const save = draftQueue.current.then(() => staffApi.draft(id, snapshot))
    draftQueue.current = save.catch(() => undefined)
    return save
  }, [])

  useEffect(() => {
    if (!structuredAnswer || !attemptId || !draftDirty || busy) return
    let stopped = false
    const save = () => {
      void queueDraft(attemptId, answers).then(() => {
        if (!stopped) {
          setDraftStatus('草稿已保存')
          setDraftDirty(false)
        }
      }).catch(() => { if (!stopped) setDraftStatus('草稿暂未同步，联网后重试') })
    }
    const timer = window.setTimeout(save, 900)
    window.addEventListener('online', save)
    return () => {
      stopped = true
      window.clearTimeout(timer)
      window.removeEventListener('online', save)
    }
  }, [attemptId, structuredAnswer, draftDirty, answers, busy, queueDraft])

  const run = async (action: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try { await action() } catch (e) { handleError(e) } finally { setBusy(false) }
  }

  const openAttempt = (id: number) => navigate(attemptPath(id))
  const refreshHistory = () => {
    void staffApi.attempts().then((history) => {
      setAttempts(history)
      setHistoryLoaded(true)
      setHistoryError('')
    }).catch(() => setHistoryError('暂时无法更新作答记录。'))
  }

  const material = materials?.find((item) => item.publication_id === materialId)
  const source = attempt?.sources.find((entry) => entry.learning_publication_id != null)
  const needsPractice = attempt?.feedback.some((item) => item.score < 7 || item.redline)
  const currentHistory = historyLoaded ? attempts.slice(0, 10) : null

  const startPractice = (item: LearningMaterial) => void run(async () => {
    if (item.assignment === null) return
    const result = await staffApi.practice(item.assignment, resumeFrom)
    openAttempt(result.attempt_id)
    refreshHistory()
  })

  const startDiagnostic = (afterId?: number) => void run(async () => {
    const result = await staffApi.diagnostic(afterId)
    openAttempt(result.attempt_id)
    refreshHistory()
  })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!attempt || attempt.state !== 'answering') return
    const submission = attempt.questions.map(({ id: question_id }) => ({
      question_id, text: answers[question_id]?.trim() ?? '',
    }))
    if (submission.some(({ text }) => !text)) return
    const id = attempt.id
    void run(async () => {
      let submitted: AttemptSummary
      try {
        submitted = await staffApi.submit(id, submission)
      } catch (e) {
        if (e instanceof StaffApiError && e.retryable) {
          throw new StaffApiError(e.status, '暂时无法确认是否提交成功，当前页面已保留答案。网络恢复后可再点一次「提交答案」。')
        }
        throw e
      }
      // A retry may return a graded summary. The polling loop fetches the actual feedback.
      const state = submitted.state === 'ai_graded' || submitted.state === 'reviewed' ? 'submitted' : submitted.state
      setAttempt({ ...attempt, ...submitted, state })
      setAttempts((prev) => prev.map((item) => item.id === id ? submitted : item))
      setAnswers({})
      setDraftDirty(false)
      setDraftStatus('')
    })
  }

  const retryOverview = () => {
    setOverviewError('')
    setHistoryError('')
    setError('')
    setOverviewRevision((value) => value + 1)
  }
  const heading = pageDetails[page]

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader icon={heading.icon} title={manage ? '培训管理' : heading.title} description={manage ? undefined : heading.description} actions={
        page === 'learning' && !materialId && ['admin', 'trainer'].includes(role) &&
          <button type="button" className={btn} onClick={() => { setManage(!manage); setError('') }}>{manage ? '返回学习资料' : '培训管理'}</button>
      } />

      <div className="min-h-0 flex-1 overflow-auto bg-slate-50/65 p-4 sm:p-6">
        <div className="mx-auto max-w-[1440px] space-y-5">
          {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</p>}
          {notice && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</p>}
          {manage ? <TrainingManagement /> : (page === 'learning' && materials === null) || (routedAttemptId && !attempt) ? (
            <section className={card}>
              {routedAttemptId ? attemptError ? <><p role="alert" className="mb-3 text-sm text-rose-800">{attemptError}</p><button type="button" className={btn} onClick={retryOverview}>重试</button></>
                : <TrainingLoading text="正在读取作答记录…" />
                : overviewError ? <><p role="alert" className="mb-3 text-sm text-rose-800">{overviewError}</p><button type="button" className={btn} onClick={retryOverview}>重试</button></>
                  : <TrainingLoading text="正在读取学习资料…" />}
            </section>
          ) : (
            <>
              {(materialId || routedAttemptId || (page === 'practice' && study)) && (
                <button type="button" className={btn} disabled={busy || draftDirty} onClick={() => {
                  navigate(page === 'learning' ? '/training' : '/training/practice')
                  setStudy(undefined)
                  setError('')
                  setNotice('')
                }}><ArrowLeft size={15} aria-hidden /> {page === 'learning' ? '返回资料列表' : '返回练习列表'}</button>
              )}
              {routedAttemptId && attempt ? (
                <section className={`${card} space-y-4`} aria-label="情境练习">
                  <div className="flex flex-wrap justify-between gap-2">
                    <h2 className="font-semibold text-slate-900">{kindLabels[attempt.kind]}</h2>
                    <span role="status" className="rounded-md bg-slate-100 px-2.5 py-1 text-sm text-slate-700">{examStatuses[attempt.phase || ''] || statuses[attempt.state]}</span>
                  </div>
                  {attempt.result && <p className="rounded-lg bg-slate-50 p-3 text-sm font-medium">
                    最终成绩 {attempt.result.score.toFixed(1)} / 100 · {attempt.result.redline ? '红线未通过' : attempt.result.passed ? '通过' : '未通过'}
                    <span className="mt-1 block font-normal">管理员 {attempt.result.manual_score} · AI {attempt.result.ai_score}</span>
                  </p>}
                  {structuredAnswer && <p role="status" className="text-sm text-slate-600">
                    已答 {attempt.questions.filter((q) => answers[q.id]?.trim()).length} / {attempt.questions.length} 题
                    {draftStatus && ` · ${draftStatus}`}
                    {draftDirty && <button type="button" className="ml-3 text-cobalt-700 underline" onClick={() => void run(async () => {
                      await queueDraft(attempt.id, answers)
                      setDraftDirty(false)
                      setDraftStatus('草稿已保存')
                    })}>保存草稿</button>}
                  </p>}
                  {attempt.sources.map((entry) => <p key={entry.publication_id} className="text-xs text-slate-600">出题依据 · {entry.scene} · 版本 {entry.version}</p>)}
                  <form className="space-y-4" onSubmit={submit}>
                    {attempt.questions.map((question, index) => {
                      const score = attempt.feedback.find((item) => item.question_id === question.id)
                      return <div key={question.id} className="space-y-3 border-t border-slate-200 pt-4">
                        <h3 className="font-medium text-slate-900">{index + 1}. {question.skill}</h3>
                        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-700">{question.prompt}</p>
                        {attempt.state === 'answering' && <label className="block text-sm font-medium text-slate-800">你的处理方式
                          <textarea className="sf-textarea mt-1 w-full min-h-32" required disabled={busy} maxLength={structuredAnswer ? 3000 : 30000} value={answers[question.id] || ''}
                            onChange={(e) => {
                              setAnswers({ ...answers, [question.id]: e.target.value })
                              if (structuredAnswer) { setDraftDirty(true); setDraftStatus('正在保存草稿…') }
                            }} />
                        </label>}
                        {score && <div className="space-y-2 rounded-lg bg-slate-50 p-3 text-sm leading-relaxed">
                          <p className="font-medium">{score.score} / 10 分{score.redline && attempt.kind !== 'formal'
                            ? attempt.kind === 'diagnostic' && attempt.state !== 'reviewed' ? ' · 红线待确认' : ' · 触及红线'
                            : ''}</p>
                          <p className="break-words">{score.feedback}</p>
                          {score.points?.map((point) => <p key={point.key}>{point.label} {point.earned / 10} / {point.points / 10} 分
                            {point.evidence && ` · ${point.evidence}`}</p>)}
                          {question.reference && <details><summary className="cursor-pointer text-cobalt-700">参考处理</summary>
                            <p className="mt-1 whitespace-pre-wrap break-words">{question.reference}</p></details>}
                          <details>
                            <summary className="cursor-pointer text-cobalt-700">反馈题目或资料问题</summary>
                            <div className="mt-2 flex flex-wrap gap-2">
                              {['资料过期', '题目与资料不符', '评分有疑问'].map((reason) => <button type="button" key={reason} className={btn} disabled={busy}
                                onClick={() => void run(async () => {
                                  await staffApi.report(attempt.id, question.id, reason)
                                  setNotice('已反馈给资料审核人员。')
                                })}>{reason}</button>)}
                            </div>
                          </details>
                        </div>}
                      </div>
                    })}
                    {attempt.state === 'answering' && <button className={primary} disabled={busy || attempt.questions.some((item) => !answers[item.id]?.trim())}>提交答案</button>}
                  </form>
                  {waiting && retryingScoreFor === attempt.id && <p role="status" className="text-sm text-amber-900">
                    暂时连不上评分服务，连接恢复后会自动刷新。
                  </p>}
                  {waiting && <button type="button" className={btn} disabled={busy} onClick={() => refreshScore.current?.()}>
                    刷新评分
                  </button>}
                  {source?.learning_publication_id && attempt.feedback.length > 0 && (
                    <Link className={primary} to={trainingMaterialPath(source.learning_publication_id) +
                      (needsPractice && attempt.kind === 'practice' ? `?after=${attempt.id}` : '')}>
                      <BookOpen size={16} aria-hidden /> {needsPractice ? '回看学习资料' : '查看出题依据'}
                    </Link>
                  )}
                </section>
              ) : material ? (
                <section className={`${card} space-y-4`} aria-label="学习资料">
                  <div>
                    <h2 className="font-semibold text-slate-900">{material.scene}</h2>
                    <p className="mt-1 text-xs text-slate-600">已发布 · 版本 {material.version}{material.valid_until ? ` · 有效至 ${new Date(material.valid_until).toLocaleDateString('zh-CN')}` : ''}</p>
                  </div>
                  <p className="break-words text-sm text-slate-600">
                    {[material.scope.shop, material.scope.platform, material.scope.sku, material.scope.conditions].filter(Boolean).join(' · ')}
                  </p>
                  <div className="whitespace-pre-wrap break-words border-t border-slate-200 pt-4 text-sm leading-7 text-slate-800">{material.content}</div>
                  {!material.completed ? <button type="button" className={primary} disabled={busy} onClick={() => void run(async () => {
                    const progress = await staffApi.complete(material.publication_id)
                    setMaterials((prev) => prev?.map((item) => item.publication_id === material.publication_id ? { ...item, ...progress } : item) ?? null)
                  })}><CheckCircle2 size={16} aria-hidden /> 标记已学</button>
                    : material.practice_available ? <button type="button" className={primary} disabled={busy} onClick={() => startPractice(material)}>
                      {resumeFrom ? '开始同场景复练' : '开始或继续情境练习'}
                    </button> : <p className="flex items-center gap-2 text-sm text-emerald-700"><CheckCircle2 size={16} aria-hidden /> 已学</p>}
                </section>
              ) : page === 'weaknesses' ? (
                weaknesses ? <WeaknessNotebook items={weaknesses} busy={busy} onOpen={openAttempt} onPractice={startDiagnostic} />
                  : <section className={card}>
                    {error ? <button type="button" className={btn} onClick={retryOverview}>重新加载</button>
                      : <TrainingLoading text="正在读取易错题…" />}
                  </section>
              ) : page === 'practice' && study ? (
                <section className={`${card} space-y-3`}>
                  <h2 className="font-semibold">{study.skill}</h2>
                  <p className="whitespace-pre-wrap break-words">{study.prompt}</p>
                  <details className="rounded-lg bg-slate-50 p-3">
                    <summary className="cursor-pointer font-medium">查看参考答案和评分点</summary>
                    <p className="my-2 whitespace-pre-wrap break-words">{study.answer}</p>
                    {study.points.map((point) => <p key={point.key} className="text-sm">{point.label} · {point.points / 10} 分</p>)}
                    {study.redlines.map((line) => <p key={line} className="text-sm text-rose-800">红线 · {line}</p>)}
                  </details>
                  <button className={btn} type="button" disabled={busy} onClick={() => void run(async () => setStudy(await staffApi.study()))}>换一道自学题</button>
                </section>
              ) : page === 'practice' ? (
                <PracticeHome materials={materials ?? []} history={currentHistory} historyError={historyError || overviewError}
                  busy={busy} resumeDiagnostic={attempts.some((item) => item.kind === 'diagnostic' && item.state === 'answering')}
                  onStudy={() => void run(async () => setStudy(await staffApi.study()))} onDiagnostic={() => startDiagnostic()}
                  onPractice={startPractice} onRetry={retryOverview} onOpen={openAttempt}
                  kindLabels={kindLabels} statuses={statuses} />
              ) : materialId ? (
                <section className={card}>
                  <h2 className="font-semibold text-slate-900">这份资料已不可用</h2>
                  <p className="mt-2 text-sm text-slate-600">请返回资料列表，查看当前有效的发布版本。</p>
                </section>
              ) : (
                <LearningLibrary materials={materials ?? []} />

              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
