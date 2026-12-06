import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  AlertCircle,
  ArrowRight,
  Bot,
  CheckCircle2,
  ChevronLeft,
  ClipboardList,
  Loader2,
  Play,
  Plus,
  Send,
  Trash2,
  Trophy,
  UserCheck,
  XCircle,
} from 'lucide-react'
import { EmptyPanel, PageHeader } from './WorkspaceUI'
import ConfirmDialog from './ConfirmDialog'
import {
  aiGradeAttempt,
  deleteQuiz,
  generateQuiz,
  getQuiz,
  getQuizAttempt,
  getQuizAttempts,
  getQuizList,
  getQuizScenes,
  previewQuizPlan,
  humanReviewAttempt,
  startQuizAttempt,
  submitQuizAnswers,
  type QuizAttemptData,
  type QuizData,
  type QuizScene,
} from '../api'
import { useAuth } from '../contexts/AuthContext'
import { getErrorMessage } from '../utils/errorMessage'
import { cn } from '../utils'

type Phase = 'list' | 'generating' | 'answering' | 'submitting' | 'ai_grading' | 'review'

const DIFFICULTY_LABELS: Record<string, { text: string; badgeClass: string }> = {
  easy: { text: '简单', badgeClass: 'bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-200/80' },
  medium: { text: '中等', badgeClass: 'bg-amber-50 text-amber-700 ring-1 ring-inset ring-amber-200/80' },
  hard: { text: '困难', badgeClass: 'bg-rose-50 text-rose-700 ring-1 ring-inset ring-rose-200/80' },
}

