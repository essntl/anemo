import { forwardRef, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from 'react'
import { cn } from '@/lib/cn'

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  function Input({ className, ...rest }, ref) {
    return (
      <input
        ref={ref}
        className={cn(
          'h-10 w-full rounded-control border border-border bg-surface px-3 text-base',
          'placeholder:text-subtle focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft',
          'disabled:opacity-60',
          className,
        )}
        {...rest}
      />
    )
  },
)

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function Textarea({ className, ...rest }, ref) {
    return (
      <textarea
        ref={ref}
        className={cn(
          'block w-full rounded-control border border-border bg-surface px-3 py-2 text-base leading-relaxed',
          'placeholder:text-subtle focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft',
          'disabled:opacity-60',
          className,
        )}
        {...rest}
      />
    )
  },
)

export function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  id?: string
  label: ReactNode
  hint?: ReactNode
  error?: ReactNode
  children: ReactNode
}) {
  return (
    <label id={id} className="block">
      <span className="mb-1.5 block text-sm font-medium">{label}</span>
      {children}
      {error ? (
        <span className="mt-1 block text-xs text-error">{error}</span>
      ) : (
        hint && <span className="mt-1 block text-xs text-muted">{hint}</span>
      )}
    </label>
  )
}
