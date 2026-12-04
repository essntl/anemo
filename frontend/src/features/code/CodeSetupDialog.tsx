/**
 * First-run setup prompt for the Code page: lets the user pick Claude Code or
 * Antigravity (or dismiss until the next visit), showing setup steps and which
 * connected computers already have each CLI installed.
 */
import { CheckCircle2, Copy, Monitor, Sparkles, SquareTerminal } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { toast } from '@/components/ui/toast'
import { t } from '@/lib/i18n'
import { type CodeDevice, type CodeEngine, useCodeDevices } from './api'

const AGY_INSTALL_UNIX = 'curl -fsSL https://antigravity.google/cli/install.sh | bash'
const AGY_INSTALL_WIN = 'irm https://antigravity.google/cli/install.ps1 | iex'

function hasEngine(d: CodeDevice, engine: CodeEngine): boolean {
  if (!d.online) return false
  if (engine === 'antigravity') return Boolean(d.engines_known && d.engines?.includes('antigravity'))
  return d.engines_known ? Boolean(d.engines?.includes('claude')) : d.share || d.start
}

async function copyCmd(text: string) {
  try {
    await navigator.clipboard?.writeText(text)
    toast({ message: t('Copied') })
  } catch {
    toast({ message: t('Could not copy') })
  }
}

function ReadyDevices({ devices }: { devices: CodeDevice[] }) {
  if (!devices.length) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-subtle">
        <Monitor aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        {t('No connected computer has it ready yet')}
      </p>
    )
  }
  return (
    <p className="flex items-center gap-1.5 text-xs text-success">
      <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate">{t('Ready on {devices}', { devices: devices.map((d) => d.name).join(', ') })}</span>
    </p>
  )
}

function InstallLine({ label, command }: { label: string; command: string }) {
  return (
    <span className="mt-1 block">
      <span className="block text-xs text-subtle">{label}</span>
      <span className="mt-0.5 flex items-center gap-1.5">
        <code className="min-w-0 flex-1 break-all rounded bg-surface px-1.5 py-0.5 font-mono text-xs text-text">
          {command}
        </code>
        <button
          type="button"
          aria-label={t('Copy install command')}
          title={t('Copy')}
          onClick={() => void copyCmd(command)}
          className="shrink-0 rounded p-1 text-muted hover:text-text press-row"
        >
          <Copy aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
      </span>
    </span>
  )
}

export function CodeSetupDialog({
  open,
  onChoose,
  onDismiss,
  busy = false,
}: {
  open: boolean
  onChoose: (engine: CodeEngine) => void
  onDismiss: () => void
  busy?: boolean
}) {
  const devices = useCodeDevices(open).data ?? []
  const claudeReady = devices.filter((d) => hasEngine(d, 'claude'))
  const agyReady = devices.filter((d) => hasEngine(d, 'antigravity'))

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => { if (!next) onDismiss() }}
      title={t('Set up coding')}
      description={t('Choose which coding assistant you want to use on your computers. You can switch between Claude Code and Antigravity at any time.')}
      className="md:w-[min(92vw,680px)]"
      footer={
        <Button variant="ghost" onClick={onDismiss}>{t('Not now')}</Button>
      }
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <section
          data-testid="setup-card-claude"
          className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-surface-2/40 p-4"
        >
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <SquareTerminal aria-hidden="true" className="h-4 w-4 text-accent" />
                <h3 className="text-base font-semibold">Claude Code</h3>
              </div>
              <Badge>Claude Pro / Max</Badge>
            </div>
            <ol className="list-decimal space-y-1 pl-4 text-xs text-muted">
              <li>{t('Install Claude Code on your computer and sign in with claude auth login.')}</li>
              <li>{t('In Anemo Desktop on a trusted computer, turn on “Share coding jobs” and “Let Anemo start jobs”.')}</li>
            </ol>
            <ReadyDevices devices={claudeReady} />
          </div>
          <Button variant="primary" size="sm" disabled={busy} onClick={() => onChoose('claude')}>
            {t('Use Claude Code')}
          </Button>
        </section>

        <section
          data-testid="setup-card-antigravity"
          className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-surface-2/40 p-4"
        >
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles aria-hidden="true" className="h-4 w-4 text-accent" />
                <h3 className="text-base font-semibold">Antigravity</h3>
              </div>
              <Badge>Google AI Pro / Ultra</Badge>
            </div>
            <ol className="list-decimal space-y-1 pl-4 text-xs text-muted">
              <li>
                <span>{t('Install the official Antigravity CLI on your computer:')}</span>
                <InstallLine label="Windows (PowerShell)" command={AGY_INSTALL_WIN} />
                <InstallLine label="macOS / Linux" command={AGY_INSTALL_UNIX} />
              </li>
              <li>{t('Run agy once to sign in, then enable coding jobs in Anemo Desktop 1.12.0+.')}</li>
            </ol>
            <p className="text-xs text-subtle">
              {t('Runs the unmodified Antigravity CLI locally on your computer using your own Google AI sign-in.')}
            </p>
            <ReadyDevices devices={agyReady} />
          </div>
          <Button variant="primary" size="sm" disabled={busy} onClick={() => onChoose('antigravity')}>
            {t('Use Antigravity')}
          </Button>
        </section>
      </div>
    </Dialog>
  )
}
