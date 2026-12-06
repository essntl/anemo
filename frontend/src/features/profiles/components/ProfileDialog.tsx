import { type ReactNode, useState } from 'react'
import { errorMessage } from '@/api/client'
import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { Field, Input, Textarea } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { Switch } from '@/components/ui/Switch'
import { LimitsFields } from '@/features/agents/components/LimitsFields'
import { DEFAULT_LIMITS } from '@/features/agents/limits'
import { useModels } from '@/features/providers/api'
import { useSettings } from '@/features/settings/api'
import { msg, t } from '@/lib/i18n'
import { type Profile, type ProfileInput, useSaveProfile, useSkills } from '../api'
import { ProfilePermissions } from './ProfilePermissions'

// Every field set (the API type marks fields with defaults as optional).
type Form = Required<ProfileInput>

const EMPTY: Form = {
  name: '',
  description: '',
  instructions: '',
  icon: 'bot',
  default_model_id: null,
  permission_levels: {},
  limits: null,
  plan_review: null,
  skill_mode: 'all',
  skill_ids: [],
  tool_groups: null,
}

type ToolGroup = NonNullable<Form['tool_groups']>[number]

/** The groups of tools a profile can leave out (the backend's TOOL_GROUPS), as they read. */
const TOOL_GROUPS: { id: ToolGroup; label: string; hint: string }[] = [
  { id: 'tasks', label: msg('Tasks'), hint: msg('Listing, adding and changing tasks') },
  { id: 'calendar', label: msg('Calendar'), hint: msg('Events and reminders') },
  { id: 'automations', label: msg('Automations'), hint: msg('Schedules, scripts and triggers') },
  { id: 'focus', label: msg('Focus'), hint: msg('The focus timer') },
  { id: 'music', label: msg('Music'), hint: msg('Playing and queuing music') },
  { id: 'code', label: msg('Code'), hint: msg('Claude Code jobs on your computers') },
  { id: 'documents', label: msg('Documents'), hint: msg('Reading, creating and updating documents and properties') },
  { id: 'browser', label: msg('Browser'), hint: msg('Controlling the browser and reading open tabs') },
  { id: 'computer', label: msg('Computer'), hint: msg('Running commands and reading files on paired computers') },
  { id: 'plugins', label: msg('Plugins'), hint: msg('Tools provided by installed plugins') },
  { id: 'mcp', label: msg('MCP'), hint: msg('Tools from connected MCP servers') },
]

/** The editable fields of a saved profile. */
const pick = (p: Profile): Form => ({
  name: p.name,
  description: p.description,
  instructions: p.instructions,
  icon: p.icon,
  default_model_id: p.default_model_id,
  permission_levels: p.permission_levels,
  limits: p.limits,
  plan_review: p.plan_review,
  skill_mode: p.skill_mode,
  skill_ids: p.skill_ids,
  tool_groups: p.tool_groups ?? null,
})

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="mt-6">
      <h3 className="text-base font-semibold">{title}</h3>
      {hint && <p className="mb-2 text-xs text-muted">{hint}</p>}
      {children}
    </section>
  )
}

