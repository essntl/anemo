import { useCallback } from 'react'
import { keepPreviousData, type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type Schemas, unwrap } from '@/api/client'
import { type AllSettings, settingsKey, useSettings } from '@/features/settings/api'

export type Conversation = Schemas['ConversationOut']
export type ChatMessage = Schemas['MessageOut']
export type Turn = Schemas['TurnOut']
export type QuestionMark = Schemas['QuestionMark']

export const conversationsKey = ['conversations'] as const
export const conversationKey = (id: string) => ['conversation', id] as const
export const messagesKey = (id: string) => ['messages', id] as const

/** What a list of chats can be narrowed down by (all optional). */
export interface ChatFilters {
  projectId?: string | null
  /** Only chats that are in no project. */
  noProject?: boolean
  tag?: string
  favorite?: boolean
  archived?: boolean
  sort?: 'recent' | 'created' | 'oldest' | 'title'
  /** Last active at or after / before this instant (ISO). */
  activeAfter?: string
  activeBefore?: string
  limit?: number
  offset?: number
}

function listQuery(q: string, f: ChatFilters) {
  return {
    ...(q ? { q } : {}),
    ...(f.projectId ? { project_id: f.projectId } : {}),
    ...(f.noProject ? { no_project: true } : {}),
    ...(f.tag ? { tag: f.tag } : {}),
    ...(f.favorite ? { favorite: true } : {}),
    ...(f.archived ? { archived: true } : {}),
    ...(f.sort ? { sort: f.sort } : {}),
    ...(f.activeAfter ? { active_after: f.activeAfter } : {}),
    ...(f.activeBefore ? { active_before: f.activeBefore } : {}),
    ...(f.limit ? { limit: f.limit } : {}),
    ...(f.offset ? { offset: f.offset } : {}),
  }
}

/** Chats matching a search text and filters. `enabled: false` waits (e.g. a closed picker). */
export function useConversations(q: string, filters: ChatFilters = {}, enabled = true) {
  const query = listQuery(q, filters)
  return useQuery({
    queryKey: [...conversationsKey, query],
    // The last list stays while another one loads: no blank frame (spec 30 §3).
    placeholderData: keepPreviousData,
    enabled,
    queryFn: async () => unwrap(await api.GET('/api/conversations', { params: { query } })),
  })
}

/** Every tag used on a chat, with how many chats have it. */
export function useChatTags() {
  return useQuery({
    queryKey: [...conversationsKey, 'tags'],
    queryFn: async () => unwrap(await api.GET('/api/conversations/tags')),
  })
}

const conversationQuery = (id: string) => ({
  queryKey: conversationKey(id),
  queryFn: async () =>
    unwrap(await api.GET('/api/conversations/{conversation_id}', { params: { path: { conversation_id: id } } })),
})

const messagesQuery = (id: string) => ({
  queryKey: messagesKey(id),
  queryFn: async () =>
    unwrap(await api.GET('/api/conversations/{conversation_id}/messages', { params: { path: { conversation_id: id } } })),
})

export function useConversation(id: string) {
  return useQuery(conversationQuery(id))
}

export function useMessages(id: string) {
  return useQuery(messagesQuery(id))
}

/** Loads a chat before it is opened (the sidebar, on hover or focus), so opening it
 * shows its messages at once instead of an empty page first. Recent data is kept. */
export function usePrefetchChat(): (id: string) => void {
  const qc = useQueryClient()
  return useCallback((id: string) => {
    void qc.prefetchQuery({ ...conversationQuery(id), staleTime: 30_000 })
    void qc.prefetchQuery({ ...messagesQuery(id), staleTime: 30_000 })
  }, [qc])
}

/**
 * Loads what a chat shows when it opens: the conversation, its messages and the Chats panel's
 * list (`listFilters`: the project chip's), from the cache when they are there. Resolves when
 * they are, or after `limitMs` at the most (the chat route's loader: the page changes with
 * the chat complete, not filling in after its transition).
 */
export async function prepareChat(
  qc: QueryClient,
  id: string,
  listFilters: ChatFilters,
  // What else to load once the conversation is known (its running turn's steps: the loader's).
  more: (conversation: Conversation) => Promise<unknown> = async () => undefined,
  limitMs = 300,
): Promise<void> {
  const query = listQuery('', listFilters)
  const loads = Promise.all([
    qc.ensureQueryData(conversationQuery(id)).then(more),
    qc.ensureQueryData(messagesQuery(id)),
    qc.ensureQueryData({ queryKey: [...conversationsKey, query], queryFn: async () => unwrap(await api.GET('/api/conversations', { params: { query } })) }),
  ]).catch(() => undefined)
  await Promise.race([loads, new Promise((resolve) => setTimeout(resolve, limitMs))])
}

/**
 * A new chat; in a project it starts with the project's default model and agent profile.
 * A temporary one is deleted five minutes after its last message unless it is kept.
 */