export default function QuizView() {
  const { user } = useAuth()
  const [phase, setPhase] = useState<Phase>('list')
  const [quizzes, setQuizzes] = useState<QuizData[]>([])
  const [attempts, setAttempts] = useState<QuizAttemptData[]>([])
  const [currentQuiz, setCurrentQuiz] = useState<QuizData | null>(null)
  const [currentAttempt, setCurrentAttempt] = useState<QuizAttemptData | null>(null)
  const [attemptId, setAttemptId] = useState<number | null>(null)
  const [answers, setAnswers] = useState<Record<number, string>>({})
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [scenes, setScenes] = useState<QuizScene[]>([])
  const [scenesLoaded, setScenesLoaded] = useState(false)
  const [scenesError, setScenesError] = useState('')
  const [maxCount, setMaxCount] = useState(20)
  const [genCategory, setGenCategory] = useState<'all' | 'selected'>('all')
  const [selectedScenes, setSelectedScenes] = useState<string[]>([])
  const [genCount, setGenCount] = useState(20)
  const [preview, setPreview] = useState<{ key: string; rows?: Array<QuizScene & { count: number }>; error?: string }>()
  const [generated, setGenerated] = useState('')
  const [humanScore, setHumanScore] = useState<number>(0)
  const [humanFeedback, setHumanFeedback] = useState('')
  const [activeTab, setActiveTab] = useState<'quizzes' | 'history'>('quizzes')
  const [deletingQuiz, setDeletingQuiz] = useState<QuizData | null>(null)
  const scopeSize = genCategory === 'all' ? scenes.length : selectedScenes.length
  const minCount = Math.max(1, Math.min(maxCount, scopeSize))
  const sceneLabel = (id: string) => {
    if (id === 'all') return '全场景'
    if (id === 'selected') return '指定场景'
    return scenes.find((item) => item.id === id)?.label || id
  }
  const generating = phase === 'generating'
  const planInput = useMemo(() => ({
    category: genCategory, count: genCount, scene_ids: genCategory === 'selected' ? selectedScenes : undefined,
  }), [genCategory, genCount, selectedScenes])
  const planKey = JSON.stringify(planInput)
  const activePreview = preview?.key === planKey ? preview : undefined
  const validInputs = scopeSize > 0 && scopeSize <= maxCount && Number.isInteger(genCount) && genCount >= scopeSize && genCount <= maxCount
  const groups = useMemo(() => {
    const result = new Map<string, QuizScene[]>()
    for (const scene of scenes) result.set(scene.group, [...(result.get(scene.group) || []), scene])
    return result
  }, [scenes])

  const loadScenes = useCallback(async () => {
    setScenesError('')
    try {
      const result = await getQuizScenes()
      setScenes(result.scenes)
      setScenesLoaded(true)
      setMaxCount(result.max_count)
      setGenCount(result.default_count)
    } catch {
      setScenesError('暂时无法加载出题场景。')
    }
  }, [])

  useEffect(() => {
    if (!validInputs) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void previewQuizPlan(planInput, controller.signal).then((rows) => {
        if (!controller.signal.aborted) setPreview({ key: planKey, rows })
      }).catch((error) => {
        if (!controller.signal.aborted) setPreview({ key: planKey, error: getErrorMessage(error, '无法预览题量') })
      })
    }, 220)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [planInput, planKey, validInputs])

  const loadQuizzes = useCallback(async () => {
    try {
      const res = await getQuizList()
      setQuizzes(res.items)
    } catch {
      /* ignore */
    }
  }, [])

  const loadAttempts = useCallback(async () => {
    try {
      const res = await getQuizAttempts()
      setAttempts(res.items)
    } catch {
      /* ignore */
    }
  }, [])

  useEffect(() => {
    void loadQuizzes()
    void loadAttempts()
    void loadScenes()
  }, [loadQuizzes, loadAttempts, loadScenes])

  const handleGenerate = async () => {
    if (loading || !validInputs) return
    setPhase('generating')
    setError('')
    setGenerated('')
    setLoading(true)
    try {
      const res = await generateQuiz(planInput)
      setGenerated(`已生成 ${res.title}，共 ${res.question_count} 题。`)
      setActiveTab('quizzes')
      await loadQuizzes()
      setPhase('list')
    } catch (e: any) {
      const detail = e?.response?.data?.detail
      setError(typeof detail === 'string' ? detail : '暂时无法生成试卷，请稍后重试。')
      setPhase('list')
    } finally {
      setLoading(false)
    }
  }

  const handleStartQuiz = async (quiz: QuizData) => {
    setLoading(true)
    setError('')
    try {
      const fullQuiz = await getQuiz(quiz.id)
      setCurrentQuiz(fullQuiz)
      const res = await startQuizAttempt(quiz.id)
      setAttemptId(res.attempt_id)
      setAnswers({})
      setPhase('answering')
    } catch (e: any) {
      setError(e?.response?.data?.detail || '开始考核失败')
    } finally {
      setLoading(false)
    }
  }

  const handleSubmitAnswers = async () => {
    if (!attemptId || !currentQuiz) return
    const unanswered = currentQuiz.questions.filter((q) => !answers[q.id]?.trim())
    if (unanswered.length > 0) {
      setError(`还有 ${unanswered.length} 题未作答，请补全后再提交`)
      return
    }

    setPhase('submitting')
    setError('')
    setLoading(true)
    try {
      const answerList = currentQuiz.questions.map((q) => ({
        question_id: q.id,
        answer: answers[q.id] || '',
      }))
      await submitQuizAnswers(attemptId, answerList)

      setPhase('ai_grading')
      const gradeRes = await aiGradeAttempt(attemptId)
      const attemptData = await getQuizAttempt(attemptId)
      setCurrentAttempt(attemptData)
      setHumanScore(gradeRes.ai_total_score)
      setHumanFeedback('')
      setPhase('review')
    } catch (e: any) {
      setError(e?.response?.data?.detail || '提交失败')
      setPhase('answering')
    } finally {
      setLoading(false)
    }
  }

  const handleHumanReview = async () => {
    if (!currentAttempt) return
    setLoading(true)
    try {
      await humanReviewAttempt(currentAttempt.id, {
        human_score: humanScore,
        human_feedback: humanFeedback,
      })
      const updated = await getQuizAttempt(currentAttempt.id)
      setCurrentAttempt(updated)
      await loadAttempts()
    } catch (e: any) {
      setError(e?.response?.data?.detail || '评测提交失败')
    } finally {
      setLoading(false)
    }
  }

  const handleViewAttempt = async (attempt: QuizAttemptData) => {
    setLoading(true)
    try {
      const full = await getQuizAttempt(attempt.id)
      setCurrentAttempt(full)
      if (full.quiz_id) {
        const quiz = await getQuiz(full.quiz_id)
        setCurrentQuiz(quiz)
      }
      setHumanScore(full.human_score ?? full.ai_total_score ?? 0)
      setHumanFeedback(full.human_feedback ?? '')
      setPhase('review')
    } catch {
      setError('加载记录失败')
    } finally {
      setLoading(false)
    }
  }

  const confirmDeleteQuiz = async () => {
    if (!deletingQuiz) return
    try {
      await deleteQuiz(deletingQuiz.id)
      await Promise.all([loadQuizzes(), loadAttempts()])
    } catch {
      /* ignore */
    } finally {
      setDeletingQuiz(null)
    }
  }

  const handleBack = () => {
    setPhase('list')
    setCurrentQuiz(null)
    setCurrentAttempt(null)
    setAttemptId(null)
    setAnswers({})
    setError('')
  }

  const getScoreTone = (score: number) => {
    if (score >= 80) return 'text-emerald-600'
    if (score >= 50) return 'text-amber-600'
    return 'text-rose-600'
  }

  if (phase === 'ai_grading' || phase === 'submitting') {
    return (
      <div className="flex h-full flex-1 flex-col items-center justify-center bg-subtle/40 px-6 text-center">
        <span className="inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-cobalt-50 text-cobalt-600 ring-1 ring-inset ring-cobalt-200/80">
          <Loader2 size={26} className="animate-spin" aria-hidden />
        </span>
        <p className="mt-4 text-[16px] font-semibold text-slate-900">
          {phase === 'submitting' ? '正在提交您的作答...' : 'AI 考官正在逐题评判与打分...'}
        </p>
        <p className="mt-1.5 text-[13px] text-slate-500">请稍候，通常需要 10-30 秒</p>
      </div>
    )
  }

  // Answering phase
  if (phase === 'answering' && currentQuiz) {
    const answeredCount = Object.values(answers).filter((a) => a.trim()).length
    const progress =
      currentQuiz.questions.length > 0
        ? Math.round((answeredCount / currentQuiz.questions.length) * 100)
        : 0

    return (
      <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-white">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 bg-white px-5 py-3.5 sm:px-6">
          <div className="flex items-center gap-3">
            <button type="button" onClick={handleBack} className="sf-icon-btn" aria-label="返回试卷列表">
              <ChevronLeft size={19} />
            </button>
            <div>
              <h2 className="text-[15.5px] font-semibold text-slate-900">{currentQuiz.title}</h2>
              <p className="tnum text-[12px] text-slate-500">
                已作答 {answeredCount} / {currentQuiz.questions.length} 题
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3.5">
            <div className="hidden items-center gap-2 sm:flex">
              <div className="h-2 w-32 overflow-hidden rounded-full bg-slate-100">
                <div
                  className="h-full rounded-full bg-cobalt-600 transition-all duration-300"
                  style={{ width: `${progress}%` }}
                />
              </div>
              <span className="tnum text-[12px] font-medium text-slate-500">{progress}%</span>
            </div>
            <button
              type="button"
              onClick={() => void handleSubmitAnswers()}
              disabled={loading}
              className="sf-btn-primary"
            >
              <Send size={14} aria-hidden />
              <span>提交答案</span>
            </button>
          </div>
        </header>

        {error && (
          <div
            role="alert"
            className="mx-5 mt-4 flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-[13px] text-rose-700 sm:mx-6"
          >
            <AlertCircle size={15} className="shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto bg-subtle/40 px-5 py-6 sm:px-6">
          <div className="mx-auto max-w-3xl space-y-4 pb-10">
            {currentQuiz.questions.map((q, idx) => {
              const diff = DIFFICULTY_LABELS[q.difficulty] || DIFFICULTY_LABELS.medium
              return (
                <div
                  key={q.id}
                  className="rounded-2xl border border-slate-200/85 bg-white p-5 shadow-card"
                >
                  <div className="mb-3.5 flex items-start gap-3">
                    <span className="tnum inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-cobalt-50 text-[13px] font-semibold text-cobalt-700 ring-1 ring-inset ring-cobalt-200/80">
                      {idx + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <span
                        className={cn(
                          'inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium',
                          diff.badgeClass,
                        )}
                      >
                        {diff.text}
                      </span>
                      {q.scene_label && <span className="ml-2 text-xs text-slate-600">{q.scene_label}</span>}
                      <p className="mt-2 text-[14.5px] font-medium leading-relaxed text-slate-900">
                        {q.question}
                      </p>
                    </div>
                  </div>
                  <textarea
                    value={answers[q.id] || ''}
                    onChange={(e) => setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))}
                    placeholder="请输入您面向客户的回复话术..."
                    rows={3}
                    className="sf-textarea"
                  />
                </div>
              )
            })}
          </div>
        </div>
      </div>
    )
  }

  // Review phase
  if (phase === 'review' && currentAttempt) {
    const questions = currentAttempt.questions || currentQuiz?.questions || []
    const answerMap = new Map(
      (currentAttempt.user_answers || []).map((a) => [a.question_id, a.answer]),
    )
    const evalMap = new Map((currentAttempt.ai_evaluation || []).map((e) => [e.question_id, e]))
    const isHumanReviewed = currentAttempt.status === 'human_reviewed'

    return (
      <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-white">
        <header className="flex items-center justify-between border-b border-slate-200/80 bg-white px-5 py-3.5 sm:px-6">
          <div className="flex items-center gap-3">
            <button type="button" onClick={handleBack} className="sf-icon-btn" aria-label="返回考核主页">
              <ChevronLeft size={19} />
            </button>
            <div>
              <h2 className="text-[15.5px] font-semibold text-slate-900">
                {currentAttempt.quiz_title || '考核结果'}
              </h2>
              <p className="text-[12px] text-slate-500">
                {isHumanReviewed ? '已完成人工复核评分' : 'AI 已完成初评 · 等待主管人工复核'}
              </p>
            </div>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto bg-subtle/40 px-5 py-6 sm:px-6">
          <div className="mx-auto max-w-3xl space-y-5 pb-10">
            {/* Score Summary */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="rounded-2xl border border-slate-200/85 bg-white p-5 text-center shadow-card">
                <span className="mx-auto inline-flex h-10 w-10 items-center justify-center rounded-xl bg-cobalt-50 text-cobalt-600">
                  <Bot size={20} />
                </span>
                <p className="mt-2 text-[12.5px] font-medium text-slate-500">AI 综合评分</p>
                <p
                  className={cn(
                    'tnum mt-1 text-[36px] font-bold tracking-tight',
                    getScoreTone(currentAttempt.ai_total_score ?? 0),
                  )}
                >
                  {currentAttempt.ai_total_score ?? '—'}
                </p>
                <p className="text-[11.5px] text-slate-400">满分 100</p>
              </div>
              <div className="rounded-2xl border border-slate-200/85 bg-white p-5 text-center shadow-card">
                <span className="mx-auto inline-flex h-10 w-10 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
                  <UserCheck size={20} />
                </span>
                <p className="mt-2 text-[12.5px] font-medium text-slate-500">人工复核评分</p>
                {isHumanReviewed ? (
                  <>
                    <p
                      className={cn(
                        'tnum mt-1 text-[36px] font-bold tracking-tight',
                        getScoreTone(currentAttempt.human_score ?? 0),
                      )}
                    >
                      {currentAttempt.human_score}
                    </p>
                    <p className="text-[11.5px] text-slate-400">满分 100</p>
                  </>
                ) : (
                  <p className="mt-3 text-[20px] font-semibold text-slate-400">待复核</p>
                )}
              </div>
            </div>

            {/* Per-Question Results */}
            {questions.map((q, idx) => {
              const userAns = answerMap.get(q.id) || '(未作答)'
              const ev = evalMap.get(q.id)
              const diff = DIFFICULTY_LABELS[q.difficulty] || DIFFICULTY_LABELS.medium
              return (
                <div
                  key={q.id}
                  className="rounded-2xl border border-slate-200/85 bg-white p-5 shadow-card"
                >
                  <div className="mb-3.5 flex items-start gap-3">
                    <span className="tnum inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-cobalt-50 text-[13px] font-semibold text-cobalt-700">
                      {idx + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={cn(
                            'rounded-full px-2 py-0.5 text-[11px] font-medium',
                            diff.badgeClass,
                          )}
                        >
                          {diff.text}
                        </span>
                        {q.scene_label && <span className="text-xs text-slate-600">{q.scene_label}</span>}
                        {ev && (
                          <span
                            className={cn(
                              'tnum rounded-full px-2 py-0.5 text-[11px] font-semibold',
                              ev.score >= 8
                                ? 'bg-emerald-50 text-emerald-700'
                                : ev.score >= 5
                                  ? 'bg-amber-50 text-amber-700'
                                  : 'bg-rose-50 text-rose-700',
                            )}
                          >
                            {ev.score} / 10 分
                          </span>
                        )}
                      </div>
                      <p className="mt-2 text-[14.5px] font-medium leading-relaxed text-slate-900">
                        {q.question}
                      </p>
                    </div>
                  </div>

                  <div className="space-y-2.5 sm:pl-10">
                    <div className="rounded-xl border border-slate-200/80 bg-slate-50/80 p-3.5">
                      <p className="text-[11.5px] font-semibold text-slate-500">你的回答</p>
                      <p className="mt-1 whitespace-pre-wrap text-[13.5px] text-slate-800">
                        {userAns}
                      </p>
                    </div>
                    <div className="rounded-xl border border-cobalt-200/70 bg-cobalt-50/40 p-3.5">
                      <p className="text-[11.5px] font-semibold text-cobalt-700">参考标准话术</p>
                      <p className="mt-1 whitespace-pre-wrap text-[13.5px] text-slate-700">
                        {q.reference_answer}
                      </p>
                    </div>
                    {ev?.feedback && (
                      <div
                        className={cn(
                          'rounded-xl border p-3.5',
                          ev.is_reasonable
                            ? 'border-emerald-200/80 bg-emerald-50/50'
                            : 'border-rose-200/80 bg-rose-50/50',
                        )}
                      >
                        <div className="flex items-center gap-1.5 text-[11.5px] font-semibold">
                          {ev.is_reasonable ? (
                            <CheckCircle2 size={14} className="text-emerald-600" />
                          ) : (
                            <XCircle size={14} className="text-rose-600" />
                          )}
                          <span className={ev.is_reasonable ? 'text-emerald-700' : 'text-rose-700'}>
                            AI 评判点评
                          </span>
                        </div>
                        <p className="mt-1 text-[13.5px] text-slate-800">{ev.feedback}</p>
                      </div>
                    )}
                  </div>
                </div>
              )
            })}

            {/* Human Review Section */}
            {!isHumanReviewed ? (
              <div className="rounded-2xl border border-slate-200/85 bg-white p-6 shadow-card">
                <h3 className="flex items-center gap-2 text-[15px] font-semibold text-slate-900">
                  <UserCheck size={17} className="text-amber-600" />
                  人工复核评分
                </h3>
                <div className="mt-4 space-y-4">
                  <div>
                    <label className="mb-1.5 block text-[12.5px] font-medium text-slate-700">
                      最终总分 (0 - 100)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={humanScore}
                      onChange={(e) => setHumanScore(Number(e.target.value))}
                      className="sf-input tnum w-32"
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-[12.5px] font-medium text-slate-700">
                      复核评语
                    </label>
                    <textarea
                      value={humanFeedback}
                      onChange={(e) => setHumanFeedback(e.target.value)}
                      placeholder="输入针对销售话术的改进建议..."
                      rows={3}
                      className="sf-textarea"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleHumanReview()}
                    disabled={loading}
                    className="sf-btn-primary"
                  >
                    <Trophy size={15} /> 提交人工评测
                  </button>
                </div>
                {error && <p className="mt-3 text-[13px] text-rose-600">{error}</p>}
              </div>
            ) : currentAttempt.human_feedback ? (
              <div className="rounded-2xl border border-amber-200 bg-amber-50/50 p-5">
                <h3 className="flex items-center gap-2 text-[14.5px] font-semibold text-amber-900">
                  <Trophy size={16} className="text-amber-600" />
                  人工复核评语
                </h3>
                <p className="mt-2 whitespace-pre-wrap text-[13.5px] text-slate-800">
                  {currentAttempt.human_feedback}
                </p>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    )
  }

  // Main List Phase
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-white">
      <PageHeader
        icon={ClipboardList}
        title="AI 考核"
        description="生成电商场景试卷，作答后查看评分。"
        actions={user?.role === 'admin' && <Link to="/quiz/scenes" className="sf-btn-secondary min-h-11">出题场景管理</Link>}
      />

      <div className="min-h-0 flex-1 overflow-y-auto bg-slate-50/65 p-4 sm:p-6">
        <div className="mx-auto max-w-[1440px]">
          <form aria-label="出题设置" onSubmit={(e) => { e.preventDefault(); void handleGenerate() }}
            className="mb-6 overflow-hidden rounded-xl border border-slate-200 bg-white">
            <fieldset disabled={loading || !scenes.length} className="min-w-0 p-5 sm:p-6">
              <legend className="sr-only">生成考核试卷</legend>
              <h2 className="mb-4 flex items-center gap-2 font-semibold text-slate-900">
                <ClipboardList size={19} className="text-cobalt-700" aria-hidden /> 生成试卷
              </h2>
              <div role="group" aria-label="出题范围" className="flex flex-wrap gap-2">
                {(['all', 'selected'] as const).map((id) => (
                  <button key={id} type="button" aria-pressed={genCategory === id}
                    className={cn('min-h-11 rounded-lg border px-3 text-sm font-medium transition-colors disabled:cursor-not-allowed',
                      genCategory === id ? 'border-cobalt-500 bg-cobalt-50 text-cobalt-800'
                        : 'border-slate-200 bg-white text-slate-700 hover:border-cobalt-300 hover:bg-slate-50')}
                    onClick={() => {
                      setGenCategory(id)
                      setError('')
                    }}>{sceneLabel(id)}</button>
                ))}
              </div>
              {genCategory === 'selected' && <div className="mt-4 grid max-w-4xl gap-2 sm:grid-cols-2">
                {[...groups].map(([group, options]) => <fieldset key={group} className="min-w-0 rounded-lg border border-slate-200 px-3 pb-1">
                  <legend className="px-1 text-sm font-medium text-slate-700">{group}</legend>
                  <div className="flex flex-wrap gap-x-4">
                    {options.map((scene) => <label key={scene.id} className="flex min-h-11 items-center gap-2 text-sm text-slate-800">
                      <input type="checkbox" className="h-4 w-4 shrink-0 accent-cobalt-600"
                        checked={selectedScenes.includes(scene.id)} onChange={(event) => {
                          setSelectedScenes((prev) => event.target.checked ? [...prev, scene.id] : prev.filter((id) => id !== scene.id))
                        }} />
                      <span>{scene.label}</span>
                    </label>)}
                  </div>
                </fieldset>)}
              </div>}
              <div className="mt-5 flex flex-wrap items-end gap-4">
                <div>
                  <label htmlFor="quiz-count" className="mb-1 block text-sm font-medium text-slate-700">题目数量</label>
                  <input id="quiz-count" name="count" type="number" min={Math.max(1, minCount)} max={maxCount}
                    step={1} required value={genCount || ''} aria-describedby="quiz-count-help"
                    onChange={(e) => setGenCount(e.target.valueAsNumber)} className="sf-input tnum min-h-11 w-28" />
                </div>
                <button type="submit" disabled={!validInputs} className="sf-btn-primary min-h-11">
                  {generating ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <Plus size={16} aria-hidden />}
                  {generating ? '正在出题…' : 'AI 生成试卷'}
                </button>
              </div>
              <p id="quiz-count-help" className="mt-3 text-sm text-slate-600">
                {scopeSize > maxCount ? `当前范围有 ${scopeSize} 个场景。单卷最多 ${maxCount} 题，请选择指定场景分卷。`
                  : scopeSize > 0 ? `覆盖 ${scopeSize} 个场景，每个场景至少 1 题。可填 ${minCount}–${maxCount} 题。`
                    : genCategory === 'selected' ? '选择本卷要覆盖的场景。' : null}
              </p>
            </fieldset>
            {scenes.length === 0 && (
              <div className="px-5 pb-5 sm:px-6">
                {scenesError ? <div className="flex flex-wrap items-center gap-3 text-sm text-rose-800">
                  <p role="alert">{scenesError}</p><button type="button" className="sf-btn-secondary min-h-11" onClick={() => void loadScenes()}>重试</button>
                </div> : <p role="status" className="text-sm text-slate-600">{scenesLoaded ? '暂无已启用的场景。' : '正在读取出题场景…'}</p>}
              </div>
            )}
            {validInputs && <div className="border-t border-slate-200 px-5 py-4 sm:px-6">
              {activePreview?.error ? <p role="status" className="text-sm text-slate-700">{activePreview.error}</p>
                : activePreview?.rows ? <div aria-label="各场景题数">
                  <p className="mb-2 text-sm font-medium text-slate-800">本卷题量分配</p>
                  <ul className="flex flex-wrap gap-x-5 gap-y-2 text-sm text-slate-700">
                    {activePreview.rows.map((row) => <li key={row.id} className="tnum">{row.label} <strong className="font-semibold">{row.count} 题</strong></li>)}
                  </ul>
                </div> : <p role="status" className="text-sm text-slate-600">正在计算各场景题数…</p>}
            </div>}
            {generating && <p role="status" className="border-t border-slate-200 bg-slate-50 px-5 py-3 text-sm text-slate-700 sm:px-6">正在生成试卷并核对场景覆盖。</p>}
            {generated && <p role="status" className="border-t border-emerald-100 bg-emerald-50 px-5 py-3 text-sm text-emerald-800 sm:px-6">{generated}</p>}
            {error && <p role="alert" className="flex items-center gap-2 border-t border-rose-100 bg-rose-50 px-5 py-3 text-sm text-rose-800 sm:px-6">
              <AlertCircle size={16} className="shrink-0" aria-hidden /> {error}
            </p>}
          </form>
      {/* Segmented Tabs */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div
          role="group"
          aria-label="考核记录"
          className="inline-flex items-center rounded-[10px] border border-slate-200/90 bg-slate-50 p-0.5"
        >
          <button
            type="button"
            aria-pressed={activeTab === 'quizzes'}
            onClick={() => setActiveTab('quizzes')}
            className={cn(
              'tnum h-8 rounded-lg px-3.5 text-[13px] font-medium transition-all',
              activeTab === 'quizzes'
                ? 'bg-white text-slate-900 shadow-card ring-1 ring-slate-200/70'
                : 'text-slate-500 hover:text-slate-900',
            )}
          >
            试卷列表 ({quizzes.length})
          </button>
          <button
            type="button"
            aria-pressed={activeTab === 'history'}
            onClick={() => {
              setActiveTab('history')
              void loadAttempts()
            }}
            className={cn(
              'tnum h-8 rounded-lg px-3.5 text-[13px] font-medium transition-all',
              activeTab === 'history'
                ? 'bg-white text-slate-900 shadow-card ring-1 ring-slate-200/70'
                : 'text-slate-500 hover:text-slate-900',
            )}
          >
            作答记录 ({attempts.length})
          </button>
        </div>
      </div>

      {/* Ledger Body */}
      <div>
        <div>
          {activeTab === 'quizzes' ? (
            quizzes.length === 0 ? (
              <EmptyPanel
                icon={ClipboardList}
                title="还没有考核试卷"
                description="生成的试卷会出现在这里，可直接打开作答。"
                className="rounded-2xl border border-dashed border-slate-200 bg-white"
              />
            ) : (
              <div className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200/85 bg-white shadow-card">
                {quizzes.map((quiz) => (
                  <div
                    key={quiz.id}
                    className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 transition-colors hover:bg-slate-50/70"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-[14.5px] font-semibold text-slate-900">{quiz.title}</h2>
                        <span className="rounded-full bg-cobalt-50 px-2.5 py-0.5 text-[11.5px] font-medium text-cobalt-700">
                          {sceneLabel(quiz.category)}
                        </span>
                      </div>
                      <p className="tnum mt-1 flex flex-wrap items-center gap-3 text-[12px] text-slate-500">
                        <span>{quiz.question_count} 道题</span>
                        <span>·</span>
                        <span>{quiz.attempt_count || 0} 次作答</span>
                        {quiz.created_at && (
                          <>
                            <span>·</span>
                            <time>{new Date(quiz.created_at).toLocaleDateString('zh-CN')}</time>
                          </>
                        )}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleStartQuiz(quiz)}
                        className="sf-btn-primary h-8 px-3 text-[12.5px]"
                      >
                        <Play size={13} aria-hidden />
                        <span>开始考核</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeletingQuiz(quiz)}
                        className="sf-icon-btn hover:bg-rose-50 hover:text-rose-600"
                        aria-label={`删除试卷：${quiz.title}`}
                        title="删除试卷"
                      >
                        <Trash2 size={15} aria-hidden />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : attempts.length === 0 ? (
            <EmptyPanel
              icon={Trophy}
              title="暂无作答记录"
              description="完成一次考核作答后，系统将在此归档 AI 评分与人工复核记录。"
              className="rounded-2xl border border-dashed border-slate-200 bg-white"
            />
          ) : (
            <div className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200/85 bg-white shadow-card">
              {attempts.map((attempt) => {
                const statusLabels: Record<string, { text: string; badgeClass: string }> = {
                  answering: { text: '作答中', badgeClass: 'bg-sky-50 text-sky-700' },
                  submitted: { text: '已提交', badgeClass: 'bg-amber-50 text-amber-700' },
                  ai_graded: { text: 'AI 已评判', badgeClass: 'bg-cobalt-50 text-cobalt-700' },
                  human_reviewed: { text: '已复核', badgeClass: 'bg-emerald-50 text-emerald-700' },
                }
                const st = statusLabels[attempt.status] || statusLabels.answering
                return (
                  <button
                    type="button"
                    key={attempt.id}
                    onClick={() => void handleViewAttempt(attempt)}
                    className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left transition-colors hover:bg-slate-50/80"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate text-[14.5px] font-semibold text-slate-900">
                          {attempt.quiz_title}
                        </h3>
                        <span
                          className={cn(
                            'rounded-full px-2.5 py-0.5 text-[11.5px] font-medium',
                            st.badgeClass,
                          )}
                        >
                          {st.text}
                        </span>
                      </div>
                      <p className="tnum mt-1 flex flex-wrap items-center gap-3 text-[12px] text-slate-500">
                        {attempt.created_at && (
                          <time>{new Date(attempt.created_at).toLocaleDateString('zh-CN')}</time>
                        )}
                        {attempt.ai_total_score != null && (
                          <span>
                            AI 评分 <strong className="text-slate-800">{attempt.ai_total_score}</strong>
                          </span>
                        )}
                        {attempt.human_score != null && (
                          <span>
                            人工评分 <strong className="text-emerald-700">{attempt.human_score}</strong>
                          </span>
                        )}
                      </p>
                    </div>
                    <ArrowRight size={16} className="shrink-0 text-slate-400" aria-hidden />
                  </button>
                )
              })}
            </div>
          )}
        </div>
      </div>

        </div>
      </div>
      <ConfirmDialog
        isOpen={!!deletingQuiz}
        title="确认删除试卷"
        message={`确定要删除试卷「${deletingQuiz?.title || ''}」及其所有作答记录吗？此操作不可恢复。`}
        confirmText="确认删除"
        variant="danger"
        onConfirm={() => void confirmDeleteQuiz()}
        onCancel={() => setDeletingQuiz(null)}
      />
    </div>
  )
}
