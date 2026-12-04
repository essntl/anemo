import { useCallback } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ApiError, type Schemas, unwrap } from '@/api/client'
import { t } from '@/lib/i18n'

export type HubSection = Schemas['HubSection']
export type DocumentSummary = Schemas['DocumentOut']
export type DocumentContent = Schemas['DocumentContent']
export type Revision = Schemas['RevisionOut']
/** A Markdown document, or a sketch (a drawing sheet kept as a `.sketch.md` file). */
export type DocumentKind = DocumentSummary['kind']
export type SketchLayout = NonNullable<Schemas['CreateIn']['layout']>

export const documentsKey = ['documents'] as const
export const documentKey = (id: string) => ['document', id] as const
export const revisionsKey = (id: string) => ['document', id, 'revisions'] as const

export function useDocuments() {
  return useQuery({
    queryKey: documentsKey,
    queryFn: async () => unwrap(await api.GET('/api/documents')),
  })
}

const documentQuery = (id: string) => ({
  queryKey: documentKey(id),
  queryFn: async () => unwrap(await api.GET('/api/documents/{document_id}', { params: { path: { document_id: id } } })),
})

export function useDocument(id: string) {
  return useQuery(documentQuery(id))
}

/** Loads a document before it is opened (the list, on hover or focus). Recent data is kept. */
export function usePrefetchDocument(): (id: string) => void {
  const qc = useQueryClient()
  return useCallback((id: string) => void qc.prefetchQuery({ ...documentQuery(id), staleTime: 30_000 }), [qc])
}

export function useCreateDocument() {
  const qc = useQueryClient()
  return useMutation({
    /** `kind: 'sketch'` makes a drawing sheet (`layout`: one endless sheet, or pages). */
    mutationFn: async (v: { title: string; folder: string; kind?: DocumentKind; layout?: SketchLayout }) =>
      unwrap(await api.POST('/api/documents', {
        body: { title: v.title, folder: v.folder, content: null, kind: v.kind ?? 'markdown', layout: v.layout ?? 'infinite' },
      })),
    onSuccess: (doc) => {
      qc.setQueryData(documentKey(doc.id), doc)
      void qc.invalidateQueries({ queryKey: documentsKey })
    },
  })
}

/** Saves the text. `baseHash` null overwrites whatever is there (after a conflict). */
export async function saveDocument(id: string, content: string, baseHash: string | null): Promise<DocumentContent> {
  return unwrap(
    await api.PUT('/api/documents/{document_id}', {
      params: { path: { document_id: id } },
      body: { content, base_hash: baseHash },
    }),
  )
}

export function useMoveDocument() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (v: { id: string; name?: string; folder?: string }) =>
      unwrap(
        await api.POST('/api/documents/{document_id}/move', {
          params: { path: { document_id: v.id } },
          body: { name: v.name ?? null, folder: v.folder ?? null },
        }),
      ),
    onSuccess: (doc) => {
      void qc.invalidateQueries({ queryKey: documentsKey })
      void qc.invalidateQueries({ queryKey: documentKey(doc.id) })
    },
  })
}

export function useDeleteDocument() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) =>
      unwrap(await api.DELETE('/api/documents/{document_id}', { params: { path: { document_id: id } } })),
    onSuccess: () => void qc.invalidateQueries({ queryKey: documentsKey }),
  })
}

export function useRevisions(id: string, enabled: boolean) {
  return useQuery({
    queryKey: revisionsKey(id),
    enabled,
    queryFn: async () =>
      unwrap(await api.GET('/api/documents/{document_id}/revisions', { params: { path: { document_id: id } } })),
  })
}

export function useRevision(id: string, revisionId: string | null) {
  return useQuery({
    queryKey: [...revisionsKey(id), revisionId],
    enabled: Boolean(revisionId),
    queryFn: async () =>
      unwrap(
        await api.GET('/api/documents/{document_id}/revisions/{revision_id}', {
          params: { path: { document_id: id, revision_id: revisionId! } },
        }),
      ),
  })
}

export function useRestoreRevision(id: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (revisionId: string) =>
      unwrap(
        await api.POST('/api/documents/{document_id}/revisions/{revision_id}/restore', {
          params: { path: { document_id: id, revision_id: revisionId } },
        }),
      ),
    onSuccess: (doc) => {
      qc.setQueryData(documentKey(id), doc)
      void qc.invalidateQueries({ queryKey: revisionsKey(id) })
      void qc.invalidateQueries({ queryKey: documentsKey })
    },
  })
}

/** Uploads an image for a document; returns its workspace path (documents/_assets/...). */
export async function uploadAsset(file: File): Promise<string> {
  const form = new FormData()
  form.append('file', file)
  const res = await fetch('/api/documents/assets', { method: 'POST', body: form, credentials: 'same-origin' })
  const body = (await res.json().catch(() => ({}))) as { path?: string; error?: { code?: string; message?: string } }
  if (!res.ok || !body.path) {
    throw new ApiError(res.status, body.error?.code ?? 'upload_failed', body.error?.message ?? t('Upload failed'))
  }
  return body.path
}

export const hubKey = (id: string) => ['document', id, 'hub'] as const

/**
 * Changes properties: the server rewrites the front matter through the normal save (a
 * revision). `baseHash` is the version the editor has; a change made elsewhere since is a
 * conflict. The new text goes into the cache, so the open editor picks it up.
 */
