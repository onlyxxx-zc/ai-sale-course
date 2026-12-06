import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { staffRequest, type AttemptSummary, type TrainingGrade, type TrainingPoint, type TrainingResult, type WeakPoint } from '../staffTrainingApi'

const prefix = '/training/assessment'
const panel = 'rounded-xl border border-slate-200 bg-white p-4 sm:p-5'
const action = 'sf-btn-secondary min-h-11'
const primary = 'sf-btn-primary min-h-11'
const field = 'sf-input mt-1 w-full'
const area = 'sf-textarea mt-1 w-full'
const levels = { basic: '基础', intermediate: '进阶', advanced: '高级' } as const
const pools = { study: '自学', diagnostic: '摸底', formal: '正式' } as const
const phases: Record<string, string> = {
  answering: '待作答', cancelled: '已作废', double_scoring: '等待双评分', ai_retry: 'AI 待重试',
  human_pending: '等待管理员评分', needs_review: '分歧待复核', ready_to_publish: '待发布', published: '已发布',
  submitted: '待评分', ai_graded: '初评完成', manual_needed: '待人工复核', reviewed: '已复核',
}
type Level = keyof typeof levels
type Pool = keyof typeof pools
type ExamSlot = { difficulty: Level; count: number; skill?: string }
type Rule = {
  job: string; required: ExamSlot[]; adaptive: ExamSlot[]; version?: number
  diagnostic_count: number; weak_threshold: number; pass_score: number; disagreement: number
}
type Question = {
  id: number; family_id: number; pool: Pool; enabled: boolean; approved: boolean; job: string
  skill: string; difficulty: Level; publication_id: number; prompt: string; answer: string
  points: TrainingPoint[]; redlines: string[]; selection?: string
}
type Source = { id: number; scene: string; version: number }
type Person = { id: number; username: string; job?: string }
type QueueRow = AttemptSummary & { username: string; phase: string }
type Marking = AttemptSummary & {
  phase: string; questions: Question[]; answers: Record<number, string>; ai: TrainingGrade[] | null
  manual: TrainingGrade[] | null; differences: number[]; result: TrainingResult | null
}
type Variant = { id: number; state: 'queued' | 'done' | 'failed'; result?: { prompt?: string; answer?: string } }

