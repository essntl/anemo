/**
 * The message box's "+" (Composer.tsx): one menu for what can be added to a message:
 * files, a sketch, an image on the clipboard, another chat, a skill.
 */
import type { RefObject } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { ClipboardPaste, MessagesSquare, Paperclip, PenLine, Plus, SquareSlash } from 'lucide-react'
import { cn } from '@/lib/cn'
import { t } from '@/lib/i18n'

const ADD_ITEM = 'flex w-full items-center gap-3 rounded-control px-2.5 py-2 text-left text-base font-medium press-row disabled:opacity-40 pointer-coarse:py-2.5'

export function AddMenu({ open, onOpenChange, disabled, skill, textRef, full, referencesFull, canPaste, offersSkills, onAttach, onSketch, onPasteImage, onReference, onSkill }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  disabled?: boolean
  /** A skill is chosen: the "+" shows it, and the menu offers to remove it. */
  skill: boolean
  /** The text box, which gets the focus back when the menu closes. */
  textRef: RefObject<HTMLTextAreaElement | null>
  /** As many files as a message may have. */
  full: boolean
  referencesFull: boolean
  canPaste: boolean
  offersSkills: boolean
  onAttach: () => void
  onSketch: () => void
  onPasteImage: () => void
  onReference: () => void
  onSkill: () => void
}) {
  return (
      <Popover.Root open={open} onOpenChange={onOpenChange}>
        <Popover.Trigger asChild>
          <button type="button" aria-label={t('Add to the message')} title={t('Attach files, reference a chat or use a skill')} disabled={disabled}
            className={cn('press flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-surface-2 hover:bg-surface-hover disabled:opacity-40 pointer-coarse:h-10 pointer-coarse:w-10 relative touch-target',
              skill ? 'text-accent' : 'text-text')}>
            <Plus className={cn('h-4 w-4 transition-transform', open && 'rotate-45')} />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content side="top" align="start" sideOffset={8} collisionPadding={12}
            // Closing gives the focus back to the text box, not to the "+".
            onCloseAutoFocus={(e) => { e.preventDefault(); textRef.current?.focus() }}
            className="pop z-50 w-64 rounded-card border border-border bg-card p-1.5 shadow-float">
            <button type="button" className={ADD_ITEM} disabled={full}
              onClick={() => { onOpenChange(false); onAttach() }}>
              <Paperclip className="h-4 w-4 shrink-0 text-muted" />
              <span className="min-w-0 flex-1">{t('Attach files')}<span className="block text-xs font-normal text-muted">{t('Or drop or paste them')}</span></span>
            </button>
            <button type="button" className={ADD_ITEM} disabled={full}
              onClick={() => { onOpenChange(false); onSketch() }}>
              <PenLine className="h-4 w-4 shrink-0 text-muted" />
              <span className="min-w-0 flex-1">{t('Sketch…')}<span className="block text-xs font-normal text-muted">{t('A drawing from Documents, as an image')}</span></span>
            </button>
            {canPaste && (
              <button type="button" className={ADD_ITEM} disabled={full}
                onClick={() => { onOpenChange(false); onPasteImage() }}>
                <ClipboardPaste className="h-4 w-4 shrink-0 text-muted" />
                <span className="min-w-0 flex-1">{t('Paste an image')}<span className="block text-xs font-normal text-muted">{t('From the clipboard')}</span></span>
              </button>
            )}
            <button type="button" className={ADD_ITEM} disabled={referencesFull}
              onClick={() => { onOpenChange(false); onReference() }}>
              <MessagesSquare className="h-4 w-4 shrink-0 text-muted" />
              <span className="min-w-0 flex-1">{t('Reference a chat')}<span className="block text-xs font-normal text-muted">{t('Another chat as context')}</span></span>
            </button>
            {offersSkills && (
              <button type="button" className={ADD_ITEM}
                onClick={() => { onOpenChange(false); onSkill() }}>
                <SquareSlash className={cn('h-4 w-4 shrink-0', skill ? 'text-accent' : 'text-muted')} />
                <span className="min-w-0 flex-1">{skill ? t('Remove the skill') : t('Use a skill')}<span className="block text-xs font-normal text-muted">{t('Or type / at the start')}</span></span>
              </button>
            )}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
  )
}
