import { useState } from 'react'
import { errorMessage } from '@/api/client'
import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { Field, Input } from '@/components/ui/Input'
import { Switch } from '@/components/ui/Switch'
import { useSettings } from '@/features/settings/api'
import { type Model, useUpdateModel } from '../api'
import { msg, t } from '@/lib/i18n'

/** What each switch means, in the order shown. Embedding models are a different kind
 *  of model, so that is not a switch here. */
const OPTIONS: { key: string; label: string; hint: string }[] = [
  { key: 'tools', label: msg('Tools'), hint: msg('Needed for Agent mode and for remembering things in chats.') },
  { key: 'vision', label: msg('Vision'), hint: msg('Can look at images you attach.') },
  { key: 'pdf', label: 'PDF', hint: msg('Reads PDF files directly. When off, their text is extracted first.') },
  { key: 'reasoning', label: msg('Reasoning'), hint: msg('Thinks before answering, where the provider supports it.') },
  { key: 'structured_output', label: msg('JSON output'), hint: msg('Can be made to answer in a fixed JSON shape.') },
  { key: 'image_generation', label: msg('Image generation'), hint: msg('Makes pictures (for the generate_image tool, chosen under Default models).') },
]

const toThousands = (tokens: number | null | undefined): string =>
  tokens != null ? String(Math.round(tokens / 1000)) : ''

function parseThousands(raw: string, min: number, max: number): { ok: true; value: number | null } | { ok: false } {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: true, value: null }
  const n = Number(trimmed)
  if (!Number.isFinite(n) || n < min || n > max) return { ok: false }
  return { ok: true, value: Math.round(n * 1000) }
}

/**
 * Per-model settings: context window, compaction point, compact toolset, and capabilities.
 * Switches save right away; numeric context fields save together via the footer button.
 */
export function CapabilityDialog({ model, onOpenChange }: { model: Model; onOpenChange: (open: boolean) => void }) {
  const update = useUpdateModel()
  const settings = useSettings()
  const globalCompactK = settings.data?.chat.compact_at_tokens
    ? Math.round(settings.data.chat.compact_at_tokens / 1000)
    : null

  const [ctxText, setCtxText] = useState(() => toThousands(model.context_window))
  const [outText, setOutText] = useState(() => toThousands(model.max_output))
  const [compactText, setCompactText] = useState(() => toThousands(model.compact_at_tokens))

  const ctx = parseThousands(ctxText, 1, 10_000)
  const out = parseThousands(outText, 1, 1_000)
  const compact = parseThousands(compactText, 4, 2_000)
  const valid = ctx.ok && out.ok && compact.ok

  const dirty =
    ctxText.trim() !== toThousands(model.context_window) ||
    outText.trim() !== toThousands(model.max_output) ||
    compactText.trim() !== toThousands(model.compact_at_tokens)

  const saveLimits = () => {
    if (!ctx.ok || !out.ok || !compact.ok) return
    update.mutate(
      {
        id: model.id,
        body: {
          context_window: ctx.value,
          max_output: out.value,
          compact_at_tokens: compact.value,
        },
      },
      { onSuccess: () => onOpenChange(false) },
    )
  }

  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title={t('Settings for {name}', { name: model.display_name })}
      description={t('Capabilities, context window, compaction and tool loading for this model.')}
      footer={
        dirty ? (
          <>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>{t('Cancel')}</Button>
            <Button variant="primary" disabled={!valid} loading={update.isPending} onClick={saveLimits}>{t('Save')}</Button>
          </>
        ) : (
          <Button variant="primary" onClick={() => onOpenChange(false)}>{t('Done')}</Button>
        )
      }
    >
      <div className="mt-4 flex flex-col gap-5">
        <section className="flex flex-col gap-3">
          <h3 className="text-sm font-semibold">{t('Context & compaction')}</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('Context window (thousands of tokens)')} hint={t('Leave empty if unknown (Anemo assumes 32k).')}>
              <Input
                type="number"
                inputMode="numeric"
                min={1}
                max={10000}
                placeholder={t('e.g. 256')}
                value={ctxText}
                aria-invalid={!ctx.ok}
                onChange={(e) => setCtxText(e.target.value)}
              />
            </Field>
            <Field label={t('Max output (thousands of tokens)')} hint={t('Leave empty for the default (8k).')}>
              <Input
                type="number"
                inputMode="numeric"
                min={1}
                max={1000}
                placeholder={t('e.g. 16')}
                value={outText}
                aria-invalid={!out.ok}
                onChange={(e) => setOutText(e.target.value)}
              />
            </Field>
          </div>
          <Field
            label={t('Compact at (thousands of tokens)')}
            hint={
              globalCompactK
                ? t('Between 4 and 2000. Leave empty to use the global setting ({n}k).', { n: String(globalCompactK) })
                : t('Between 4 and 2000. Leave empty to use the global setting.')
            }
          >
            <Input
              type="number"
              inputMode="numeric"
              min={4}
              max={2000}
              placeholder={globalCompactK ? t('{n} (global)', { n: String(globalCompactK) }) : t('Global setting')}
              value={compactText}
              aria-invalid={!compact.ok}
              onChange={(e) => setCompactText(e.target.value)}
            />
          </Field>
        </section>

        <section className="flex flex-col gap-3 border-t border-border pt-4">
          <h3 className="text-sm font-semibold">{t('Tools')}</h3>
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">{t('Compact toolset')}</div>
              <div className="text-xs text-muted">
                {t('Keep everyday tools direct and load extra or MCP tools on demand via use_tool. Cuts prompt size without breaking prompt caching — best for local models.')}
              </div>
            </div>
            <Switch
              label={t('Compact toolset for {name}', { name: model.display_name })}
              checked={Boolean(model.compact_tools)}
              disabled={update.isPending}
              onChange={(on) => update.mutate({ id: model.id, body: { compact_tools: on } })}
            />
          </div>
        </section>

        <section className="flex flex-col gap-3 border-t border-border pt-4">
          <div>
            <h3 className="text-sm font-semibold">{t('Capabilities')}</h3>
            <p className="text-xs text-muted">
              {t("Anemo only uses a feature the model is marked as having. Change these if the provider's model can do more, or less, than shown.")}
            </p>
          </div>
          {OPTIONS.map((option) => (
            <div key={option.key} className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium">{t(option.label)}</div>
                <div className="text-xs text-muted">{t(option.hint)}</div>
              </div>
              <Switch
                label={t('{capability} for {name}', { capability: t(option.label), name: model.display_name })}
                checked={Boolean(model.capabilities[option.key])}
                disabled={update.isPending}
                onChange={(on) => update.mutate({ id: model.id, body: { capabilities: { [option.key]: on } } })}
              />
            </div>
          ))}
        </section>
      </div>
      {update.isError && <p className="mt-3 text-sm text-error">{errorMessage(update.error)}</p>}
    </Dialog>
  )
}
