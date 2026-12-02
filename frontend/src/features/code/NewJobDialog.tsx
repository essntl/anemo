/**
 * New job (docs/specs/code-sessions.md §12.4): a computer that lets Anemo start Claude
 * Code jobs, a project (its folders first, then its owner's repositories not cloned
 * yet; any name may be typed), "New project" when the name matches none, the prompt
 * (with images: picked, dropped or pasted, §13), the model, the effort and the sub-agents'
 * model (spec 45 §3: each starts as the computer's default). The started job opens at
 * /code/<id>, followed live. "/" in the prompt lists the Claude Code commands (spec 45 §1),
 * which run on the computer without starting a job.
 */
import { useCallback, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { errorMessage } from '@/api/client'
import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { Field, Textarea } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { Switch } from '@/components/ui/Switch'
import { toast } from '@/components/ui/toast'
import { useAutosize } from '@/hooks/useAutosize'
import { cn } from '@/lib/cn'
import { t } from '@/lib/i18n'
import { useSettings } from '@/features/settings/api'
import {
  type CodeDevice, type CodeEffort, type CodeModel, type CodeSubagentModel, startErrorMessage, useCodeDevices, useCodeProjects, useStartJob,
} from './api'
import { slashCommand } from './codeCommands'
import { type CodeImage, imageIds, useCodeImages, useImageDrop } from './codeImages'
import { openCodeCommand } from './commandStore'
import { CodeOptionFields } from './CodeOptionFields'
import { useSlashMenu } from './SlashMenu'
import { AddImagesButton, ImageChips } from './ImageAttachments'
import { newJobDraft } from './newJobDraft'
import { ProjectPicker } from './ProjectPicker'
import { knownProject, validProjectName } from './projects'

const refuse = (message: string) => toast({ message })

export function NewJobDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate()
  const devices = useCodeDevices(open)
  const usable = useMemo(() => (devices.data ?? []).filter((d) => d.online && d.start), [devices.data])
  // The computer picked in the list (kept as it was, should it leave the list).
  const [picked, setPicked] = useState<CodeDevice | null>(null)
  // What was typed stays when the dialog is closed (Escape, a click outside), until a job starts.
  const [project, setProjectState] = useState(newJobDraft.project)
  const [isNew, setNew] = useState(false)
  const [prompt, setPromptState] = useState(newJobDraft.prompt)
  const setProject = (v: string) => { newJobDraft.project = v; setProjectState(v) }
  const setPrompt = (v: string) => { newJobDraft.prompt = v; setPromptState(v) }
  // What was chosen for one computer; another computer starts from its own defaults.
  const [picks, setPicks] = useState<{ deviceId?: string; model?: '' | CodeModel; effort?: '' | CodeEffort; subagents?: '' | CodeSubagentModel }>({})
  const defaults = useSettings().data?.code?.defaults
  // The images: kept with the draft too (uploaded at once; their ids go with the start).
  const [images, setImagesState] = useState<CodeImage[]>(newJobDraft.images)
  const setImages = useCallback((update: (images: CodeImage[]) => CodeImage[]) => {
    setImagesState((now) => (newJobDraft.images = update(now)))
  }, [])
  const pictures = useCodeImages({ images, setImages, onRefused: refuse })
  const start = useStartJob()
  const drop = useImageDrop(pictures.add, start.isPending)
  const promptField = useRef<HTMLTextAreaElement>(null)
  const projectField = useRef<HTMLInputElement>(null)
  // On a phone the sheet is short: the prompt leaves room for Start.
  useAutosize(promptField, prompt, Math.min(320, Math.round(window.innerHeight * 0.3)))

  // The first computer that can start jobs, until one is chosen.
  // The list is fetched again on every code.job notice: a picked computer that stops
  // being usable stays picked (Start is off, one line says why); never another one.
  const current = picked ? (devices.data ?? []).find((d) => d.id === picked.id) : undefined
  const device = picked ? (current ?? picked) : usable[0]
  const usableNow = Boolean(device && usable.some((d) => d.id === device.id))
  const why = !picked || usableNow ? null
    : !current ? t('{device} is no longer one of your trusted computers.', { device: picked.name })
      : !current.online ? t('{device} is offline now.', { device: current.name })
        : t('{device} doesn’t let Anemo start jobs right now.', { device: current.name })
  const projects = useCodeProjects(open && device && usableNow ? device.id : null)
  // The options start as the computer's defaults (Settings → Devices), again for another computer.
  const deviceDefaults = device ? defaults?.[device.id] : undefined
  const own = picks.deviceId === device?.id ? picks : {}
  const model = own.model ?? ((deviceDefaults?.model ?? '') as '' | CodeModel)
  const effort = own.effort ?? ((deviceDefaults?.effort ?? '') as '' | CodeEffort)
  const subagents = own.subagents ?? ((deviceDefaults?.subagent_model ?? '') as '' | CodeSubagentModel)
  const pick = (change: Omit<typeof picks, 'deviceId'>) => setPicks({ ...own, ...change, deviceId: device?.id })
  const options = Boolean(device?.options)
  // "/usage" and the others run on the computer picked (no job starts).
  const runCommand = (command: ReturnType<typeof slashCommand> & string) => {
    setPrompt('')
    openCodeCommand({ command, deviceId: device && usableNow ? device.id : null })
  }
  const slash = useSlashMenu(prompt, runCommand, Boolean(device?.commands))
  // The usable computers, and the picked one wherever it went.
  const choices = picked && !usable.some((d) => d.id === picked.id) ? [...usable, device ?? picked] : usable

  const name = project.trim()
  // "New project" only means something for a name the computer can't resolve (§12.1, §12.5).
  const offerNew = name !== '' && validProjectName(name) && projects.isSuccess && !knownProject(projects.data, name)
  const badName = name !== '' && !validProjectName(name)
  const ready = Boolean(device) && usableNow && validProjectName(name) && prompt.trim() !== '' && !start.isPending && !pictures.uploading

  const submit = () => {
    const command = device?.commands ? slashCommand(prompt) : null
    if (command) {
      runCommand(command)
      return
    }
    if (!ready || !device) return
    start.mutate(
      {
        // "Default" is sent as '' only to override the computer's own default; else null / left out.
        device_id: device.id, project: name, prompt, new: offerNew && isNew, model: model || (deviceDefaults?.model ? '' : null),
        ...(options && (effort || deviceDefaults?.effort) ? { effort } : {}),
        ...(options && (subagents || deviceDefaults?.subagent_model) ? { subagent_model: subagents } : {}),
        ...imageIds(images),
      },
      {
        onSuccess: (job) => {
          onOpenChange(false)
          setProject('')
          setPrompt('')
          setImages(() => [])
          pictures.clearFailed()
          setNew(false)
          void navigate(`/code/${job.id}`)
        },
        // A start that may have happened isn't followed: the refreshed list shows it if it did.
        onError: (err) => toast({ message: startErrorMessage(err) }),
      },
    )
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t('New Claude Code job')} className="md:w-[min(92vw,560px)]"
      // Into the form, not onto Close: the project first, the prompt when a project is there.
      onOpenAutoFocus={(e) => { e.preventDefault(); (project.trim() ? promptField.current : projectField.current)?.focus() }}
      description={t('Claude Code runs on the computer with every permission (bypassPermissions), in the project’s folder.')}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>{t('Cancel')}</Button>
          <Button variant="primary" loading={start.isPending} disabled={!ready} onClick={submit}>{t('Start job')}</Button>
        </>
      }>
      {/* Images can be dropped anywhere on the form. */}
      <form className={cn('space-y-4 rounded-lg', drop.dragging && 'outline outline-2 outline-offset-4 outline-accent')} {...drop.box}
        onSubmit={(e) => { e.preventDefault(); submit() }}>
        {devices.isError ? (
          <p className="text-sm text-error">{errorMessage(devices.error)}</p>
        ) : devices.isSuccess && usable.length === 0 && !picked ? (
          <p data-testid="no-start-device" className="rounded-lg bg-surface-2 p-3 text-sm text-muted">
            {t('No computer lets Anemo start jobs now. In Anemo Desktop on a trusted computer, turn on “Share Claude Code jobs with Anemo” and “Let Anemo start Claude Code jobs”.')}
          </p>
        ) : (
          <Field label={t('Computer')} error={why ?? undefined}>
            <Select aria-label={t('Computer')} value={device?.id ?? ''}
              onValueChange={(v) => { if (v === device?.id) return; setPicked(choices.find((d) => d.id === v) ?? null); setProject('') }}
              placeholder={devices.isPending ? t('Loading…') : undefined}
              options={choices.map((d) => ({ value: d.id, label: d.name }))} />
          </Field>
        )}

        <Field label={t('Project')}
          error={badName ? t('A folder name: letters, digits, dots, dashes and underscores; not a Windows device name like CON or NUL, and no dot at the end.') : projects.isError ? errorMessage(projects.error) : undefined}
          hint={projects.isFetching ? t('Asking the computer for its projects…') : projects.data?.note ?? undefined}>
          <ProjectPicker ref={projectField} value={project} onChange={setProject} projects={projects.data} loading={projects.isFetching} />
        </Field>
        {offerNew && (
          <div className="flex items-center justify-between gap-3 rounded-lg bg-surface-2 px-3 py-2 text-sm">
            <span>
              <span className="font-medium">{t('New project')}</span>
              <span className="block text-xs text-muted">{t('No folder or repository has this name: create an empty one (git init).')}</span>
            </span>
            <Switch checked={isNew} onChange={setNew} label={t('New project')} />
          </div>
        )}

        <Field label={t('Prompt')}>
          <>
            {slash.menu}
            <Textarea ref={promptField} value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={5} maxLength={100_000} className="resize-none"
              placeholder={drop.dragging ? t('Drop images to add them') : device?.commands ? t('What should Claude Code do? (/ for commands)') : t('What should Claude Code do?')}
              onPaste={drop.onPaste} {...slash.aria}
              onKeyDown={(e) => {
                if (slash.onKeyDown(e)) return
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit() }
              }} />
          </>
        </Field>
        <div className="space-y-2">
          <div className="flex items-center gap-1.5">
            <AddImagesButton onFiles={pictures.add} count={pictures.count} disabled={start.isPending} className="-ml-1.5" />
            <span className="text-sm text-muted">{t('Add images (PNG, JPEG, WebP, GIF), or drop or paste them')}</span>
          </div>
          <ImageChips images={images} pending={pictures.pending} onRemove={pictures.remove} />
        </div>

        <CodeOptionFields model={model} onModel={(v) => pick({ model: v })} effort={effort} onEffort={(v) => pick({ effort: v })}
          subagents={subagents} onSubagents={(v) => pick({ subagents: v })} options={options} deviceName={device?.name} />
        {start.isPending && <p className="text-sm text-muted">{t('Starting… Cloning a repository can take a few minutes.')}</p>}
      </form>
    </Dialog>
  )
}
