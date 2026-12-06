import { X, CheckCircle2, XCircle, Info, AlertTriangle } from 'lucide-react'
import { cn } from '../utils'
import { useToast, Toast as ToastType } from '../contexts/ToastContext'

const toastMeta = {
  success: {
    icon: CheckCircle2,
    iconColor: 'text-emerald-600',
    badgeBg: 'bg-emerald-50',
    border: 'border-emerald-200/80',
  },
  error: {
    icon: XCircle,
    iconColor: 'text-rose-600',
    badgeBg: 'bg-rose-50',
    border: 'border-rose-200/80',
  },
  info: {
    icon: Info,
    iconColor: 'text-cobalt-600',
    badgeBg: 'bg-cobalt-50',
    border: 'border-cobalt-200/80',
  },
  warning: {
    icon: AlertTriangle,
    iconColor: 'text-amber-600',
    badgeBg: 'bg-amber-50',
    border: 'border-amber-200/80',
  },
}

function ToastItem({ toast }: { toast: ToastType }) {
  const { removeToast } = useToast()
  const meta = toastMeta[toast.type]
  const Icon = meta.icon

  return (
    <div
      role={toast.type === 'error' ? 'alert' : 'status'}
      className={cn(
        'pointer-events-auto flex w-[min(380px,calc(100vw-32px))] items-start gap-2.5 rounded-xl border bg-white/95 px-3.5 py-3 text-slate-900 shadow-float backdrop-blur-md animate-slide-up',
        meta.border,
      )}
    >
      <span className={cn('mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full', meta.badgeBg)}>
        <Icon className={cn('h-3.5 w-3.5', meta.iconColor)} aria-hidden />
      </span>
      <p className="flex-1 text-[13px] font-medium leading-relaxed text-slate-800">{toast.message}</p>
      <button
        type="button"
        onClick={() => removeToast(toast.id)}
        aria-label="关闭通知"
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
      >
        <X className="h-3.5 w-3.5" aria-hidden />
      </button>
    </div>
  )
}

export default function ToastContainer() {
  const { toasts } = useToast()

  if (toasts.length === 0) return null

  return (
    <div className="pointer-events-none fixed right-4 top-4 z-[9998] flex flex-col gap-2">
      {toasts.map((toast) => (
        <ToastItem key={toast.id} toast={toast} />
      ))}
    </div>
  )
}
