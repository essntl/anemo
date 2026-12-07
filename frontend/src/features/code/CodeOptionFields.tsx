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
import { useState } from 'react'
import { Select, type SelectOption } from '@/components/ui/Select'
import { Field, Input } from '@/components/ui/Input'
import { cn } from '@/lib/cn'
import { msg, t } from '@/lib/i18n'
import type { CodeEffort, CodeEngine, CodeModel, CodeOpenCodeModels, CodeSubagentModel } from './api'
import { AGY_MODELS, AGY_MODEL_LABELS, EFFORT_LABELS, MODEL_LABELS, shortModel } from './codeCommands'

const MODELS: CodeModel[] = ['opus', 'sonnet', 'haiku']
const EFFORTS: CodeEffort[] = ['low', 'medium', 'high', 'xhigh', 'max']
const SUBAGENTS: CodeSubagentModel[] = ['haiku', 'sonnet', 'opus']
const DEFAULT = msg('Default')

const CUSTOM_MODEL = '__custom__'
const HEADER_ANEMO = '__hdr_anemo__'
const HEADER_DEVICE = '__hdr_device__'

export const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/#[\]-]{0,199}$/

function openCodeKnownIds(models?: CodeOpenCodeModels): Set<string> {
  const ids = new Set<string>()
  for (const m of models?.anemo_models ?? []) ids.add(m.id)
  for (const m of models?.device_models ?? []) ids.add(m.id)
  return ids
}

function formatOpenCodeOption(m: { label: string; provider: string; local?: boolean }): string {
  const base = m.provider ? `${m.label} · ${m.provider}` : m.label
  return m.local ? `${base} (${t('local')})` : base
}

function modelOptions(
  none: string,
  engine: CodeEngine = 'claude',
  current?: string,
  openCodeModels?: CodeOpenCodeModels,
  allowCustom = false,
  loading = false,
): SelectOption[] {
  if (engine === 'antigravity') {
    const base: SelectOption[] = [{ value: '', label: none }, ...AGY_MODELS.map((m) => ({ value: m.slug, label: m.label }))]
    if (current && !AGY_MODEL_LABELS[current]) base.push({ value: current, label: current })
    return base
  }
  if (engine === 'opencode') {
    const out: SelectOption[] = [{ value: '', label: none }]
    const anemo = openCodeModels?.anemo_models ?? []
    const device = openCodeModels?.device_models ?? []
    const known = openCodeKnownIds(openCodeModels)
    if (anemo.length > 0) {
      out.push({ value: HEADER_ANEMO, label: t('Anemo Providers (secure proxy)'), disabled: true })
      for (const m of anemo) out.push({ value: m.id, label: formatOpenCodeOption(m) })
    }
    if (device.length > 0) {
      out.push({ value: HEADER_DEVICE, label: t('This computer (OpenCode)'), disabled: true })
      for (const m of device) out.push({ value: m.id, label: formatOpenCodeOption(m) })
    }
    if (current && !known.has(current) && (!allowCustom || loading)) {
      out.push({ value: current, label: shortModel(current) ?? current })
    }
    if (allowCustom) {
      out.push({ value: CUSTOM_MODEL, label: t('Custom model ID…') })
    }
    return out
  }
  return [{ value: '', label: none }, ...MODELS.map((m) => ({ value: m, label: MODEL_LABELS[m] }))]
}

function modelLabel(value: string, engine: CodeEngine = 'claude', openCodeModels?: CodeOpenCodeModels): string {
  if (engine === 'antigravity') return AGY_MODEL_LABELS[value] ?? value
  if (engine === 'opencode') {
    const all = [...(openCodeModels?.anemo_models ?? []), ...(openCodeModels?.device_models ?? [])]
    const found = all.find((m) => m.id === value)
    return found ? found.label : (shortModel(value) ?? value)
  }
  return MODEL_LABELS[value] ?? value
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
  openCodeModels?: CodeOpenCodeModels
  openCodeModelsLoading?: boolean
  /** Commit typed custom OpenCode model IDs on blur/Enter instead of every keystroke (Settings auto-save). */
  commitCustomOnBlur?: boolean
}

