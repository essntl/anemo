/**
 * Code: the Claude Code jobs that run on your computers, live
 * (docs/specs/code-sessions.md §7), and the Git view of their repositories. From `lg` up
 * the list and the open thread are side by side; on narrower screens `/code` is the list,
 * `/code/:jobId` the thread and `/code/git` the Git view, each with a link back. The
 * filters stay in the address across them. Over the right side a row of tabs: the job,
 * Git, and the plugins' (CodePluginTabs.tsx).
 */
import { useState } from 'react'
import { useLocation, useMatch, useNavigate, useParams } from 'react-router'
import { GitBranch, Puzzle, SquareTerminal } from 'lucide-react'
import type { MenuAction } from '@/components/ui/ActionMenu'
import { EmptyState } from '@/components/ui/EmptyState'
import { Lingering } from '@/components/ui/Lingering'
import { usePluginCodeTabs } from '@/features/plugins/slotData'
import { useSaveSection, useSettings } from '@/features/settings/api'
import { DESKTOP, useMediaQuery } from '@/hooks/useMediaQuery'
import { cn } from '@/lib/cn'
import { t } from '@/lib/i18n'
import { withoutAgent } from './agents'
import type { CodeEngine } from './api'
import { CodeJobList } from './CodeJobList'
import { CodePluginPanel, CodeTabs } from './CodePluginTabs'
import { CodeSetupDialog } from './CodeSetupDialog'
import { GIT_TAB, JOB_TAB, useCodeTab } from './codeTab'
import { CodeThreadView } from './CodeThreadView'
import { CodeCommandPanel } from './CommandPanel'
import { GitView } from './git/GitView'

export function CodePage() {
  const { jobId } = useParams()
  const { search } = useLocation()
  const navigate = useNavigate()
  // /code/git: the Git view without a job (on a narrow screen, instead of the list).
  const gitRoute = Boolean(useMatch('/code/git'))
  const tabs = usePluginCodeTabs()
  const [chosen, setTab] = useCodeTab(tabs)
  const tab = gitRoute ? GIT_TAB : chosen
  const list = `/code${withoutAgent(search)}`
  const right = Boolean(jobId) || gitRoute
  // A phone shows a job under one compact header: the tabs row goes, and Git and the
  // plugins' tabs are items of the job header's ⋯ (spec 30 §2).
  const phone = !useMediaQuery(DESKTOP)
  const jobOnPhone = phone && Boolean(jobId) && tab === JOB_TAB

  const settings = useSettings()
  const saveCode = useSaveSection('code')
  const codeSettings = settings.data?.code
  const engine: CodeEngine =
    codeSettings?.engine === 'antigravity' ? 'antigravity' : codeSettings?.engine === 'opencode' ? 'opencode' : 'claude'
  const [dismissedSetup, setDismissedSetup] = useState(false)
  const [setupManual, setSetupManual] = useState(false)
  const showSetup = setupManual || (codeSettings !== undefined && codeSettings.engine === '' && !dismissedSetup)
  const pickEngine = (next: CodeEngine) => {
    if (!codeSettings) return
    saveCode.mutate({ ...codeSettings, engine: next })
  }

  const onTab = (next: string) => {
    setTab(next)
    // Without a job the address says whether Git is shown (/code/git) or not (/code).
    if (!jobId && (next === GIT_TAB) !== gitRoute) navigate(next === GIT_TAB ? `/code/git${withoutAgent(search)}` : list, { replace: true })
  }

  const pickJob = (
    <EmptyState icon={<SquareTerminal className="h-5 w-5" />} title={t('Pick a job')}
      description={t('Choose a job on the left to follow what the coding assistant does, step by step.')} />
  )
  return (
    // From `md` up the page is one panel on the ground, like the documents.
    <div data-jobs-overview={!right && tab === JOB_TAB && !tabs.length ? true : undefined}
      className="flex h-full md:mx-3 md:mb-3 md:h-[calc(100%-0.75rem)] md:overflow-hidden md:rounded-panel md:border md:border-border md:bg-surface md:shadow-soft">
      <aside aria-label={t('Jobs')} className={cn('h-full w-full min-w-0 shrink-0 lg:w-80 lg:border-r lg:border-border', right && 'max-lg:hidden')}>
        <CodeJobList
          jobId={jobId}
          engine={engine}
          onEngine={codeSettings ? pickEngine : undefined}
          onSetup={() => setSetupManual(true)}
        />
      </aside>
      <section className={cn('flex h-full min-w-0 flex-1 flex-col', !right && 'max-lg:hidden')}>
        {!jobOnPhone && <CodeTabs tabs={tabs} tab={tab} onTab={onTab} backTo={list} />}
        {/* Another tab (the job, Git, a plugin's) cross-fades in its place (spec 30 §3). */}
        <div key={tab} className="swap-in min-h-0 flex-1">
          {tab === GIT_TAB ? (
            // Not keyed by the job: the repository stays when another job of it is opened.
            <div role="tabpanel" aria-label={t('Git')} className="h-full min-h-0">
              <GitView jobId={jobId} />
            </div>
          ) : !jobId ? (
            pickJob
          ) : tab === JOB_TAB ? (
            // A thread of its own: its own scroll position and live streams.
            <CodeThreadView key={jobId} jobId={jobId} backTo={list} views={jobOnPhone ? [
              { label: t('Git'), icon: <GitBranch />, onSelect: () => onTab(GIT_TAB) },
              // A plugin's own title is shown as it is (plugin texts aren't translated).
              ...tabs.map((p): MenuAction => ({ label: p.label, icon: <Puzzle />, onSelect: () => onTab(p.id) })),
            ] : undefined} />
          ) : (
            // Not keyed by the job: the plugin's frame stays when another job is opened.
            <CodePluginPanel tabId={tab} jobId={jobId} />
          )}
        </div>
      </section>
      {/* What a coding CLI command printed (spec 45 §1). */}
      <CodeCommandPanel />
      {/* First-run setup prompt when no engine has been picked yet (or reopened from ⋯). */}
      <Lingering value={showSetup}>
        {() => (
          <CodeSetupDialog
            open={showSetup}
            busy={saveCode.isPending}
            onChoose={(next) => {
              pickEngine(next)
              setSetupManual(false)
              setDismissedSetup(true)
            }}
            onDismiss={() => {
              setSetupManual(false)
              setDismissedSetup(true)
            }}
          />
        )}
      </Lingering>
    </div>
  )
}
