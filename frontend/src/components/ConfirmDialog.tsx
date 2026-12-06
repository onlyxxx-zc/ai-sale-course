import { useEffect, useId, useRef } from 'react'
import { AlertTriangle, HelpCircle } from 'lucide-react'

interface ConfirmDialogProps {
  isOpen: boolean
  title: string
  message: string
  confirmText?: string
  cancelText?: string
  pending?: boolean
  variant?: 'default' | 'danger'
  onConfirm: () => void
  onCancel: () => void
}

export default function ConfirmDialog({
  isOpen,
  title,
  message,
  confirmText = '确定',
  cancelText = '取消',
  pending = false,
  variant = 'default',
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const headingId = useId()
  const descriptionId = useId()

  useEffect(() => {
    const dialog = dialogRef.current
    if (isOpen && dialog && !dialog.open) dialog.showModal()
    if (!isOpen && dialog?.open) dialog.close()
  }, [isOpen])

  return (
    <dialog
      ref={dialogRef}
      className="m-auto w-[calc(100%-32px)] max-w-[420px] overflow-hidden rounded-2xl border border-slate-200/90 bg-white p-0 text-slate-900 shadow-modal animate-scale-in"
      aria-labelledby={headingId}
      aria-describedby={descriptionId}
      onCancel={(event) => {
        event.preventDefault()
        if (!pending) onCancel()
      }}
      onClick={(event) => {
        if (!pending && event.target === event.currentTarget) onCancel()
      }}
    >
      <div className="p-6">
        <div className="flex items-start gap-3.5">
          <span
            aria-hidden
            className={
              variant === 'danger'
                ? 'inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-50 text-rose-600 ring-1 ring-inset ring-rose-200/80'
                : 'inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-cobalt-50 text-cobalt-600 ring-1 ring-inset ring-cobalt-200/80'
            }
          >
            {variant === 'danger' ? <AlertTriangle size={19} /> : <HelpCircle size={19} />}
          </span>
          <div className="min-w-0 flex-1">
            <h2 id={headingId} className="text-[15.5px] font-semibold text-slate-900">
              {title}
            </h2>
            <p id={descriptionId} className="mt-1.5 text-[13.5px] leading-relaxed text-slate-600">
              {message}
            </p>
          </div>
        </div>
      </div>

      <div className="flex items-center justify-end gap-2.5 border-t border-slate-100 bg-slate-50/70 px-6 py-3.5">
        <button type="button" className="sf-btn-secondary" onClick={onCancel} disabled={pending} autoFocus>
          {cancelText}
        </button>
        <button
          type="button"
          className={variant === 'danger' ? 'sf-btn-danger' : 'sf-btn-primary'}
          onClick={onConfirm}
          disabled={pending}
        >
          {pending ? '处理中…' : confirmText}
        </button>
      </div>
    </dialog>
  )
}