export async function createConversation(modelId: string | null, projectId: string | null = null, temporary = false): Promise<Conversation> {
  return unwrap(await api.POST('/api/conversations', { body: { model_id: modelId, project_id: projectId, temporary } }))
}

/** Puts the new messages and the active run into the cache so the UI updates at once. */
function useApplyTurn() {
  const qc = useQueryClient()
  return (conversationId: string, turn: Turn) => {
    qc.setQueryData<ChatMessage[]>(messagesKey(conversationId), (old = []) => {
      const withoutReplaced = old.filter((m) => m.id !== turn.assistant_message.id)
      return [...withoutReplaced, ...(turn.user_message ? [turn.user_message] : []), turn.assistant_message]
    })
    qc.setQueryData<Conversation>(conversationKey(conversationId), (old) =>
      old ? { ...old, active_run_id: turn.run_id } : old,
    )
    void qc.invalidateQueries({ queryKey: conversationsKey })
  }
}

export type ReasoningEffort = Schemas['ModelDefaults']['reasoning_effort']

/** The level on the reasoning slider: the saved default (Settings > Models). Sent with
 *  every message, so an answer thinks as hard as the slider says even while the change
 *  is still being saved. Undefined until the settings are loaded (the server's default). */
function chosenEffort(qc: QueryClient): ReasoningEffort | undefined {
  return qc.getQueryData<AllSettings>(settingsKey)?.models.reasoning_effort
}

/**
 * The reasoning effort for chats and its setter. A change shows at once (optimistic)
 * and is saved as the default in Settings > Models; a failed save puts it back.
 */
export function useReasoningEffort() {
  const qc = useQueryClient()
  const settings = useSettings()
  const save = useMutation({
    mutationFn: async (body: Schemas['ModelDefaults']) =>
      unwrap(await api.PUT('/api/settings/models', { body })),
    onMutate: async (body) => {
      await qc.cancelQueries({ queryKey: settingsKey })
      const before = qc.getQueryData<AllSettings>(settingsKey)
      qc.setQueryData<AllSettings>(settingsKey, (old) => (old ? { ...old, models: body } : old))
      return { before }
    },
    onError: (_err, _body, context) => {
      if (context?.before) qc.setQueryData(settingsKey, context.before)
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: settingsKey }),
  })
  const models = settings.data?.models
  return {
    value: models?.reasoning_effort ?? 'medium',
    ready: models !== undefined,
    error: save.error,
    set: (level: ReasoningEffort) => {
      if (models && level !== models.reasoning_effort) save.mutate({ ...models, reasoning_effort: level })
    },
  }
}

export function useSendTurn() {
  const apply = useApplyTurn()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (v: {
      conversationId: string
      text: string
      modelId: string | null
      attachmentIds?: string[]
      /** Other chats given to the model as context for this message. */
      referenceIds?: string[]
      mode?: 'chat' | 'agent'
      profileId?: string | null
      /** The skill chosen with / to answer this message with. */
      skillId?: string | null
    }) =>
      unwrap(
        await api.POST('/api/conversations/{conversation_id}/turns', {
          params: { path: { conversation_id: v.conversationId } },
          body: {
            text: v.text,
            model_id: v.modelId,
            attachment_ids: v.attachmentIds ?? [],
            reference_ids: v.referenceIds ?? [],
            mode: v.mode ?? 'chat',
            profile_id: v.profileId ?? null,
            skill_id: v.skillId ?? null,
            reasoning_effort: chosenEffort(qc),
          },
        }),
      ),
    onSuccess: (turn, v) => apply(v.conversationId, turn),
  })
}

export const contextKey = (id: string) => ['conversation-context', id] as const
export type ChatContext = Schemas['ContextOut']

/** How big the chat's history is for the model, and when it is compacted. */
export function useChatContext(conversationId: string | null) {
  return useQuery({
    queryKey: contextKey(conversationId ?? ''),
    queryFn: async () =>
      unwrap(
        await api.GET('/api/conversations/{conversation_id}/context', {
          params: { path: { conversation_id: conversationId ?? '' } },
        }),
      ),
    enabled: Boolean(conversationId),
  })
}

/** `/compact [focus]`: the chat's model summarizes the chat so far (a run of its own). */
export function useCompact() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (v: { conversationId: string; focus: string | null }) =>
      unwrap(
        await api.POST('/api/conversations/{conversation_id}/compact', {
          params: { path: { conversation_id: v.conversationId } },
          body: { focus: v.focus },
        }),
      ),
    onSuccess: (out, v) => {
      qc.setQueryData<ChatMessage[]>(messagesKey(v.conversationId), (old = []) => [...old, out.message])
      qc.setQueryData<Conversation>(conversationKey(v.conversationId), (old) =>
        old ? { ...old, active_run_id: out.run_id } : old,
      )
    },
  })
}

