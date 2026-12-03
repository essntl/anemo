/**
 * What a Claude Code job runs with (docs/specs/45-code-commands.md §3): the model, the effort
 * (--effort) and the sub-agents' model (CLAUDE_CODE_SUBAGENT_MODEL). "Default" is Claude
 * Code's own setting on the computer. Effort and the sub-agents' model need Anemo Desktop
 * 1.11.0 (`options`): an older one shows only the model, with a line saying why.
 *
 *  - `CodeOptionFields`: three labelled fields, side by side from `sm` up (the New job
 *    dialog, the device's defaults).
 *  - `CodeOptionPills`: three small pills that wrap (the follow-up box), where the first
 *    choice is "as before" (the thread's options stay).
 */
import { Select } from '@/components/ui/Select'
import { Field } from '@/components/ui/Input'
import { cn } from '@/lib/cn'
import { msg, t } from '@/lib/i18n'
import type { CodeEffort, CodeEngine, CodeModel, CodeSubagentModel } from './api'
import { AGY_MODELS, AGY_MODEL_LABELS, EFFORT_LABELS, MODEL_LABELS } from './codeCommands'

const MODELS: CodeModel[] = ['opus', 'sonnet', 'haiku']
const EFFORTS: CodeEffort[] = ['low', 'medium', 'high', 'xhigh', 'max']
const SUBAGENTS: CodeSubagentModel[] = ['haiku', 'sonnet', 'opus']
const DEFAULT = msg('Default')

function modelOptions(none: string, engine: CodeEngine = 'claude', current?: string) {
  if (engine === 'antigravity') {
    const base = [{ value: '', label: none }, ...AGY_MODELS.map((m) => ({ value: m.slug, label: m.label }))]
    if (current && !AGY_MODEL_LABELS[current]) base.push({ value: current, label: current })
    return base
  }
  return [{ value: '', label: none }, ...MODELS.map((m) => ({ value: m, label: MODEL_LABELS[m] }))]
}
function modelLabel(value: string, engine: CodeEngine = 'claude'): string {
  return engine === 'antigravity' ? (AGY_MODEL_LABELS[value] ?? value) : (MODEL_LABELS[value] ?? value)
}
function effortOptions(none: string) {
  return [{ value: '', label: none }, ...EFFORTS.map((e) => ({ value: e, label: t(EFFORT_LABELS[e]) }))]
}
function subagentOptions(none: string) {
  return [{ value: '', label: none }, ...SUBAGENTS.map((m) => ({ value: m, label: MODEL_LABELS[m] }))]
}

export interface CodeOptionValues {
  engine?: CodeEngine
  model: '' | CodeModel
  onModel: (v: '' | CodeModel) => void
  effort: '' | CodeEffort
  onEffort: (v: '' | CodeEffort) => void
  subagents: '' | CodeSubagentModel
  onSubagents: (v: '' | CodeSubagentModel) => void
  /** The computer takes effort and the sub-agents' model (Anemo Desktop 1.11.0). */
  options: boolean
  deviceName?: string
  disabled?: boolean
}

export function CodeOptionFields(p: CodeOptionValues) {
  const engine = p.engine ?? 'claude'
  const isAgy = engine === 'antigravity'
  const none = t(DEFAULT)
  return (
    <div className="space-y-1.5">
      <div className={cn('grid grid-cols-1 gap-3', isAgy ? 'sm:grid-cols-2' : 'sm:grid-cols-3')}>
        <Field label={t('Model')}>
          <Select aria-label={t('Model')} value={p.model} disabled={p.disabled} onValueChange={(v) => p.onModel(v as '' | CodeModel)}
            options={modelOptions(none, engine, p.model)} />
        </Field>
        {p.options && (
          <>
            <Field label={t('Effort')}>
              <Select aria-label={t('Effort')} value={p.effort} disabled={p.disabled} onValueChange={(v) => p.onEffort(v as '' | CodeEffort)}
                options={effortOptions(none)} />
            </Field>
            {!isAgy && (
              <Field label={t('Sub-agents')}>
                <Select aria-label={t('Sub-agents’ model')} value={p.subagents} disabled={p.disabled}
                  onValueChange={(v) => p.onSubagents(v as '' | CodeSubagentModel)} options={subagentOptions(none)} />
              </Field>
            )}
          </>
        )}
      </div>
      {!p.options && p.deviceName && (
        <p className="text-xs text-muted">
          {t('Effort and the sub-agents’ model need Anemo Desktop 1.11.0 or later on {device}.', { device: p.deviceName })}
        </p>
      )}
    </div>
  )
}

/** A choice the follow-up box makes: undefined keeps the thread's. */
export interface CodeOptionChoice {
  model?: '' | CodeModel
  effort?: '' | CodeEffort
  subagent_model?: '' | CodeSubagentModel
}

const SAME = '='

/** The follow-up box's options: "as before" first; a choice is sent with the next message. */
export function CodeOptionPills({ value, onChange, options, engine = 'claude', disabled }: {
  value: CodeOptionChoice; onChange: (v: CodeOptionChoice) => void; options: boolean; engine?: CodeEngine; disabled?: boolean
}) {
  const isAgy = engine === 'antigravity'
  const same = t('as before')
  const none = t(DEFAULT)
  const pick = <K extends keyof CodeOptionChoice>(key: K) => (v: string) =>
    onChange({ ...value, [key]: v === SAME ? undefined : (v as CodeOptionChoice[K]) })
  const shown = (v: string | undefined) => (v === undefined ? SAME : v)
  const withSame = (list: { value: string; label: string }[]) => [{ value: SAME, label: same }, ...list]
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5" data-testid="code-option-pills">
      <Select variant="pill" aria-label={t('Model')} disabled={disabled} value={shown(value.model)} onValueChange={pick('model')}
        display={<span className="truncate">{t('Model')}: {value.model === undefined ? same : value.model ? modelLabel(value.model, engine) : none}</span>}
        options={withSame(modelOptions(none, engine, value.model || undefined))} />
      {options && (
        <>
          <Select variant="pill" aria-label={t('Effort')} disabled={disabled} value={shown(value.effort)} onValueChange={pick('effort')}
            display={<span className="truncate">{t('Effort')}: {value.effort === undefined ? same : value.effort ? t(EFFORT_LABELS[value.effort]) : none}</span>}
            options={withSame(effortOptions(none))} />
          {!isAgy && (
            <Select variant="pill" aria-label={t('Sub-agents’ model')} disabled={disabled} value={shown(value.subagent_model)} onValueChange={pick('subagent_model')}
              display={<span className="truncate">{t('Sub-agents')}: {value.subagent_model === undefined ? same : value.subagent_model ? MODEL_LABELS[value.subagent_model] : none}</span>}
              options={withSame(subagentOptions(none))} />
          )}
        </>
      )}
    </div>
  )
}
