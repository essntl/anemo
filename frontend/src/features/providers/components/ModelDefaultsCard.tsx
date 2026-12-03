import { useState } from 'react'
import { errorMessage } from '@/api/client'
import { Button } from '@/components/ui/Button'
import { Card, CardBody, CardHeader } from '@/components/ui/Card'
import { Select } from '@/components/ui/Select'
import { type Model, type ModelDefaults, useSaveModelDefaults } from '../api'
import { msg, t } from '@/lib/i18n'

type TaskKey = Exclude<keyof ModelDefaults, 'fallbacks' | 'reasoning_effort'>

/** Tasks that need a model of their own kind: never the chat model. */
const OWN_KIND = new Set<TaskKey>(['embeddings', 'transcription', 'image'])
/** Tasks the Antigravity subscription provider permits (matches backend registry). */
const AGY_TASKS = new Set<TaskKey>(['chat', 'agent', 'automation'])

const TASKS: { key: TaskKey; label: string; hint: string; needs?: string }[] = [
  { key: 'chat', label: msg('Chat'), hint: msg('Normal conversations. Other tasks fall back to this.') },
  { key: 'agent', label: msg('Agent'), hint: msg('Autonomous work with tools.'), needs: 'tools' },
  { key: 'title', label: msg('Titles'), hint: msg('Naming conversations. A small, fast model is ideal.') },
  { key: 'summarization', label: msg('Summaries'), hint: msg('Compacting long conversations and documents.') },
  { key: 'memory', label: msg('Memory'), hint: msg('Extracting memories from conversations.') },
  { key: 'background', label: msg('Background tasks'), hint: msg('Indexing and other housekeeping; titles, summaries and memory use it when they have no model of their own.') },
  { key: 'inline', label: msg('Inline & formatting'), hint: msg('Anemo Companion: translate and explain on web pages, and formatting what it saves. A fast model is ideal.') },
  { key: 'automation', label: msg('Automations'), hint: msg('Scheduled agent jobs.'), needs: 'tools' },
  { key: 'embeddings', label: msg('Embeddings'), hint: msg('Semantic search and memory retrieval.'), needs: 'embeddings' },
  { key: 'transcription', label: msg('Transcription'), hint: msg('Dictation: turns what you say into text (Whisper, gpt-4o-transcribe, …).'), needs: 'transcription' },
  { key: 'dictation', label: msg('Dictation clean-up'), hint: msg('Tidies dictated text: fillers out, structure in. A fast model is ideal.') },
  { key: 'image', label: msg('Image generation'), hint: msg('Makes the pictures the assistant draws for you (gpt-image, Gemini image models, …). Any chat model can ask for one.'), needs: 'image_generation' },
]

// Parent re-mounts this card (via `key`) when the saved defaults change.
export function ModelDefaultsCard({ initial, models }: { initial: ModelDefaults; models: Model[] }) {
  const save = useSaveModelDefaults()
  const [form, setForm] = useState<ModelDefaults>(initial)
  const dirty = JSON.stringify(form) !== JSON.stringify(initial)
  const enabled = models.filter((m) => m.enabled)
  const chatIsAgy = Boolean(form.chat && enabled.some((m) => m.id === form.chat && m.provider_type === 'antigravity'))

  return (
    <Card>
      <CardHeader
        title={t('Default models')}
        description={t('Choose which model handles each kind of work. Leave a task on “Use chat model” to share it.')}
      />
      <CardBody className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
        {chatIsAgy && (
          <p className="rounded-control bg-surface-2 px-3 py-2 text-xs text-muted sm:col-span-2">
            {t('Google AI subscription (Antigravity) models are only used for chat, agent runs and automations. Choose another provider’s model for background tasks (titles, summaries, memory) if you want those.')}
          </p>
        )}
        {TASKS.map((task) => {
          const options = enabled.filter((m) => {
            if (m.provider_type === 'antigravity' && !AGY_TASKS.has(task.key)) return false
            return OWN_KIND.has(task.key)
              ? m.capabilities[task.needs ?? task.key]
              : m.capabilities.chat !== false && (!task.needs || m.capabilities[task.needs])
          })
          return (
            <div key={task.key}>
              <span className="mb-1 block text-sm font-medium">{t(task.label)}</span>
              <Select
                aria-label={t(task.label)}
                value={form[task.key] ?? ''}
                onValueChange={(v) => setForm({ ...form, [task.key]: v || null })}
                options={[
                  {
                    value: '',
                    label: task.key === 'chat' ? t('Not set')
                      : task.key === 'embeddings' ? t('Not set (disables semantic search)')
                        : task.key === 'transcription' ? t('Not set (no dictation)')
                          : task.key === 'image' ? t('Not set (no image generation)') : t('Use chat model'),
                  },
                  ...options.map((m) => ({ value: m.id, label: `${m.display_name} — ${m.provider_name}` })),
                ]}
              />
              <span className="mt-1 block text-xs text-muted">{t(task.hint)}</span>
            </div>
          )
        })}
        <div className="flex items-center gap-3 sm:col-span-2">
          <Button variant="primary" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate(form)}>
            {t('Save defaults')}
          </Button>
          {save.isError && <span className="text-sm text-error">{errorMessage(save.error)}</span>}
          {save.isSuccess && !dirty && <span className="text-sm text-success">{t('Saved')}</span>}
        </div>
      </CardBody>
    </Card>
  )
}
