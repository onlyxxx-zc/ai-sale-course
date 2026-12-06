export interface LearningMaterial {
  assignment: number | null
  publication_id: number
  version: number
  scene: string
  kind: string
  content: string
  completed: boolean
  practice_available: boolean
  scope: { shop?: string; platform?: string; sku?: string; conditions?: string }
  valid_until?: string
}

export interface AttemptSummary {
  id: number
  state: 'answering' | 'submitted' | 'ai_graded' | 'manual_needed' | 'reviewed' | 'published' | 'cancelled'
  kind: 'practice' | 'exam' | 'diagnostic' | 'formal'
  count: number
  created_at: string
}

export interface StaffAttempt extends AttemptSummary {
  questions: Array<{ id: number; skill: string; prompt: string; reference?: string }>
  feedback: TrainingGrade[]
  sources: Array<{ publication_id: number; version: number; scene: string; learning_publication_id?: number | null; assignment?: number | null }>
  draft?: Record<number, string>
  result?: TrainingResult
  phase?: string
}

export interface StaffUser { id: number; username: string; nickname?: string; role: string }
export interface TrainingPoint { key: string; label: string; points: number }
export interface TrainingGrade {
  question_id: number; score: number; feedback: string; redline: boolean; skill: string
  points?: Array<TrainingPoint & { earned: number; evidence: string }>
}
export interface TrainingResult { score: number; ai_score: number; manual_score: number; passed: boolean; redline: boolean; version: number; confirmed_redlines?: number[]; reason?: string }
export interface WeakPoint { skill: string; label: string; point_key: string; misses: number; score: number; mastered: boolean; attempt_id: number; pending_redline: boolean; confirmed_redline: boolean }
export interface StudyQuestion { id: number; skill: string; prompt: string; answer: string; points: TrainingPoint[]; redlines: string[] }

export class StaffApiError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }

  get retryable() {
    return this.status === 0 || this.status === 408 || this.status === 429 || this.status >= 500
  }
}

export async function staffRequest<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const token = localStorage.getItem('access_token')
  const headers = new Headers({ Accept: 'application/json' })
  if (token) headers.set('Authorization', `Bearer ${token}`)
  if (body !== undefined) headers.set('Content-Type', 'application/json')
  const signal = AbortSignal.timeout(15000)
  let response: Response
  let payload: { detail?: unknown } | null | undefined
  try {
    response = await fetch(`/api${path}`, {
      method, headers, redirect: 'error', signal,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    try { payload = JSON.parse(text) } catch { payload = undefined }
  } catch {
    throw new StaffApiError(0, '暂时连不上员工培训服务，请在网络恢复后重试。')
  }
  if (!response.ok || payload === undefined) {
    if (response.status === 401 && localStorage.getItem('access_token') === token) {
      localStorage.removeItem('access_token')
      localStorage.removeItem('refresh_token')
      window.dispatchEvent(new Event('auth:unauthorized'))
    }
    const detail = typeof payload?.detail === 'string' ? payload.detail : null
    throw new StaffApiError(response.status, detail || '员工培训服务暂不可用，请稍后重试。')
  }
  return payload as T
}

export const staffApi = {
  me: () => staffRequest<StaffUser>('/training/me'),
  learning: () => staffRequest<LearningMaterial[]>('/training/learning'),
  attempts: () => staffRequest<AttemptSummary[]>('/training/attempts'),
  loadAttempt: (id: number) => staffRequest<StaffAttempt>(`/training/attempts/${id}`),
  complete: (publicationId: number) =>
    staffRequest<{ assignment: number; completed: boolean }>(`/training/learning/publications/${publicationId}/complete`, 'PUT'),
  practice: (assignment: number, after_attempt_id?: number) =>
    staffRequest<{ attempt_id: number }>('/training/practice', 'POST', { assignment, after_attempt_id }),
  submit: (id: number, answers: Array<{ question_id: number; text: string }>) =>
    staffRequest<AttemptSummary>(`/training/attempts/${id}/submit`, 'POST', { answers }),
  report: (id: number, question_id: number, reason: string) =>
    staffRequest<{ id: number }>(`/training/attempts/${id}/content-issues`, 'POST', { question_id, reason }),
  study: () => staffRequest<StudyQuestion>('/training/assessment/study', 'POST'),
  diagnostic: (after_attempt_id?: number) =>
    staffRequest<{ attempt_id: number }>('/training/assessment/diagnostic', 'POST', { after_attempt_id }),
  weaknesses: () => staffRequest<WeakPoint[]>('/training/assessment/weaknesses'),
  draft: (id: number, answers: Record<number, string>) =>
    staffRequest<{ saved: boolean }>(`/training/assessment/attempts/${id}/draft`, 'PUT', { answers }),
}
