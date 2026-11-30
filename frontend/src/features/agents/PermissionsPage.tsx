import { useEffect, useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { Button } from '@/components/ui/Button'
import { Card, CardBody, CardHeader } from '@/components/ui/Card'
import { Select } from '@/components/ui/Select'
import { Switch } from '@/components/ui/Switch'
import { useSettings } from '@/features/settings/api'
import { msg, t } from '@/lib/i18n'
import { type Level, type PermissionSettings, type PermissionSummary, previewPermissions, usePermissionCatalog, useSavePermissions } from './api'
import { LimitsFields } from './components/LimitsFields'
import { SshKeyCard } from './components/SshKeyCard'
import { DEFAULT_LIMITS } from './limits'

const GROUP_TONE: Record<string, string> = {
  allowed: 'text-success',
  partly: 'text-accent',
  ask: 'text-warning',
  never: 'text-error',
}
const GROUP_LABEL: Record<string, string> = {
  allowed: msg('allowed'),
  partly: msg('mostly'),
  ask: msg('ask'),
  never: msg('never'),
}

function PermissionsForm({ initial }: { initial: PermissionSettings }) {
  const catalog = usePermissionCatalog()
  const save = useSavePermissions()
  const [form, setForm] = useState<PermissionSettings>(initial)
  const [preview, setPreview] = useState<PermissionSummary | null>(null)
  const dirty = JSON.stringify(form) !== JSON.stringify(initial)

  // Show the effective result (including the ceiling) as the user edits.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      previewPermissions(form).then(setPreview, () => undefined)
    }, 250)
    return () => window.clearTimeout(timer)
  }, [form])

  const levels = catalog.data?.levels ?? []
  const byCap = Object.fromEntries((preview?.items ?? []).map((i) => [i.capability, i]))
  const setLevel = (cap: string, level: Level) => setForm({ ...form, levels: { ...form.levels, [cap]: level } })
  const setCeiling = (cap: string, level: Level | '') => {
    const ceiling = { ...form.ceiling }
    if (level) ceiling[cap] = level
    else delete ceiling[cap]
    setForm({ ...form, ceiling })
  }
  const limits = { ...DEFAULT_LIMITS, ...form.limits }

  return (
    <div className="flex flex-col gap-(--card-gap)">
      <Card>
        <CardHeader
          title={t('What agents may do')}
          description={t('Applies to every agent run, including scheduled ones later. Chat mode never uses tools.')}
        />
        <CardBody className="flex flex-col divide-y divide-border py-1">
          {catalog.data?.categories.map((cat) => {
            const item = byCap[cat.capability]
            const level = (form.levels?.[cat.capability] as Level | undefined) ?? cat.default_level
            return (
              // On a phone the name and description take a line of their own and the level
              // its full width under them (side by side, the select was squeezed to a stub
              // and the row ran off the screen, spec 30).
              <div key={cat.capability} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                <div className="min-w-0 flex-1 basis-full sm:min-w-48 sm:basis-0">
                  <div className="text-base font-medium">
                    {t(cat.label)}
                    {item && !item.available && (
                      <span className="ml-2 rounded-full bg-surface-2 px-2 py-0.5 text-xs text-subtle"
                        title={cat.capability === 'browser.use' ? t('Start it with: {command}', { command: 'docker compose --profile browser up -d' }) : undefined}>
                        {cat.capability === 'browser.use' ? t('browser not running') : t('no tools yet')}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-muted">{t(cat.description)}</div>
                  {item && item.level !== level && (
                    <div className="text-xs text-warning">{t('Limited by the ceiling to “{level}”', { level: t(item.level_label) })}</div>
                  )}
                </div>
                <Select
                  aria-label={t('{name} level', { name: t(cat.label) })}
                  className="min-w-0 flex-1 sm:w-56 sm:flex-none"
                  value={level}
                  onValueChange={(v) => setLevel(cat.capability, v as Level)}
                  options={levels
                    .filter((l) => cat.workspace_scoped || l.level !== 'workspace')
                    .map((l) => ({ value: l.level, label: t(l.label) }))}
                />
                {item && <span className={`shrink-0 text-right text-xs sm:w-20 ${GROUP_TONE[item.group]}`}>{t(GROUP_LABEL[item.group] ?? item.group)}</span>}
              </div>
            )
          })}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title={t('Plan review')} description={t('See what the agent intends to do before it does anything.')} />
        <CardBody className="flex items-center justify-between gap-4 text-sm">
          <div>
            <div className="font-medium">{t("Review the agent's plan first")}</div>
            <div className="text-xs text-muted">
              {t('For tasks with actions, the agent proposes a plan and waits; you can edit, approve or reject it. Agent profiles can override this.')}
            </div>
          </div>
          <Switch label={t("Review the agent's plan first")} checked={form.plan_review === 'always'}
            onChange={(on) => setForm({ ...form, plan_review: on ? 'always' : 'off' })} />
        </CardBody>
      </Card>

      <Card>
        <CardHeader title={t('Limits')} description={t('A run stops when it reaches one of these, and the agent sums up where it got to.')} />
        <CardBody>
          <LimitsFields value={limits} onChange={(l) => setForm({ ...form, limits: l })} />
        </CardBody>
      </Card>

      <Card>
        <details>
          <summary className="cursor-pointer px-4 py-4 text-lg font-semibold md:px-6">{t('Advanced: ceiling')}</summary>
          <CardBody className="pt-0">
            <p className="mb-3 text-sm text-muted">
              {t('The ceiling is the most autonomy anything may ever get, even if an agent profile or automation asks for more. “Allow for this run” approvals cannot go beyond it either.')}
            </p>
            <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
              {catalog.data?.categories.map((cat) => (
                <div key={cat.capability} className="flex items-center justify-between gap-3 text-sm">
                  {t(cat.label)}
                  <Select className="h-8 w-40 text-sm sm:w-48" aria-label={t('{name} ceiling', { name: t(cat.label) })}
                    value={(form.ceiling?.[cat.capability] as string | undefined) ?? ''}
                    onValueChange={(v) => setCeiling(cat.capability, v as Level | '')}
                    options={[
                      { value: '', label: t('No limit') },
                      ...levels.filter((l) => cat.workspace_scoped || l.level !== 'workspace')
                        .map((l) => ({ value: l.level, label: t(l.label) })),
                    ]} />
                </div>
              ))}
            </div>
          </CardBody>
        </details>
      </Card>

      <div className="flex items-center gap-3">
        <Button variant="primary" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate(form)}>
          {t('Save permissions')}
        </Button>
        {dirty && <Button variant="ghost" onClick={() => setForm(initial)}>{t('Discard')}</Button>}
        {save.isError && <span className="text-sm text-error">{errorMessage(save.error)}</span>}
        {save.isSuccess && !dirty && <span className="text-sm text-success">{t('Saved. New runs use these settings.')}</span>}
      </div>
    </div>
  )
}

export function PermissionsPage() {
  const settings = useSettings()
  return (
    <div className="flex flex-col gap-(--card-gap)">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
          <ShieldCheck className="h-5 w-5" />
        </div>
        <div>
          <p className="text-sm text-muted">
            {t('Enforced by the server for every tool call, whatever the model says. Runs that are already going keep the permissions they started with.')}
          </p>
        </div>
      </div>
      {settings.data && (
        <PermissionsForm key={JSON.stringify(settings.data.permissions)} initial={settings.data.permissions} />
      )}
      <SshKeyCard />
    </div>
  )
}
