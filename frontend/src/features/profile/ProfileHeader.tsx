/**
 * The Profile page's header (docs/specs/37-profile-page.md): your avatar and name, edited
 * where they are, and the page's tiles.
 *
 * - The avatar is a big rounded square (the cards' corners) beside the name and the tiles on
 *   a wide screen; smaller, beside the name, on a phone and a tablet. It opens a menu
 *   (Change: the cropper; Remove); pointing at it shows a camera over it.
 * - The name is the page's heading (h1) and turns into a field on a click (Enter or leaving
 *   it saves, Esc cancels, empty: your login name). Nothing under the name.
 * - The page's chips (the project, the range) sit at the right of the name on a wide screen,
 *   on a row of their own below it otherwise; the tiles come under them.
 */
import { type ReactNode, useRef, useState } from 'react'
import { Camera, ImageUp, Pencil, Trash2 } from 'lucide-react'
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
      <ActionMenu label={t('Change your picture')}
        icon={
          <span data-testid="profile-avatar" className="@container relative block size-20 sm:size-24 lg:size-52 xl:size-60">
            <Avatar size={240} square fill />
            {/* A camera over it while pointed at or focused (no hover on touch: the tap opens the menu). */}
            <span aria-hidden className="absolute inset-0 flex items-center justify-center rounded-card bg-artwork-scrim text-on-artwork opacity-0 transition-opacity duration-(--motion-fast) group-hover/avatar:opacity-100 group-focus-visible/avatar:opacity-100 pointer-coarse:hidden">
              <Camera className="h-1/4 w-1/4 max-h-10 max-w-10" />
            </span>
          </span>
        }
        className="group/avatar h-auto w-auto shrink-0 rounded-card p-0 text-text hover:bg-transparent"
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
        className="h-auto max-w-md py-1 text-2xl font-bold tracking-tight lg:text-display-sm"
        onChange={(e) => setEditing(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); commit() }
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setEditing(null) }
        }} />
    )
  }
  // The heading is the name alone; a button over it (and the pencil) edits it.
  return (
    <div className="group relative flex min-w-0 items-center gap-2">
      <h1 className="min-w-0 truncate text-2xl font-bold leading-tight tracking-tight lg:text-display-sm">{name}</h1>
      <Pencil aria-hidden className="h-4 w-4 shrink-0 text-muted opacity-0 transition-opacity duration-(--motion-fast) group-hover:opacity-100 group-has-focus-visible:opacity-100 pointer-coarse:opacity-100 md:h-5 md:w-5" />
      <button type="button" onClick={() => setEditing(settings.data?.profile?.display_name ?? '')}
        aria-label={t('Change your name ({name})', { name })} title={t('Change your name')}
        className="press absolute inset-0 rounded-control" />
    </div>
  )
}

/**
 * One grid for every width: on a phone and a tablet, the avatar and the name on the first row,
 * the chips and the tiles each on a row of their own; from `lg`, the avatar takes the left
 * column and the name with the chips, then the tiles, stack beside it.
 */
export function ProfileHeader({ chips, tiles }: { chips: ReactNode; tiles?: ReactNode }) {
  return (
    <header data-profile-header className="mb-4 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-4 sm:gap-x-5 lg:items-start lg:gap-x-8 lg:gap-y-5">
      <div className="col-start-1 row-start-1 lg:row-span-2">
        <AvatarButton />
      </div>
      {/* The name and the chips: grid cells of their own below lg ("contents"), one wrapping
          row beside the avatar from lg. */}
      <div className="contents lg:col-start-2 lg:row-start-1 lg:flex lg:min-h-14 lg:flex-wrap lg:items-center lg:justify-between lg:gap-x-6 lg:gap-y-3">
        <div className="col-start-2 row-start-1 min-w-0 lg:min-w-48 lg:flex-1">
          <NameEditor />
        </div>
        <div className="col-span-2 row-start-2 flex flex-wrap items-center gap-2">{chips}</div>
      </div>
      {tiles && <div className="col-span-2 row-start-3 min-w-0 lg:col-span-1 lg:col-start-2 lg:row-start-2">{tiles}</div>}
    </header>
  )
}