export function CodeOptionFields(p: CodeOptionValues) {
  const engine = p.engine ?? 'claude'
  const isAgy = engine === 'antigravity'
  const isOpenCode = engine === 'opencode'
  const hideSubagents = isAgy || isOpenCode
  const none = t(DEFAULT)

  const known = isOpenCode ? openCodeKnownIds(p.openCodeModels) : null
  const [customOpen, setCustomOpen] = useState(false)
  const [customDraft, setCustomDraft] = useState<string | null>(null)
  const isUnknownCustom = Boolean(isOpenCode && p.model && !p.openCodeModelsLoading && known && !known.has(p.model))
  const showCustomInput = isOpenCode && (customOpen || isUnknownCustom)
  const selectValue = showCustomInput ? CUSTOM_MODEL : p.model
  const inputValue = p.commitCustomOnBlur && customDraft !== null ? customDraft : p.model
  const badCustom = showCustomInput && inputValue.trim() !== '' && !MODEL_ID_RE.test(inputValue.trim())

  const commitDraft = (raw: string) => {
    const trimmed = raw.trim()
    setCustomDraft(null)
    if (trimmed !== '' && !MODEL_ID_RE.test(trimmed)) return
    if (trimmed !== p.model) p.onModel(trimmed)
  }

  return (
    <div className="space-y-2">
      <div className={cn('grid grid-cols-1 gap-3', hideSubagents ? 'sm:grid-cols-2' : 'sm:grid-cols-3')}>
        <Field label={t('Model')}>
          <Select aria-label={t('Model')} value={selectValue} disabled={p.disabled}
            onValueChange={(v) => {
              if (v === CUSTOM_MODEL) {
                setCustomOpen(true)
                if (known?.has(p.model)) {
                  setCustomDraft('')
                  if (!p.commitCustomOnBlur) p.onModel('')
                }
                return
              }
              setCustomOpen(false)
              setCustomDraft(null)
              p.onModel(v as '' | CodeModel)
            }}
            options={modelOptions(none, engine, p.model, p.openCodeModels, isOpenCode, p.openCodeModelsLoading)} />
        </Field>
        {p.options && (
          <>
            <Field label={t('Effort')}>
              <Select aria-label={t('Effort')} value={p.effort} disabled={p.disabled} onValueChange={(v) => p.onEffort(v as '' | CodeEffort)}
                options={effortOptions(none)} />
            </Field>
            {!hideSubagents && (
              <Field label={t('Sub-agents')}>
                <Select aria-label={t('Sub-agents’ model')} value={p.subagents} disabled={p.disabled}
                  onValueChange={(v) => p.onSubagents(v as '' | CodeSubagentModel)} options={subagentOptions(none)} />
              </Field>
            )}
          </>
        )}
      </div>
      {showCustomInput && (
        <Field label={t('Custom OpenCode model ID')}
          error={badCustom ? t('Use provider/model format with letters, digits, dots, colons, slashes, dashes or underscores.') : undefined}>
          <Input
            aria-label={t('Custom OpenCode model ID')}
            value={inputValue}
            disabled={p.disabled}
            maxLength={200}
            placeholder={t('provider/model (e.g. ollama/qwen3-coder:30b)')}
            onChange={(e) => {
              if (p.commitCustomOnBlur) setCustomDraft(e.target.value)
              else p.onModel(e.target.value)
            }}
            onBlur={(e) => { if (p.commitCustomOnBlur) commitDraft(e.target.value) }}
            onKeyDown={(e) => {
              if (p.commitCustomOnBlur && e.key === 'Enter') {
                e.preventDefault()
                commitDraft(e.currentTarget.value)
              }
            }}
          />
        </Field>
      )}
      {isOpenCode && p.openCodeModelsLoading && (
        <p className="text-xs text-muted">
          {p.deviceName
            ? t('Loading models from Anemo Providers and {device}…', { device: p.deviceName })
            : t('Loading OpenCode models…')}
        </p>
      )}
      {isOpenCode && !p.openCodeModelsLoading && p.openCodeModels?.device_error && p.deviceName && (
        <p className="text-xs text-muted">
          {t('Could not list OpenCode models on {device}: {error}', { device: p.deviceName, error: p.openCodeModels.device_error })}
        </p>
      )}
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
export function CodeOptionPills({ value, onChange, options, engine = 'claude', disabled, openCodeModels }: {
  value: CodeOptionChoice
  onChange: (v: CodeOptionChoice) => void
  options: boolean
  engine?: CodeEngine
  disabled?: boolean
  openCodeModels?: CodeOpenCodeModels
}) {
  const hideSubagents = engine === 'antigravity' || engine === 'opencode'
  const same = t('as before')
  const none = t(DEFAULT)
  const pick = <K extends keyof CodeOptionChoice>(key: K) => (v: string) =>
    onChange({ ...value, [key]: v === SAME ? undefined : (v as CodeOptionChoice[K]) })
  const shown = (v: string | undefined) => (v === undefined ? SAME : v)
  const withSame = (list: SelectOption[]): SelectOption[] => [{ value: SAME, label: same }, ...list]
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5" data-testid="code-option-pills">
      <Select variant="pill" aria-label={t('Model')} disabled={disabled} value={shown(value.model)} onValueChange={pick('model')}
        display={<span className="truncate">{t('Model')}: {value.model === undefined ? same : value.model ? modelLabel(value.model, engine, openCodeModels) : none}</span>}
        options={withSame(modelOptions(none, engine, value.model || undefined, openCodeModels, false))} />
      {options && (
        <>
          <Select variant="pill" aria-label={t('Effort')} disabled={disabled} value={shown(value.effort)} onValueChange={pick('effort')}
            display={<span className="truncate">{t('Effort')}: {value.effort === undefined ? same : value.effort ? t(EFFORT_LABELS[value.effort]) : none}</span>}
            options={withSame(effortOptions(none))} />
          {!hideSubagents && (
            <Select variant="pill" aria-label={t('Sub-agents’ model')} disabled={disabled} value={shown(value.subagent_model)} onValueChange={pick('subagent_model')}
              display={<span className="truncate">{t('Sub-agents')}: {value.subagent_model === undefined ? same : value.subagent_model ? MODEL_LABELS[value.subagent_model] : none}</span>}
              options={withSame(subagentOptions(none))} />
          )}
        </>
      )}
    </div>
  )
}