/** Create or edit an agent profile. `profile` null: a new one. */
export function ProfileDialog({ profile, onClose }: { profile: Profile | null; onClose: () => void }) {
  const save = useSaveProfile()
  const models = useModels()
  const skills = useSkills()
  const settings = useSettings()
  const [form, setForm] = useState<Form>(() => (profile ? pick(profile) : EMPTY))
  const set = (patch: Partial<Form>) => setForm({ ...form, ...patch })
  const globalLimits = settings.data?.permissions.limits ?? DEFAULT_LIMITS
  const usable = (models.data ?? []).filter((m) => m.enabled && m.provider_enabled && m.capabilities.tools)

  const submit = () => save.mutate({ id: profile?.id, body: form }, { onSuccess: onClose })

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()} className="md:w-[min(94vw,680px)]"
      title={profile ? t('Edit “{name}”', { name: profile.name }) : t('New agent profile')}
      description={t('A named agent setup: its instructions, model, permissions and skills.')}
      footer={
        <>
          {save.isError && <span className="mr-auto self-center text-sm text-error">{errorMessage(save.error)}</span>}
          <Button variant="ghost" onClick={onClose}>{t('Cancel')}</Button>
          <Button variant="primary" loading={save.isPending} disabled={!form.name.trim()} onClick={submit}>
            {profile ? t('Save') : t('Create profile')}
          </Button>
        </>
      }>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('Name')}>
          <Input value={form.name} maxLength={100} placeholder={t('e.g. Researcher')} onChange={(e) => set({ name: e.target.value })} />
        </Field>
        <Field label={t('Model')} hint={t("The chat's model picker still wins when set")}>
          <Select value={form.default_model_id ?? ''} onValueChange={(v) => set({ default_model_id: v || null })}
            options={[{ value: '', label: t('Agent default (Settings)') }, ...usable.map((m) => ({ value: m.id, label: m.display_name }))]} />
        </Field>
      </div>
      <div className="mt-4">
        <Field label={t('Description')}>
          <Input value={form.description} maxLength={500} placeholder={t('What this agent is for')}
            onChange={(e) => set({ description: e.target.value })} />
        </Field>
      </div>
      <div className="mt-4">
        <Field label={t('Instructions')} hint={t("Added to the agent's system prompt: role, style, rules, context about you.")}>
          <Textarea rows={6} value={form.instructions} maxLength={50_000}
            placeholder={t('You research topics thoroughly and cite your sources…')}
            onChange={(e) => set({ instructions: e.target.value })} />
        </Field>
      </div>

      <Section title={t('Permissions')} hint={t('Override the global permissions for runs with this profile. Changing them asks for your password.')}>
        <ProfilePermissions value={form.permission_levels} onChange={(permission_levels) => set({ permission_levels })} />
      </Section>

      <Section title={t('Plan review')}>
        <Select value={form.plan_review ?? ''} onValueChange={(v) => set({ plan_review: (v || null) as ProfileInput['plan_review'] })}
          options={[
            { value: '', label: settings.data?.permissions.plan_review === 'always' ? t('Same as Settings (review first)') : t('Same as Settings (off)') },
            { value: 'always', label: t('Review the plan before it acts') },
            { value: 'off', label: t('No plan review') },
          ]} />
      </Section>

      <Section title={t('Limits')}>
        <div className="mb-3 flex items-center justify-between gap-3 text-sm">
          <span>{t('Use custom limits for this profile')}</span>
          <Switch label={t('Custom limits')} checked={form.limits != null}
            onChange={(on) => set({ limits: on ? { ...DEFAULT_LIMITS, ...globalLimits } : null })} />
        </div>
        {form.limits && <LimitsFields value={form.limits} onChange={(limits) => set({ limits })} />}
      </Section>

      <Section title={t('Tools')}
        hint={t('Fewer tools make every request smaller and cheaper. Core files, the web and memory are always there.')}>
        <Select value={form.tool_groups === null ? 'all' : 'some'}
          onValueChange={(v) => set({ tool_groups: v === 'all' ? null : TOOL_GROUPS.map((g) => g.id) })}
          options={[
            { value: 'all', label: t('All tools') },
            { value: 'some', label: t('Only the groups selected below') },
          ]} />
        {form.tool_groups !== null && (
          <div className="mt-2 flex flex-col gap-1" data-testid="tool-groups">
            {TOOL_GROUPS.map((g) => {
              const on = form.tool_groups?.includes(g.id) ?? false
              return (
                <label key={g.id} className="flex items-start gap-2 rounded-control px-2 py-1.5 text-sm press-row">
                  <input type="checkbox" className="mt-0.5 accent-[var(--accent)]" checked={on}
                    onChange={(e) => {
                      const now = form.tool_groups ?? []
                      set({ tool_groups: e.target.checked ? [...now, g.id] : now.filter((id) => id !== g.id) })
                    }} />
                  <span>
                    <span className="font-medium">{t(g.label)}</span>
                    <span className="block text-xs text-muted">{t(g.hint)}</span>
                  </span>
                </label>
              )
            })}
          </div>
        )}
      </Section>

      <Section title={t('Skills')} hint={t('Skills the agent can load when a task calls for them.')}>
        <Select value={form.skill_mode} onValueChange={(v) => set({ skill_mode: v as ProfileInput['skill_mode'] })}
          options={[
            { value: 'all', label: t('All enabled skills') },
            { value: 'selected', label: t('Only the skills selected below') },
            { value: 'none', label: t('No skills') },
          ]} />
        {form.skill_mode === 'selected' && (
          <div className="mt-2 flex flex-col gap-1">
            {/* Only skills agents may load by themselves (the others are /commands only). */}
            {(skills.data ?? []).filter((s) => s.model_invocable).map((s) => (
              <label key={s.id} className="flex items-start gap-2 rounded-control px-2 py-1.5 text-sm press-row">
                <input type="checkbox" className="mt-0.5 accent-[var(--accent)]" checked={form.skill_ids.includes(s.id)}
                  onChange={(e) => set({ skill_ids: e.target.checked ? [...form.skill_ids, s.id] : form.skill_ids.filter((id) => id !== s.id) })} />
                <span>
                  <span className="font-medium">{s.name}</span>
                  {!s.enabled && <span className="text-subtle"> {t('(disabled)')}</span>}
                  <span className="block text-xs text-muted">{s.description}</span>
                </span>
              </label>
            ))}
            {skills.data?.every((s) => !s.model_invocable) && (
              <p className="text-sm text-muted">{t('No skills agents may load yet. Add some under Settings → Skills.')}</p>
            )}
          </div>
        )}
      </Section>
    </Dialog>
  )
}
