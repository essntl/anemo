/**
 * The output of a Claude Code command (docs/specs/45-code-commands.md §1): /usage, /context
 * or /mcp, run on a computer without starting a job and without a model call. A sheet
 * along the bottom edge on a phone, a panel from the right edge from `md` up; its text
 * as Markdown. When several computers can run commands (and the command isn't one job's
 * /context), a picker names the computer; another one runs it there.
 *
 * Mounted once per page that opens it (the Code page, a chat); opened through
 * `openCodeCommand` (commandStore.ts).
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import * as RadixDialog from '@radix-ui/react-dialog'
import { Loader2, RotateCw, Terminal, X } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { Button } from '@/components/ui/Button'
import { DetentSheet } from '@/components/ui/DetentSheet'
import { Markdown } from '@/components/ui/Markdown'
import { Select } from '@/components/ui/Select'
import { DESKTOP, useMediaQuery } from '@/hooks/useMediaQuery'
import { t } from '@/lib/i18n'
import { type CodeCommandResult, useCodeDevices, useRunCodeCommand } from './api'
import { asMarkdown } from './codeCommands'
import { useCodeCommand } from './commandStore'

export function CodeCommandPanel() {
  const request = useCodeCommand((s) => s.request)
  const close = useCodeCommand((s) => s.close)
  const setContributing = useCodeCommand((s) => s.setContributing)
  const desktop = useMediaQuery(DESKTOP)
  const devices = useCodeDevices(Boolean(request))
  const engine = request?.engine ?? 'claude'
  const able = useMemo(
    () =>
      (devices.data ?? []).filter(
        (d) => d.online && d.start && d.commands && (
          engine === 'opencode'
            ? Boolean(d.opencode_supported && d.engines_known && d.engines?.includes('opencode'))
            : engine === 'antigravity'
              ? Boolean(d.engines_known && d.engines?.includes('antigravity'))
              : !d.engines_known || d.engines?.includes('claude')
        ),
      ),
    [devices.data, engine],
  )
  const [picked, setPicked] = useState<string | null>(null)
  const run = useRunCodeCommand()
  const [result, setResult] = useState<CodeCommandResult | null>(null)
  const last = useRef<string>('')

  const deviceId = request?.jobId ? null : (picked ?? request?.deviceId ?? null)
  // Each new request (and a computer picked for it) runs once.
  useEffect(() => {
    if (!request) return
    const attempt = `${request.key}:${deviceId ?? ''}`
    if (last.current === attempt) return
    last.current = attempt
    setResult(null)
    run.mutate(
      {
        command: request.command,
        ...(request.engine && request.engine !== 'claude' ? { engine: request.engine } : {}),
        device_id: deviceId,
        job_id: request.jobId ?? null,
      },
      {
        onSuccess: (out) => {
          setResult(out)
          if (out.command === 'usage' && out.engine !== 'antigravity') setContributing(out.device_id, out.contributing ?? [])
        },
      },
    )
    // `run` changes on every render; the attempt key is what decides.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, deviceId])
  useEffect(() => {
    if (!request) setPicked(null)
  }, [request])

  const open = Boolean(request)
  const onOpenChange = (next: boolean) => { if (!next) close() }
  const name = request ? `/${request.command}` : ''
  const shownDevice = result?.device_name ?? able.find((d) => d.id === deviceId)?.name
  const again = () => {
    if (!request) return
    last.current = ''
    useCodeCommand.getState().open({ command: request.command, engine: request.engine, deviceId: request.deviceId, jobId: request.jobId })
  }

  const body = (
    <div data-testid="code-command-panel" className="flex min-h-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {!request?.jobId && able.length > 1 ? (
          <Select aria-label={t('Computer')} variant="pill" value={deviceId ?? result?.device_id ?? able[0]?.id ?? ''}
            onValueChange={(v) => setPicked(v)} options={able.map((d) => ({ value: d.id, label: d.name }))} />
        ) : shownDevice ? (
          <span className="min-w-0 truncate text-sm text-muted">{t('On {device}', { device: shownDevice })}</span>
        ) : null}
        <Button size="sm" variant="ghost" className="ml-auto" icon={<RotateCw className="h-3.5 w-3.5" />}
          disabled={run.isPending} onClick={again}>
          {t('Run again')}
        </Button>
      </div>
      {run.isPending ? (
        <p className="flex items-center gap-2 text-sm text-muted" role="status">
          <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
          {t('Running {command}… (no model call, nothing changes)', { command: name })}
        </p>
      ) : run.isError ? (
        <p className="text-sm text-error" role="alert">{errorMessage(run.error)}</p>
      ) : result ? (
        <div className="min-w-0 break-words text-sm [overflow-wrap:anywhere]">
          {result.text.trim() ? <Markdown text={asMarkdown(result.text)} /> : (
            <p className="text-muted">
              {engine === 'opencode' ? t('OpenCode printed nothing.') : engine === 'antigravity' ? t('Antigravity printed nothing.') : t('Claude Code printed nothing.')}
            </p>
          )}
        </div>
      ) : null}
    </div>
  )

  if (!desktop) {
    return (
      <DetentSheet open={open} onOpenChange={onOpenChange} title={name}>
        {body}
      </DetentSheet>
    )
  }
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fade fixed inset-0 z-40 bg-black/30" />
        <RadixDialog.Content aria-describedby={undefined}
          className="drawer-right fixed inset-y-0 right-0 z-50 flex w-[min(92vw,34rem)] flex-col bg-surface pt-[env(safe-area-inset-top)] shadow-float focus:outline-none">
          <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
            <Terminal aria-hidden="true" className="h-4 w-4 shrink-0 text-muted" />
            <RadixDialog.Title className="min-w-0 flex-1 truncate font-mono text-sm font-semibold">{name}</RadixDialog.Title>
            <RadixDialog.Close asChild>
              <button type="button" aria-label={t('Close')} className="press touch-target rounded-control p-1.5 text-muted hover:bg-surface-hover hover:text-text">
                <X aria-hidden="true" className="h-4 w-4" />
              </button>
            </RadixDialog.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">{body}</div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}
