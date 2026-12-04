import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Archive, Plus, Play, X } from 'lucide-react'
import { api, errorMessage, type Schemas, unwrap } from '@/api/client'
import { Button } from '@/components/ui/Button'
import { Card, CardBody, CardHeader } from '@/components/ui/Card'
import { Input } from '@/components/ui/Input'
import { SettingRow, SettingRows } from '@/components/ui/SettingRow'
import { toast } from '@/components/ui/toast'
import { useProperties } from '@/features/properties/api'
import { useSaveSection, useSettings } from '@/features/settings/api'
import { useProjects } from '@/features/tasks/api'
import { cn } from '@/lib/cn'
import { plural, t } from '@/lib/i18n'

type AutoArchiveSettings = Schemas['AutoArchiveSettings']

function ChipListEditor({
  label,
  placeholder,
  values,
  onChange,
}: {
  label: string
  placeholder: string
  values: string[]
  onChange: (next: string[]) => void
}) {
  const [draft, setDraft] = useState('')
  const add = () => {
    const clean = draft.trim()
    if (!clean || values.includes(clean)) return
    onChange([...values, clean])
    setDraft('')
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="text-sm font-medium">{label}</div>
      {values.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {values.map((v) => (
            <span key={v} className="inline-flex items-center gap-1 rounded-full bg-surface-2 px-2.5 py-1 text-xs font-medium">
              <span className="max-w-60 truncate">{v}</span>
              <button type="button" aria-label={t('Remove {value}', { value: v })}
                onClick={() => onChange(values.filter((x) => x !== v))}
                className="rounded-full p-0.5 text-muted hover:bg-surface-hover hover:text-text">
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="flex gap-2">
        <Input value={draft} onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add() } }}
          placeholder={placeholder} aria-label={label} className="max-w-sm" />
        <Button size="sm" variant="secondary" icon={<Plus className="h-3.5 w-3.5" />} disabled={!draft.trim()} onClick={add}>
          {t('Add')}
        </Button>
      </div>
    </div>
  )
}

function DaysInput({ value, label, onChange }: { value: number; label: string; onChange: (days: number) => void }) {
  return (
    <div className="flex items-center gap-2">
      <Input type="number" min={0} max={3650} value={String(value)} aria-label={label}
        onChange={(e) => {
          const n = Math.max(0, Math.min(3650, Math.round(Number(e.target.value) || 0)))
          onChange(n)
        }}
        className="w-24 text-right tabular-nums" />
      <span className="w-12 text-xs text-muted">{value === 0 ? t('Off') : plural(value, 'day', 'days')}</span>
    </div>
  )
}

/** Settings > Workspace > Auto-archive: desk vs. shelf inactivity windows and exceptions. */
export function AutoArchiveCard() {
  const settings = useSettings()
  const save = useSaveSection('auto_archive')
  const properties = useProperties()
  const projects = useProjects()
  const qc = useQueryClient()
  const cfg = settings.data?.auto_archive

  const sweep = useMutation({
    mutationFn: async () => unwrap(await api.POST('/api/auto-archive/run')),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['documents'] })
      void qc.invalidateQueries({ queryKey: ['conversations'] })
      void qc.invalidateQueries({ queryKey: ['tasks'] })
      toast({
        message: res.documents + res.chats + res.tasks === 0
          ? t('Auto-archive sweep complete: nothing needed archiving.')
          : t('Archived {docs} documents, {chats} chats, and {tasks} tasks.', {
              docs: res.documents,
              chats: res.chats,
              tasks: res.tasks,
            }),
      })
    },
    onError: (err) => toast({ message: errorMessage(err) }),
  })

  if (!cfg) return null

  const set = (patch: Partial<AutoArchiveSettings>) => save.mutate({ ...cfg, ...patch })
  const typeDef = (properties.data ?? []).find((p) => p.key === 'type')
  const typeOptions = typeDef?.options ?? []
  const exemptTypes = new Set(cfg.exempt_types ?? [])
  const exemptProjects = new Set(cfg.exempt_project_ids ?? [])

  const toggleType = (slug: string) => {
    const next = new Set(exemptTypes)
    if (next.has(slug)) next.delete(slug)
    else next.add(slug)
    set({ exempt_types: [...next] })
  }

  const toggleProject = (id: string) => {
    const next = new Set(exemptProjects)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    set({ exempt_project_ids: [...next] })
  }

  return (
    <Card>
      <CardHeader
        title={t('Auto-archive')}
        description={t('Keep your desk calm by moving inactive documents, chats, and completed tasks to the shelf automatically. Archived items stay intact, searchable, and readable by AI. Set any window to 0 to disable it.')}
        actions={
          <Button size="sm" variant="secondary" loading={sweep.isPending} icon={<Play className="h-3.5 w-3.5" />}
            onClick={() => sweep.mutate()}>
            {t('Run sweep now')}
          </Button>
        }
      />
      <SettingRows>
        <SettingRow
          title={t('Enable auto-archive')}
          description={t('Runs a lightweight daily background sweep with no AI calls.')}
          checked={cfg.enabled}
          onCheckedChange={(enabled) => set({ enabled })}
        />
        <SettingRow
          title={t('Active documents')}
          description={t('Archive active documents untouched for this many days.')}
          control={<DaysInput value={cfg.active_document_days} label={t('Active documents')} onChange={(active_document_days) => set({ active_document_days })} />}
        />
        <SettingRow
          title={t('Done documents')}
          description={t('Archive documents marked Done after this many days.')}
          control={<DaysInput value={cfg.done_document_days} label={t('Done documents')} onChange={(done_document_days) => set({ done_document_days })} />}
        />
        <SettingRow
          title={t('Chats')}
          description={t('Archive chats with no new messages for this many days. Pinned favorites are always exempt.')}
          control={<DaysInput value={cfg.chat_days} label={t('Chats')} onChange={(chat_days) => set({ chat_days })} />}
        />
        <SettingRow
          title={t('Completed tasks')}
          description={t('Hide completed tasks from the default Tasks view after this many days.')}
          control={<DaysInput value={cfg.done_task_days} label={t('Completed tasks')} onChange={(done_task_days) => set({ done_task_days })} />}
        />
      </SettingRows>

      <CardBody className="flex flex-col gap-5 border-t border-border">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Archive className="h-4 w-4 text-muted" /> {t('Exceptions')}
        </div>
        <p className="-mt-3 text-xs text-muted">
          {t('Pinned items, items marked “Keep active”, and anything matching the rules below never auto-archive.')}
        </p>

        <ChipListEditor
          label={t('Exempt folders')}
          placeholder={t('e.g. documents/personal/')}
          values={cfg.exempt_folders ?? []}
          onChange={(exempt_folders) => set({ exempt_folders })}
        />

        <ChipListEditor
          label={t('Exempt file paths')}
          placeholder={t('e.g. documents/_workspace-guide.md')}
          values={cfg.exempt_paths ?? []}
          onChange={(exempt_paths) => set({ exempt_paths })}
        />

        {typeOptions.length > 0 && (
          <div className="flex flex-col gap-2">
            <div className="text-sm font-medium">{t('Exempt document types')}</div>
            <div className="flex flex-wrap gap-1.5">
              {typeOptions.map((o) => {
                const active = exemptTypes.has(o.slug)
                return (
                  <button key={o.slug} type="button" aria-pressed={active} onClick={() => toggleType(o.slug)}
                    className={cn('press h-7 rounded-full border px-2.5 text-xs font-medium transition-colors',
                      active ? 'border-accent bg-accent-soft text-accent' : 'border-border bg-surface text-muted hover:text-text')}>
                    {o.label}
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {(projects.data ?? []).length > 0 && (
          <div className="flex flex-col gap-2">
            <div className="text-sm font-medium">{t('Exempt projects')}</div>
            <div className="flex flex-wrap gap-1.5">
              {(projects.data ?? []).map((p) => {
                const active = exemptProjects.has(p.id)
                return (
                  <button key={p.id} type="button" aria-pressed={active} onClick={() => toggleProject(p.id)}
                    className={cn('press h-7 rounded-full border px-2.5 text-xs font-medium transition-colors',
                      active ? 'border-accent bg-accent-soft text-accent' : 'border-border bg-surface text-muted hover:text-text')}>
                    {p.name}
                  </button>
                )
              })}
            </div>
          </div>
        )}
      </CardBody>
    </Card>
  )
}