export function useRegenerate() {
  const apply = useApplyTurn()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (v: { conversationId: string; modelId: string | null }) =>
      unwrap(
        await api.POST('/api/conversations/{conversation_id}/regenerate', {
          params: {
            path: { conversation_id: v.conversationId },
            query: { ...(v.modelId ? { model_id: v.modelId } : {}), reasoning_effort: chosenEffort(qc) },
          },
        }),
      ),
    onSuccess: (turn, v) => apply(v.conversationId, turn),
  })
}

/** Show another answer to the last message; the chat goes on from the one shown. */
export function useSelectVersion() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (v: { conversationId: string; messageId: string; version: number }) =>
      unwrap(
        await api.POST('/api/conversations/{conversation_id}/messages/{message_id}/version', {
          params: { path: { conversation_id: v.conversationId, message_id: v.messageId } },
          body: { version: v.version },
        }),
      ),
    onSuccess: (message, v) => {
      qc.setQueryData<ChatMessage[]>(messagesKey(v.conversationId), (old) =>
        old?.map((m) => (m.id === message.id ? { ...m, ...message, attachments: m.attachments } : m)),
      )
    },
  })
}

export function useCancelRun() {
  return useMutation({
    mutationFn: async (runId: string) =>
      unwrap(await api.POST('/api/runs/{run_id}/cancel', { params: { path: { run_id: runId } } })),
  })
}

export function useUpdateConversation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (v: { id: string; body: Schemas['ConversationPatch'] }) =>
      unwrap(
        await api.PATCH('/api/conversations/{conversation_id}', {
          params: { path: { conversation_id: v.id } },
          body: v.body,
        }),
      ),
    onSuccess: (conv) => {
      qc.setQueryData(conversationKey(conv.id), conv)
      void qc.invalidateQueries({ queryKey: conversationsKey })
    },
  })
}

export function useDeleteConversation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) =>
      unwrap(await api.DELETE('/api/conversations/{conversation_id}', { params: { path: { conversation_id: id } } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: conversationsKey }),
  })
}

/** Change the last message you sent and have it answered again. */
export function useEditLast() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (v: { conversationId: string; text: string; modelId: string | null }) =>
      unwrap(
        await api.POST('/api/conversations/{conversation_id}/edit-last', {
          params: { path: { conversation_id: v.conversationId } },
          body: { text: v.text, model_id: v.modelId, reasoning_effort: chosenEffort(qc) },
        }),
      ),
    onSuccess: (turn, v) => {
      // Both messages already exist: swap in their new versions.
      qc.setQueryData<ChatMessage[]>(messagesKey(v.conversationId), (old = []) =>
        old.map((m) => (m.id === turn.user_message?.id ? turn.user_message : m.id === turn.assistant_message.id ? turn.assistant_message : m)),
      )
      qc.setQueryData<Conversation>(conversationKey(v.conversationId), (old) =>
        old ? { ...old, active_run_id: turn.run_id } : old,
      )
      void qc.invalidateQueries({ queryKey: conversationsKey })
    },
  })
}

/** A new chat that starts as a copy of this one up to a message. */
export function useBranch() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (v: { conversationId: string; uptoSeq: number }) =>
      unwrap(
        await api.POST('/api/conversations/{conversation_id}/branch', {
          params: { path: { conversation_id: v.conversationId } },
          body: { upto_seq: v.uptoSeq },
        }),
      ),
    onSuccess: () => void qc.invalidateQueries({ queryKey: conversationsKey }),
  })
}

export type BulkAction = Schemas['ChatBulkIn']['action']

/** One change for several chats at once (archive, favorite, tag, move, delete). */
export function useBulkChats() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (v: { ids: string[]; action: BulkAction; projectId?: string | null; tag?: string }) =>
      unwrap(
        await api.POST('/api/conversations/bulk', {
          body: { ids: v.ids, action: v.action, project_id: v.projectId ?? null, tag: v.tag ?? null },
        }),
      ),
    onSuccess: (_result, v) => {
      void qc.invalidateQueries({ queryKey: conversationsKey })
      void qc.invalidateQueries({ queryKey: ['projects'] })
      for (const id of v.ids) void qc.invalidateQueries({ queryKey: conversationKey(id) })
    },
  })
}

/** Save the chat as a document in the workspace (in its project's folder, if any). */
export function useSaveAsDocument() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (conversationId: string) =>
      unwrap(
        await api.POST('/api/conversations/{conversation_id}/save-document', {
          params: { path: { conversation_id: conversationId } },
        }),
      ),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['documents'] }),
  })
}

/** The web page attached to a message by the browser extension, with its text. */
export function usePageContent(conversationId: string, messageId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['message-page', conversationId, messageId],
    enabled,
    staleTime: Infinity,
    queryFn: async () =>
      unwrap(
        await api.GET('/api/conversations/{conversation_id}/messages/{message_id}/page', {
          params: { path: { conversation_id: conversationId, message_id: messageId } },
        }),
      ),
  })
}