export function useSetProperties(id: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (v: { set: Record<string, unknown>; baseHash: string | null; createValues?: boolean }) =>
      unwrap(
        await api.PUT('/api/documents/{document_id}/properties', {
          params: { path: { document_id: id } },
          body: { set: v.set, base_hash: v.baseHash, create_values: v.createValues ?? false },
        }),
      ),
    onSuccess: (doc) => {
      qc.setQueryData(documentKey(id), doc)
      void qc.invalidateQueries({ queryKey: documentsKey })
      void qc.invalidateQueries({ queryKey: ['properties'] })
      void qc.invalidateQueries({ queryKey: ['views'] })
    },
  })
}

/** When the document is the hub page of property values: everything with each value. */
export function useHub(id: string) {
  return useQuery({
    queryKey: hubKey(id),
    queryFn: async () =>
      unwrap(await api.GET('/api/documents/{document_id}/hub', { params: { path: { document_id: id } } })),
  })
}

/** After a move: the new folder's default properties the document doesn't have. */
export async function folderDefaults(id: string): Promise<Record<string, unknown>> {
  return unwrap(await api.GET('/api/documents/{document_id}/folder-defaults', { params: { path: { document_id: id } } }))
}

/** After a move: project instructions and memories that still name the old path. */
export async function oldPathMentions(id: string, oldPath: string) {
  return unwrap(
    await api.GET('/api/documents/{document_id}/mentions', {
      params: { path: { document_id: id }, query: { old_path: oldPath } },
    }),
  )
}

export async function updateMentions(id: string, oldPath: string, items: { kind: 'project' | 'memory'; id: string }[]) {
  return unwrap(
    await api.POST('/api/documents/{document_id}/mentions', {
      params: { path: { document_id: id } },
      body: { old_path: oldPath, items },
    }),
  )
}

/** Pinned documents of a project, or (null) outside projects: the most recently pinned first. */
export const pinsKey = (projectId: string | null) => ['documents', 'pins', projectId ?? 'outside'] as const

export function usePins(projectId: string | null) {
  return useQuery({
    queryKey: pinsKey(projectId),
    queryFn: async () =>
      unwrap(await api.GET('/api/documents/pins', { params: { query: projectId ? { project_id: projectId } : {} } })).document_ids,
  })
}

export function useSetPinned(projectId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (v: { id: string; pinned: boolean }) =>
      unwrap(
        await api.PUT('/api/documents/{document_id}/pin', {
          params: { path: { document_id: v.id } },
          body: { project_id: projectId, pinned: v.pinned },
        }),
      ).document_ids,
    onSuccess: (ids) => qc.setQueryData(pinsKey(projectId), ids),
  })
}

/**
 * Archive (status: archived) or unarchive (status: active) a document from the list: the
 * server rewrites its front matter through the normal save, so it gets a revision.
 */
export function useArchiveDocument() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (v: { id: string; archived: boolean }) =>
      unwrap(
        await api.PUT('/api/documents/{document_id}/properties', {
          params: { path: { document_id: v.id } },
          body: { set: { status: v.archived ? 'archived' : 'active' }, base_hash: null, create_values: false },
        }),
      ),
    onSuccess: (doc) => {
      qc.setQueryData(documentKey(doc.id), doc)
      void qc.invalidateQueries({ queryKey: documentsKey })
      void qc.invalidateQueries({ queryKey: ['properties'] })
      void qc.invalidateQueries({ queryKey: ['views'] })
    },
  })
}

/** Sets or removes one property on any document (used by Table View inline editing & Keep active toggles). */
export function useSetDocumentProperty() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (v: { id: string; key: string; value: unknown; createValues?: boolean }) =>
      unwrap(
        await api.PUT('/api/documents/{document_id}/properties', {
          params: { path: { document_id: v.id } },
          body: { set: { [v.key]: v.value }, base_hash: null, create_values: v.createValues ?? false },
        }),
      ),
    onSuccess: (doc) => {
      qc.setQueryData(documentKey(doc.id), doc)
      void qc.invalidateQueries({ queryKey: documentsKey })
      void qc.invalidateQueries({ queryKey: ['properties'] })
      void qc.invalidateQueries({ queryKey: ['views'] })
    },
  })
}

export type TidyOut = Schemas['TidyOut']
export type TidySuggestion = Schemas['TidySuggestionOut']
export type TidyChange = Schemas['TidyChange']
/** At most this many documents are looked at in one go (the server's limit). */
export const TIDY_MAX = 200

/** Tidy up: the model's checked suggestions for these documents. Changes nothing. */
export function useTidySuggestions() {
  return useMutation({
    mutationFn: async (v: { ids: string[]; within: string | null }) =>
      unwrap(await api.POST('/api/documents/tidy', { body: { document_ids: v.ids, within: v.within } })),
  })
}

/** Makes the chosen tidy-up changes (a revision or a move each, undoable in Activity). */
export function useApplyTidy() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (v: { changes: (TidyChange & { document_id: string })[]; within: string | null }) =>
      unwrap(await api.POST('/api/documents/tidy/apply', { body: { changes: v.changes, within: v.within } })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: documentsKey })
      void qc.invalidateQueries({ queryKey: ['document'] })
      void qc.invalidateQueries({ queryKey: ['properties'] })
      void qc.invalidateQueries({ queryKey: ['views'] })
    },
  })
}