function Field({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return <label className={`block min-w-0 text-sm font-medium text-slate-800 ${className || ''}`}>{label}{children}</label>
}

function blankRule(job: string): Rule {
  return {
    job, required: ['退换资格', '处理流程', '承诺边界'].map((skill) => ({ skill, difficulty: 'basic', count: 4 })),
    adaptive: [{ difficulty: 'basic', count: 8 }], diagnostic_count: 5, weak_threshold: 70, pass_score: 75, disagreement: 30,
  }
}

const blankQuestion = {
  publication_id: 0, job: '', skill: '', difficulty: 'basic' as Level, pool: 'study' as Pool,
  prompt: '', answer: '', redlines: '', parent_question_id: undefined as number | undefined,
  rubric: [{ key: 'action', label: '', points: 100 }],
}

export function TrainingManagement() {
  const [tab, setTab] = useState<'queue' | 'bank' | 'rules' | 'employees'>('queue')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [queue, setQueue] = useState<QueueRow[]>([])
  const [marking, setMarking] = useState<Marking>()
  const [gradeById, setGradeById] = useState<Record<number, { points: Record<string, string>; feedback: string; redline: boolean }>>({})
  const [gradeNote, setGradeNote] = useState('')
  const [publishNote, setPublishNote] = useState('')
  const [reviewed, setReviewed] = useState(false)
  const [redlines, setRedlines] = useState<number[]>([])
  const [bank, setBank] = useState<Question[]>([])
  const [sources, setSources] = useState<Source[]>([])
  const [learningSources, setLearningSources] = useState<Source[]>([])
  const [learningSource, setLearningSource] = useState<number>()
  const [people, setPeople] = useState<Person[]>([])
  const [employee, setEmployee] = useState<number>()
  const [weak, setWeak] = useState<WeakPoint[]>()
  const [rule, setRule] = useState<Rule>(blankRule(''))
  const [draft, setDraft] = useState(blankQuestion)
  const [variant, setVariant] = useState<Variant>()
  const [history, setHistory] = useState<TrainingResult[]>()

  function request<T>(path: string, method = 'GET', body?: unknown) {
    return staffRequest<T>(prefix + path, method, body)
  }

  async function run(task: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try { await task() } catch (e) {
      setError(e instanceof Error ? e.message : '当前操作失败，请重试。')
    } finally { setBusy(false) }
  }

  const loadQueue = () => request<QueueRow[]>('/queue').then(setQueue)
  const loadBank = () => Promise.all([request<Question[]>('/bank'), request<Source[]>('/sources')])
    .then(([items, refs]) => { setBank(items); setSources(refs) })
  const loadEmployees = () => staffRequest<Person[]>('/training/employees?limit=100').then(setPeople)

  useEffect(() => {
    let active = true
    staffRequest<QueueRow[]>(prefix + '/queue').then((rows) => { if (active) setQueue(rows) })
      .catch((e: Error) => { if (active) setError(e.message) })
    return () => { active = false }
  }, [])

  const open = async (id: number, preserve = false) => {
    const item = await request<Marking>(`/attempts/${id}/marking`)
    setMarking(item)
    if (preserve) return
    setGradeById(Object.fromEntries(item.questions.map((q) => {
      const score = item.manual?.find((g) => g.question_id === q.id)
      return [q.id, {
        points: Object.fromEntries(q.points.map((p) => [p.key, String(score?.points?.find((n) => n.key === p.key)?.earned ?? '')])),
        feedback: score?.feedback || '', redline: score?.redline || false,
      }]
    })))
    setGradeNote('')
    setPublishNote('')
    setReviewed(false)
    setRedlines(item.result?.confirmed_redlines ?? [])
    setHistory(undefined)
  }

  const show = (next: typeof tab) => {
    setTab(next)
    setMarking(undefined)
    void run(async () => {
      if (next === 'queue') await loadQueue()
      if (next === 'bank') await loadBank()
      if (next === 'employees' || next === 'rules') await loadEmployees()
      if (next === 'employees') setLearningSources(await request<Source[]>('/sources?purpose=staff_learning'))
    })
  }

  const editGrade = (id: number, patch: Partial<(typeof gradeById)[number]>) =>
    setGradeById((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }))
  const scoresFor = (item: Marking) => item.questions.map((q) => ({
    question_id: q.id, redline: gradeById[q.id].redline, feedback: gradeById[q.id].feedback.trim(),
    points: q.points.map((p) => ({ key: p.key, earned: Number(gradeById[q.id].points[p.key]) })),
  }))

  const handleGrade = (e: FormEvent, item: Marking) => {
    e.preventDefault()
    void run(async () => {
      await request(`/attempts/${item.id}/grade`, 'PUT', { reason: gradeNote, scores: scoresFor(item) })
      await open(item.id)
      setNotice('管理员评分已保存。')
    })
  }

  const handlePublish = (e: FormEvent, item: Marking, revise: boolean) => {
    e.preventDefault()
    void run(async () => {
      const result = await request<TrainingResult>(`/attempts/${item.id}/publish`, 'POST', {
        reason: publishNote, confirmed_redlines: redlines, reviewed_disagreements: reviewed,
        revised_grade: revise ? { scores: scoresFor(item) } : undefined,
      })
      await open(item.id)
      setNotice(`成绩已发布 · ${result.score.toFixed(1)} 分 · 第 ${result.version} 版`)
    })
  }

  const gradeFields = (item: Marking) => item.questions.map((q, i) => {
    const entry = gradeById[q.id]
    if (!entry) return null
    return <fieldset className="space-y-3 rounded-lg border border-slate-200 p-3" key={q.id}>
      <legend className="px-1 text-sm font-medium">{i + 1}. {q.skill}</legend>
      <p className="whitespace-pre-wrap break-words text-sm">{q.prompt}</p>
      <p className="whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-2 text-sm">员工答卷 · {item.answers[q.id]}</p>
      <details className="text-sm">
        <summary className="cursor-pointer text-cobalt-700">参考答案和红线</summary>
        <p className="my-2 whitespace-pre-wrap break-words">{q.answer}</p>
        {q.redlines.map((line) => <p key={line} className="text-rose-800">{line}</p>)}
      </details>
      <div className="grid gap-2 sm:grid-cols-2">
        {q.points.map((point) => <Field key={point.key} label={`${point.label}（满分 ${point.points}）`}>
          <input className={field} type="number" min={0} max={point.points} required value={entry.points[point.key]}
            onChange={(e) => editGrade(q.id, { points: { ...entry.points, [point.key]: e.target.value } })} />
        </Field>)}
      </div>
      <Field label="逐题评语">
        <input className={field} required maxLength={120} value={entry.feedback} onChange={(e) => editGrade(q.id, { feedback: e.target.value })} />
      </Field>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" checked={entry.redline} onChange={(e) => editGrade(q.id, { redline: e.target.checked })} />
        判定触及红线
      </label>
    </fieldset>
  })

  const [revising, setRevising] = useState(false)
  function useParent(q: Question) {
    setDraft({
      ...blankQuestion, publication_id: q.publication_id, job: q.job, skill: q.skill, difficulty: q.difficulty,
      pool: q.pool, parent_question_id: q.id, rubric: q.points, redlines: q.redlines.join('\n'),
    })
    setVariant(undefined)
  }
  const staff = people.find((p) => p.id === employee)
  const flagged = marking?.questions.filter((q) => marking.ai?.some((g) => g.question_id === q.id && g.redline) ||
    marking.manual?.some((g) => g.question_id === q.id && g.redline) ||
    (revising && gradeById[q.id]?.redline)) ?? []
  const requireReview = Boolean(flagged.length || marking?.differences.length || revising)

  return <section className={`${panel} min-w-0 space-y-4`} aria-label="培训管理">
    <div className="flex flex-wrap gap-2" aria-label="培训管理功能">
      {([['queue', '答卷与评阅'], ['bank', '题库'], ['rules', '试卷规则'], ['employees', '员工弱项与发卷']] as const)
        .map(([key, label]) => <button key={key} type="button" aria-pressed={key === tab} disabled={busy}
          className={key === tab ? primary : action} onClick={() => show(key)}>{label}</button>)}
    </div>
    {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
    {notice && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}
    {tab === 'queue' && !marking && <>
      <button type="button" className={action} disabled={busy} onClick={() => void run(loadQueue)}>刷新答卷</button>
      {!queue.length && <p className="text-sm text-slate-600">当前没有考核答卷。</p>}
      <ul className="divide-y divide-slate-200">{queue.map((item) => <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
        <div><p className="font-medium">{item.username} · {item.kind === 'formal' ? '正式考核' : '自主摸底'}</p>
          <p className="text-sm text-slate-600">{item.count} 题 · {phases[item.phase]}</p></div>
        {item.state !== 'answering' && <button type="button" className={action} disabled={busy}
          onClick={() => { setRevising(false); void run(() => open(item.id)) }}>打开答卷</button>}
        {item.state === 'answering' && <button type="button" className={action} disabled={busy}
          onClick={() => {
            const reason = window.prompt('填写试卷作废原因')
            if (reason?.trim()) void run(async () => {
              await request(`/attempts/${item.id}/cancel`, 'POST', { reason: reason.trim() })
              await loadQueue()
            })
          }}>作废待答试卷</button>}
      </li>)}</ul>
    </>}
    {tab === 'queue' && marking && <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={action} disabled={busy} onClick={() => { setMarking(undefined); void run(loadQueue) }}>返回答卷列表</button>
        <button type="button" className={action} disabled={busy} onClick={() => void run(() => open(marking.id, true))}>刷新评分状态</button>
        <span className="text-sm text-slate-700">{phases[marking.phase]} · {marking.count} 题</span>
        {marking.state === 'manual_needed' && <button type="button" className={action} disabled={busy} onClick={() => void run(async () => {
          await staffRequest(`/training/attempts/${marking.id}/retry-grading`, 'POST')
          await open(marking.id, true)
        })}>重试 AI 评分</button>}
      </div>
      {marking.result && <p className="rounded-lg bg-slate-50 p-3 text-sm">
        第 {marking.result.version} 版 · {marking.result.score.toFixed(1)} 分 · {marking.result.redline ? '红线未通过' : marking.result.passed ? '通过' : '未通过'}
      </p>}
      {marking.result && <div className="space-y-2">
        <button type="button" className={action} disabled={busy} onClick={() => void run(async () => {
          setHistory(await request<TrainingResult[]>(`/attempts/${marking.id}/history`))
        })}>查看成绩版本</button>
        {history?.map((version) => <p key={version.version} className="text-sm">
          第 {version.version} 版 · {version.score.toFixed(1)} 分 · {version.redline ? '红线未通过' : version.passed ? '通过' : '未通过'}
          {version.reason && ` · ${version.reason}`}
        </p>)}
      </div>}
      {(!marking.manual || (marking.kind === 'diagnostic' && !marking.result)) && <form className="space-y-4" onSubmit={(e) => handleGrade(e, marking)}>
        <h3 className="font-semibold">{marking.kind === 'formal' ? '管理员独立评分' : '复核摸底评分'}</h3>
        {gradeFields(marking)}
        <Field label="评分说明"><input className={field} maxLength={120} required value={gradeNote} onChange={(e) => setGradeNote(e.target.value)} /></Field>
        <button className={primary} disabled={busy}>提交管理员评分</button>
      </form>}
      {marking.kind === 'diagnostic' && marking.ai?.map((g) => <p className="text-sm" key={g.question_id}>AI {g.score} / 10 · {g.feedback}</p>)}
      {marking.kind === 'formal' && marking.manual && marking.ai && <form className="space-y-3" onSubmit={(e) => handlePublish(e, marking, revising)}>
        <h3 className="font-semibold">逐题分差与红线复核</h3>
        {marking.questions.map((q, i) => {
          const ai = marking.ai?.find((g) => g.question_id === q.id)
          const human = marking.manual?.find((g) => g.question_id === q.id)
          return <details key={q.id} className="rounded-lg border border-slate-200 p-3 text-sm">
            <summary className="cursor-pointer">{i + 1}. {q.skill} · 管理员 {human?.score} · AI {ai?.score}
              {marking.differences.includes(q.id) && ' · 待复核'}</summary>
            <p className="mt-2 whitespace-pre-wrap break-words">{q.prompt}</p>
            <p className="mt-2 whitespace-pre-wrap break-words">员工答卷 · {marking.answers[q.id]}</p>
            <p>管理员 · {human?.feedback}</p><p>AI · {ai?.feedback}</p>
            {ai?.points?.map((point) => <p key={point.key}>{point.label} · {point.evidence}</p>)}
          </details>
        })}
        {marking.result && <button type="button" className={action} onClick={() => setRevising(!revising)}>{revising ? '收起评分修订' : '修订管理员评分'}</button>}
        {revising && gradeFields(marking)}
        {flagged.map((q) => <label key={q.id} className="flex min-h-11 items-center gap-2 break-words text-sm">
          <input type="checkbox" checked={redlines.includes(q.id)} onChange={(e) => setRedlines((old) => e.target.checked ? [...old, q.id] : old.filter((id) => id !== q.id))} />
          确认红线 · 第 {marking.questions.indexOf(q) + 1} 题 {q.skill}
        </label>)}
        {requireReview && <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" required checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} />
          已复核分差和红线候选项</label>}
        <Field label={marking.result ? '修订理由' : '发布说明'}><input className={field} maxLength={120} required value={publishNote} onChange={(e) => setPublishNote(e.target.value)} /></Field>
        <button className={primary} disabled={busy}>{marking.result ? '发布修订成绩' : '发布成绩'}</button>
      </form>}
      {marking.kind === 'formal' && marking.manual && !marking.ai && <p className="text-sm text-slate-600">管理员已评分，等待 AI 评分完成后发布。</p>}
    </div>}
    {tab === 'employees' && <div className="space-y-3">
      <Field label="员工">
        <select className={field} value={employee ?? ''} onChange={(e) => { setEmployee(Number(e.target.value) || undefined); setWeak(undefined) }}>
          <option value="">选择员工</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.username} · {p.job || '未设置岗位'}</option>)}
        </select>
      </Field>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={action} disabled={busy || !staff?.job} onClick={() => void run(async () => {
          setWeak(await request<WeakPoint[]>(`/employees/${employee}/weaknesses`))
        })}>查看易错项</button>
        <button type="button" className={primary} disabled={busy || !staff?.job} onClick={() => void run(async () => {
          const assigned = await request<{ count: number }>(`/employees/${employee}/exam`, 'POST')
          setNotice(`${staff?.username} 的 ${assigned.count} 道正式题已可作答。`)
        })}>发放 20 题正式卷</button>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="已发布的学习资料" className="flex-1">
          <select className={field} value={learningSource ?? ''} onChange={(e) => setLearningSource(Number(e.target.value) || undefined)}>
            <option value="">选择要分配的资料</option>
            {learningSources.map((source) => <option key={source.id} value={source.id}>{source.scene} · 版本 {source.version}</option>)}
          </select>
        </Field>
        <button type="button" className={action} disabled={busy || !staff?.job || !learningSource} onClick={() => void run(async () => {
          await staffRequest(`/training/employees/${employee}/learning`, 'POST', { publication_id: learningSource })
          setNotice(`学习资料已分配给 ${staff?.username}。`)
        })}>分配学习资料</button>
      </div>
      {weak && (weak.length ? weak.map((item) => <p key={item.skill + item.point_key} className="text-sm">
        {item.skill} · {item.label} · {item.mastered ? '已掌握' : '待复练'} · 失分 {item.misses} 次
      </p>) : <p className="text-sm text-slate-600">暂无易错记录。</p>)}
    </div>}
    {tab === 'rules' && <form className="space-y-4" onSubmit={(e) => {
      e.preventDefault()
      const { version, ...input } = rule
      void run(async () => {
        const saved = await request<Rule>('/blueprint', 'POST', input)
        setRule(saved)
        setNotice(`已保存第 ${saved.version} 版规则。`)
      })
    }}>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="岗位名称" className="flex-1">
          <input className={field} required maxLength={80} list="training-jobs" value={rule.job}
            onChange={(e) => setRule({ ...rule, job: e.target.value })} />
        </Field>
        <datalist id="training-jobs">{[...new Set(people.map((p) => p.job).filter(Boolean))].map((name) => <option key={name} value={name} />)}</datalist>
        <button type="button" className={action} disabled={busy || !rule.job.trim()} onClick={() => void run(async () => {
          const current = await request<Rule | null>(`/blueprint?job=${encodeURIComponent(rule.job.trim())}`)
          setRule(current || blankRule(rule.job))
        })}>读取已保存规则</button>
      </div>
      {(['required', 'adaptive'] as const).map((group) => <fieldset key={group} className="space-y-2 rounded-lg border border-slate-200 p-3">
        <legend className="px-1 text-sm font-semibold">{group === 'required' ? '岗位必考 · 12 题' : '个人弱项 · 8 题'}</legend>
        {rule[group].map((slot, index) => {
          const update = (patch: Partial<ExamSlot>) => setRule({ ...rule, [group]: rule[group].map((row, i) => i === index ? { ...row, ...patch } : row) })
          return <div className="grid grid-cols-2 items-end gap-2 sm:grid-cols-[1fr_1fr_1fr_auto]" key={index}>
            {group === 'required' && <Field label="能力"><input className={field} required maxLength={80} value={slot.skill || ''} onChange={(e) => update({ skill: e.target.value })} /></Field>}
            <Field label="难度"><select className={field} value={slot.difficulty} onChange={(e) => update({ difficulty: e.target.value as Level })}>
              {Object.entries(levels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select></Field>
            <Field label="题数"><input className={field} type="number" min={1} max={12} required value={slot.count} onChange={(e) => update({ count: Number(e.target.value) })} /></Field>
            <button type="button" className={action} disabled={rule[group].length <= 1}
              onClick={() => setRule({ ...rule, [group]: rule[group].filter((_, i) => i !== index) })}>移除</button>
          </div>
        })}
        <button type="button" className={action} disabled={rule[group].length >= (group === 'required' ? 12 : 8)}
          onClick={() => setRule({ ...rule, [group]: [...rule[group], { difficulty: 'basic', count: 1, ...(group === 'required' ? { skill: '' } : {}) }] })}>添加出题要求</button>
      </fieldset>)}
      <div className="grid grid-cols-2 gap-3">
        {([['diagnostic_count', '摸底题量', 10], ['weak_threshold', '易错阈值（百分制）', 100], ['pass_score', '正式考核通过线', 100], ['disagreement', '触发复核的单题分差（百分制）', 100]] as const)
          .map(([key, label, max]) => <Field key={key} label={label}>
            <input className={field} type="number" min={1} max={max} required value={rule[key]}
              onChange={(e) => setRule({ ...rule, [key]: Number(e.target.value) })} />
          </Field>)}
      </div>
      <button className={primary} disabled={busy || rule.required.reduce((n, x) => n + x.count, 0) !== 12 ||
        rule.adaptive.reduce((n, x) => n + x.count, 0) !== 8}>保存试卷规则</button>
    </form>}
    {tab === 'bank' && <div className="space-y-4">
      <form className="space-y-3" onSubmit={(e) => {
        e.preventDefault()
        void run(async () => {
          await request('/bank', 'POST', { ...draft, redlines: draft.redlines.split('\n').map((r) => r.trim()).filter(Boolean) })
          setDraft(blankQuestion)
          setVariant(undefined)
          await loadBank()
          setNotice('题目已保存，审核启用后才能抽取。')
        })
      }}>
        <h3 className="font-semibold">{draft.parent_question_id ? `编写题目 ${draft.parent_question_id} 的变式` : '编写题目'}</h3>
        {variant && <div className="flex flex-wrap items-center gap-2 text-sm">
          <p role="status">{variant.state === 'queued' ? 'AI 正在起草变式' : variant.state === 'done' ? '已填入草稿，请检查题面和参考答案。' : 'AI 起草失败，可以重新生成或手工编写。'}</p>
          {variant.state === 'queued' && <button className={action} type="button" disabled={busy} onClick={() => void run(async () => {
            const current = await request<Variant>(`/variant-drafts/${variant.id}`)
            setVariant(current)
            if (current.state === 'done' && current.result?.prompt && current.result.answer) {
              setDraft((old) => ({ ...old, prompt: current.result!.prompt!, answer: current.result!.answer! }))
            }
          })}>读取 AI 草稿</button>}
        </div>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="已发布题源"><select className={field} required disabled={Boolean(draft.parent_question_id)} value={draft.publication_id || ''}
            onChange={(e) => setDraft({ ...draft, publication_id: Number(e.target.value) })}>
            <option value="">选择题源</option>
            {sources.map((source) => <option key={source.id} value={source.id}>{source.scene} · 版本 {source.version}</option>)}
          </select></Field>
          <Field label="岗位"><input className={field} required maxLength={80} readOnly={Boolean(draft.parent_question_id)} value={draft.job} onChange={(e) => setDraft({ ...draft, job: e.target.value })} /></Field>
          <Field label="能力"><input className={field} required maxLength={80} readOnly={Boolean(draft.parent_question_id)} value={draft.skill} onChange={(e) => setDraft({ ...draft, skill: e.target.value })} /></Field>
          <Field label="难度"><select className={field} disabled={Boolean(draft.parent_question_id)} value={draft.difficulty} onChange={(e) => setDraft({ ...draft, difficulty: e.target.value as Level })}>
            {Object.entries(levels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></Field>
          <Field label="题池"><select className={field} value={draft.pool} onChange={(e) => setDraft({ ...draft, pool: e.target.value as Pool })}>
            {Object.entries(pools).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></Field>
        </div>
        <Field label="题面"><textarea className={area} required value={draft.prompt} onChange={(e) => setDraft({ ...draft, prompt: e.target.value })} /></Field>
        <Field label="参考答案"><textarea className={area} required value={draft.answer} onChange={(e) => setDraft({ ...draft, answer: e.target.value })} /></Field>
        <fieldset className="space-y-2 rounded-lg border border-slate-200 p-3" disabled={Boolean(draft.parent_question_id)}>
          <legend className="px-1 text-sm font-semibold">评分点 · 满分合计 100</legend>
          {draft.rubric.map((point, index) => {
            const change = (patch: Partial<TrainingPoint>) => setDraft({ ...draft, rubric: draft.rubric.map((p, i) => i === index ? { ...p, ...patch } : p) })
            return <div className="grid grid-cols-2 items-end gap-2 sm:grid-cols-[1fr_2fr_1fr_auto]" key={index}>
              <Field label="编号"><input className={field} required pattern="[a-z][a-z0-9_\-]{0,39}" value={point.key} onChange={(e) => change({ key: e.target.value })} /></Field>
              <Field label="评分标准"><input className={field} required maxLength={120} value={point.label} onChange={(e) => change({ label: e.target.value })} /></Field>
              <Field label="满分"><input className={field} type="number" min={1} max={100} required value={point.points} onChange={(e) => change({ points: Number(e.target.value) })} /></Field>
              <button type="button" className={action} disabled={draft.rubric.length <= 1}
                onClick={() => setDraft({ ...draft, rubric: draft.rubric.filter((_, i) => i !== index) })}>移除</button>
            </div>
          })}
          <button type="button" className={action} disabled={draft.rubric.length >= 10}
            onClick={() => setDraft({ ...draft, rubric: [...draft.rubric, { key: '', label: '', points: 1 }] })}>添加评分点</button>
        </fieldset>
        <Field label="业务红线（每行一项）"><textarea className={area} readOnly={Boolean(draft.parent_question_id)} value={draft.redlines}
          onChange={(e) => setDraft({ ...draft, redlines: e.target.value })} /></Field>
        <div className="flex flex-wrap gap-2">
          <button className={primary} disabled={busy || draft.rubric.reduce((n, p) => n + p.points, 0) !== 100}>保存题目</button>
          {draft.parent_question_id && <>
            <button type="button" className={action} disabled={busy || variant?.state === 'queued'} onClick={() => void run(async () => {
              setVariant(await request<Variant>(`/bank/${draft.parent_question_id}/variant-drafts`, 'POST'))
            })}>生成 AI 变式草稿</button>
            <button type="button" className={action} onClick={() => { setDraft(blankQuestion); setVariant(undefined) }}>返回新建原题</button>
          </>}
        </div>
      </form>
      <ul className="divide-y divide-slate-200">{bank.map((q) => <li key={q.id} className="space-y-2 py-3">
        <p className="break-words font-medium">{q.prompt}</p>
        <p className="text-sm text-slate-600">{q.job} · {q.skill} · {pools[q.pool]} · {q.approved && q.enabled ? '已启用' : '待审核或已停用'}</p>
        <details className="text-sm"><summary className="cursor-pointer text-cobalt-700">查看答案和评分点</summary>
          <p className="my-2 break-words">{q.answer}</p>
          {q.points.map((point) => <p key={point.key}>{point.label} · {point.points} 分</p>)}
        </details>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={action} disabled={busy} onClick={() => useParent(q)}>创建变式</button>
          <button type="button" className={action} disabled={busy} onClick={() => void run(async () => {
            await request(`/bank/${q.id}/availability`, 'PUT', { enabled: !(q.approved && q.enabled) })
            await loadBank()
          })}>{q.approved && q.enabled ? '停用' : '审核并启用'}</button>
        </div>
      </li>)}</ul>
    </div>}
  </section>
}
