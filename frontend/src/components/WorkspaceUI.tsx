import type { ReactNode } from 'react'
import { ArrowLeft, type LucideIcon } from 'lucide-react'
import { cn } from '../utils'

const AVATAR_TONES = [
  'bg-cobalt-50 text-cobalt-700 ring-1 ring-inset ring-cobalt-200/80',
  'bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-200/80',
  'bg-indigo-50 text-indigo-700 ring-1 ring-inset ring-indigo-200/80',
  'bg-sky-50 text-sky-700 ring-1 ring-inset ring-sky-200/80',
  'bg-slate-100 text-slate-700 ring-1 ring-inset ring-slate-200/90',
]

export function getAvatarTone(seed: string): string {
  const code = seed.codePointAt(0) ?? 0
  return AVATAR_TONES[code % AVATAR_TONES.length]
}

export function AvatarBadge({
  name,
  size = 'md',
  className,
  children,
}: {
  name: string
  size?: 'xs' | 'sm' | 'md' | 'lg'
  className?: string
  children?: ReactNode
}) {
  const sizeClass = {
    xs: 'h-6 w-6 text-[11px] rounded-md',
    sm: 'h-8 w-8 text-xs rounded-lg',
    md: 'h-9 w-9 text-[13px] rounded-[10px]',
    lg: 'h-10 w-10 text-sm rounded-xl',
  }[size]

  return (
    <span
      aria-hidden
      className={cn(
        'inline-flex shrink-0 items-center justify-center font-semibold select-none',
        sizeClass,
        getAvatarTone(name || '?'),
        className,
      )}
    >
      {children ?? (name ? name.charAt(0).toUpperCase() : '?')}
    </span>
  )
}

export function Brand({
  subtitle = false,
  dark = false,
}: {
  subtitle?: boolean
  dark?: boolean
}) {
  return (
    <span className="inline-flex items-center gap-2.5 select-none">
      <span
        aria-hidden
        className={cn(
          'relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-cobalt-600 text-white shadow-sm',
          dark && 'ring-1 ring-white/20',
        )}
      >
        <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none">
          <rect x="3" y="4" width="11" height="9" rx="2.5" fill="currentColor" fillOpacity="0.95" />
          <path
            d="M10 13.5V15.5C10 16.8807 11.1193 18 12.5 18H16.5L19.5 20.5V18H19.5C20.3284 18 21 17.3284 21 16.5V10.5C21 9.67157 20.3284 9 19.5 9H16"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
      <span className="flex flex-col leading-none">
        <strong className={cn('text-[14.5px] font-semibold tracking-[-0.02em]', dark ? 'text-white' : 'text-slate-900')}>
          销售助手
        </strong>
        {subtitle && (
          <small className={cn('mt-1 text-[11px] font-normal', dark ? 'text-slate-400' : 'text-slate-500')}>
            智能销售工作台
          </small>
        )}
      </span>
    </span>
  )
}

export function PageHeader({
  icon: Icon,
  title,
  description,
  actions,
  onBack,
  badge,
}: {
  icon: LucideIcon
  title: string
  description?: string
  actions?: ReactNode
  onBack?: () => void
  badge?: ReactNode
}) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 bg-white px-5 py-3.5 sm:px-6">
      <div className="flex min-w-0 items-center gap-3">
        <span
          aria-hidden
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-cobalt-50 text-cobalt-600 ring-1 ring-inset ring-cobalt-200/70"
        >
          <Icon size={18} strokeWidth={1.85} />
        </span>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="truncate text-[16px] font-semibold tracking-[-0.015em] text-slate-900">
              {title}
            </h1>
            {badge}
          </div>
          {description && (
            <p className="mt-0.5 truncate text-[12.5px] text-slate-500">{description}</p>
          )}
        </div>
      </div>

      {(actions || onBack) && (
        <div className="flex flex-wrap items-center gap-2">
          {actions}
          {onBack && (
            <button
              type="button"
              className="sf-btn-secondary"
              aria-label="返回会话"
              onClick={onBack}
            >
              <ArrowLeft size={14} aria-hidden />
              <span className="hidden sm:inline">返回会话</span>
            </button>
          )}
        </div>
      )}
    </header>
  )
}

export function EmptyPanel({
  icon: Icon,
  title,
  description,
  children,
  className,
}: {
  icon: LucideIcon
  title: string
  description?: string
  children?: ReactNode
  className?: string
}) {
  return (
    <div className={cn('flex flex-col items-center justify-center px-6 py-14 text-center', className)}>
      <span
        aria-hidden
        className="mb-3.5 inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-500 ring-1 ring-inset ring-slate-200/80"
      >
        <Icon size={22} strokeWidth={1.7} />
      </span>
      <h2 className="text-[15px] font-semibold text-slate-900">{title}</h2>
      {description && (
        <p className="mt-1.5 max-w-sm text-[13px] leading-relaxed text-slate-500">{description}</p>
      )}
      {children && <div className="mt-4">{children}</div>}
    </div>
  )
}

export function MetricTile({
  label,
  value,
  sub,
  tone = 'default',
}: {
  label: string
  value: string | number
  sub?: string
  tone?: 'default' | 'cobalt' | 'emerald' | 'amber' | 'rose'
}) {
  const valueTone = {
    default: 'text-slate-900',
    cobalt: 'text-cobalt-600',
    emerald: 'text-emerald-600',
    amber: 'text-amber-600',
    rose: 'text-rose-600',
  }[tone]

  return (
    <div className="rounded-xl border border-slate-200/80 bg-white px-4 py-3">
      <p className="text-[12px] font-medium text-slate-500">{label}</p>
      <p className={cn('tnum mt-1 text-[22px] font-semibold leading-tight tracking-[-0.02em]', valueTone)}>
        {value}
      </p>
      {sub && <p className="mt-1 text-[11.5px] text-slate-400">{sub}</p>}
    </div>
  )
}
