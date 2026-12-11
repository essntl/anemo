import { useMemo, useState } from 'react'
import type { DocumentSummary } from './api'
import { isFinished } from './listRows'

export interface DocumentScope {
  projectFolder?: string
  outside?: string[]
  search?: [string, (value: string) => void]
}

const within = (folder: string, parent: string) => folder === parent || folder.startsWith(`${parent}/`)

/** Both browsers use the same search and folder boundaries, including when
 * a remembered folder was moved or isn't part of the current project. */
export function useDocumentFilter(documents: DocumentSummary[] | undefined, folder: string, { projectFolder, outside, search }: DocumentScope) {
  const local = useState('')
  const [query, setQuery] = search ?? local
  const q = query.trim().toLowerCase()
  const outsideKey = outside && JSON.stringify(outside)
  const scope = useMemo(() => {
    const docs = documents ?? []
    const away = outsideKey === undefined ? undefined : (JSON.parse(outsideKey) as string[])
    const scoped = projectFolder
      ? docs.filter((d) => within(d.folder, projectFolder))
      : away
        ? docs.filter((d) => !away.some((f) => within(d.folder, f)))
        : docs
    const folders = [...new Set(scoped.map((d) => d.folder).filter(Boolean))].sort()
    const folderFilter = folders.includes(folder) ? folder : ''
    const all = folderFilter ? scoped.filter((d) => within(d.folder, folderFilter)) : scoped
    return { scoped, folders, folderFilter, all }
  }, [documents, projectFolder, outsideKey, folder])
  const matches = useMemo(() => q ? scope.all.filter((d) =>
    d.title.toLowerCase().includes(q) || d.path.toLowerCase().includes(q)
      || Object.values(d.properties ?? {}).some((v) => String(v ?? '').toLowerCase().includes(q)),
  ) : scope.all, [scope.all, q])
  const archivedCount = useMemo(() => matches.filter(isFinished).length, [matches])
  return { ...scope, matches, archivedCount, query, setQuery, q }
}
