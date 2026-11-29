import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { cn } from '@/lib/cn'

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger'
type Size = 'sm' | 'md' | 'icon'

const variants: Record<Variant, string> = {
  primary: 'bg-accent text-accent-contrast hover:bg-accent-hover shadow-soft',
  secondary: 'bg-surface-2 text-text hover:bg-surface-hover',
  ghost: 'text-muted hover:bg-surface-hover hover:text-text',
  danger: 'bg-error text-white hover:opacity-90',
}

// Touch screens (`pointer-coarse`) get larger tap targets.
const sizes: Record<Size, string> = {
  // Heights follow Settings > Appearance > Density (--btn-sm-h, --btn-h in tokens.css).
  sm: 'h-(--btn-sm-h) px-3 text-sm gap-1.5 pointer-coarse:h-10',
  md: 'h-(--btn-h) px-4 text-base gap-2 pointer-coarse:h-11',
  icon: 'h-9 w-9 justify-center pointer-coarse:h-11 pointer-coarse:w-11',
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant
  size?: Size
  icon?: ReactNode
  loading?: boolean
}

export function Button({
  variant = 'secondary',
  size = 'md',
  icon,
  loading,
  className,
  children,
  disabled,
  ...rest
}: ButtonProps) {
  return (
    <button
      type="button"
      disabled={disabled || loading}
      className={cn(
        // relative + touch-target: at least 44px to tap on a touch screen, whatever the size.
        'relative inline-flex items-center rounded-control font-medium transition-colors touch-target',
        'disabled:cursor-not-allowed disabled:opacity-50',
        variants[variant],
        sizes[size],
        className,
      )}
      {...rest}
    >
      {loading ? (
        <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
      ) : (
        icon
      )}
      {children}
    </button>
  )
}
