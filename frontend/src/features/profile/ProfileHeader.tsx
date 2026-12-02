/**
 * The Profile page's header (spec 33 §5.3b): your avatar and name, edited where they are.
 * The avatar opens a menu (Change: the cropper; Remove); the name turns into a field on a
 * click (Enter or leaving it saves, Esc cancels, empty: your login name). Nothing under the
 * name. The page's chips (the project, the range) sit at the right, on a row of their own on
 * a phone.
 */
import { type ReactNode, useRef, useState } from 'react'
import { ImageUp, Pencil, Trash2 } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { ActionMenu } from '@/components/ui/ActionMenu'
import { Input } from '@/components/ui/Input'
import { toast } from '@/components/ui/toast'
import { useRemoveAvatar, useSetAvatar } from '@/features/appearance/api'
import { useMe } from '@/features/auth/api'
import { useSaveSection, useSettings } from '@/features/settings/api'
import { t } from '@/lib/i18n'
import { Avatar } from './Avatar'
import { AvatarCropper } from './AvatarCropper'
import { useProfile } from './profile'

/** What the file picker offers (no SVG); the server checks the content anyway. */
export const AVATAR_ACCEPT = 'image/png,image/jpeg,image/webp,image/avif,image/gif'

function AvatarButton() {
  const settings = useSettings()
  const hasAvatar = Boolean(settings.data?.profile?.avatar_id)
  // The picture being cropped, and an object URL to show it (freed when the cropper closes).
  const [picked, setPicked] = useState<{ file: File; url: string } | null>(null)
  const pick = (file: File | undefined) => {
    if (picked) URL.revokeObjectURL(picked.url)
    setPicked(file ? { file, url: URL.createObjectURL(file) } : null)
  }
  const input = useRef<HTMLInputElement>(null)
  const setAvatar = useSetAvatar()
  const remove = useRemoveAvatar()
  return (
    <>
      <input ref={input} type="file" accept={AVATAR_ACCEPT} className="hidden" aria-hidden tabIndex={-1} data-testid="avatar-file"
        onChange={(e) => { pick(e.target.files?.[0]); e.target.value = '' }} />
      <ActionMenu label={t('Change your picture')} icon={<Avatar size={84} />}
        className="h-auto w-auto shrink-0 rounded-full p-0 hover:bg-transparent"
        actions={[
          { label: hasAvatar ? t('Change picture') : t('Add a picture'), icon: <ImageUp />, onSelect: () => input.current?.click() },
          ...(hasAvatar ? [{ label: t('Remove picture'), icon: <Trash2 />, onSelect: () => remove.mutate(undefined, { onError: (err: unknown) => toast({ message: errorMessage(err) }) }) }] : []),
        ]} />
      <AvatarCropper key={picked?.url} file={picked?.file ?? null} url={picked?.url ?? null} saving={setAvatar.isPending}
        onCancel={() => pick(undefined)}
        onDone={(chosen, crop) => setAvatar.mutate({ file: chosen, crop }, {
          onSuccess: () => { pick(undefined); toast({ message: t('Avatar saved.') }) },
          onError: (err) => toast({ message: t("Couldn't use this picture: {error}", { error: errorMessage(err) }) }),
        })} />
    </>
  )
}

function NameEditor() {
  const settings = useSettings()
  const me = useMe()
  const { name } = useProfile()
  const save = useSaveSection('profile')
  const [editing, setEditing] = useState<string | null>(null)
  const username = me.data?.username ?? ''
  const commit = () => {
    const profile = settings.data?.profile
    if (editing === null || !profile) return
    const next = editing.trim()
    setEditing(null)
    if (next === profile.display_name) return
    save.mutate({ ...profile, display_name: next }, { onError: (err) => toast({ message: errorMessage(err) }) })
  }
  if (editing !== null) {
    return (
      <Input autoFocus value={editing} maxLength={60} placeholder={username} aria-label={t('Your name')}
        className="h-auto max-w-md py-1 text-2xl font-bold tracking-tight md:text-3xl"
        onChange={(e) => setEditing(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); commit() }
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setEditing(null) }
        }} />
    )
  }
  return (
    <button type="button" onClick={() => setEditing(settings.data?.profile?.display_name ?? '')}
      aria-label={t('Change your name ({name})', { name })} title={t('Change your name')}
      className="group press flex min-w-0 items-center gap-2 rounded-control text-left">
      <span className="min-w-0 truncate text-2xl font-bold tracking-tight md:text-3xl">{name}</span>
      <Pencil aria-hidden className="h-4 w-4 shrink-0 text-muted opacity-0 transition-opacity duration-(--motion-fast) group-hover:opacity-100 group-focus-visible:opacity-100 pointer-coarse:opacity-100" />
    </button>
  )
}

export function ProfileHeader({ chips }: { chips: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-center gap-x-6 gap-y-4">
      <div className="flex min-w-0 flex-1 items-center gap-4 md:gap-5">
        <AvatarButton />
        <NameEditor />
      </div>
      <div className="flex flex-wrap items-center gap-2 max-sm:basis-full">{chips}</div>
    </div>
  )
}
