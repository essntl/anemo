import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useDocListStore } from '../docListStore'

const docs = [
  {
    id: 'd1',
    title: 'Client Alpha',
    folder: 'clients',
    kind: 'markdown' as const,
    path: 'documents/clients/alpha.md',
    updated_at: '2026-12-04T09:00:00Z',
    word_count: 120,
    last_editor: 'user' as const,
    properties: { status: 'active', keep_active: false, tags: ['vip'] },
    properties_error: null,
    auto_archived_at: null,
  },
  {
    id: 'd2',
    title: 'Client Beta',
    folder: 'clients',
    kind: 'markdown' as const,
    path: 'documents/clients/beta.md',
    updated_at: '2026-12-03T09:00:00Z',
    word_count: 80,
    last_editor: 'user' as const,
    properties: { status: 'done', keep_active: false },
    properties_error: null,
    auto_archived_at: null,
  },
  {
    id: 'd3',
    title: 'Old Archived Client',
    folder: 'clients',
    kind: 'markdown' as const,
    path: 'documents/clients/old.md',
    updated_at: '2026-10-01T09:00:00Z',
    word_count: 45,
    last_editor: 'user' as const,
    properties: { status: 'archived', keep_active: false },
    properties_error: null,
    auto_archived_at: '2026-11-01T00:00:00Z',
  },
]

const mocks = vi.hoisted(() => ({
  setProp: vi.fn(),
  create: vi.fn(),
}))

vi.mock('../api', () => ({
  useDocuments: () => ({ data: { documents: docs, folders: ['clients'] }, isSuccess: true, error: null }),
  useCreateDocument: () => ({ mutate: mocks.create, isPending: false, error: null }),
  useSetDocumentProperty: () => ({ mutate: mocks.setProp, isPending: false }),
}))
vi.mock('../usePins', () => ({
  useDocumentPins: () => ({ projectId: null, ids: [], isPinned: () => false, toggle: vi.fn() }),
}))
vi.mock('@/features/properties/api', () => ({
  useProperties: () => ({
    data: [
      { key: 'status', label: 'Status', type: 'select', options: [
        { slug: 'active', label: 'Active' },
        { slug: 'done', label: 'Done' },
        { slug: 'archived', label: 'Archived' },
      ] },
      { key: 'tags', label: 'Tags', type: 'multi_select', options: [{ slug: 'vip', label: 'VIP' }] },
      { key: 'keep_active', label: 'Keep active', type: 'checkbox', options: [] },
    ],
  }),
  valueLabel: (d: { options?: { slug: string; label: string }[] } | undefined, v: unknown) => {
    if (Array.isArray(v)) return v.map((x) => d?.options?.find((o) => o.slug === x)?.label ?? String(x)).join(', ')
    return d?.options?.find((o) => o.slug === v)?.label ?? String(v)
  },
}))

const { DocumentTableView } = await import('./DocumentTableView')

beforeEach(() => {
  mocks.setProp.mockReset()
  useDocListStore.setState({ views: {} })
})

describe('DocumentTableView', () => {
  it('hides done and archived documents by default, and reveals them on toggle', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><DocumentTableView /></MemoryRouter>)
    const table = screen.getByRole('table')
    expect(within(table).getByText('Client Alpha')).toBeInTheDocument()
    expect(within(table).queryByText('Client Beta')).toBeNull()
    expect(within(table).queryByText('Old Archived Client')).toBeNull()

    await user.click(screen.getByRole('button', { name: /Done & archived/ }))
    expect(within(table).getByText('Client Beta')).toBeInTheDocument()
    expect(within(table).getByText('Old Archived Client')).toBeInTheDocument()
  })

  it('ignores a stale folder filter after a folder has been moved', () => {
    useDocListStore.getState().change('outside', { folderFilter: 'moved' })
    render(<MemoryRouter><DocumentTableView /></MemoryRouter>)
    expect(screen.getByRole('combobox', { name: 'Folder' })).toHaveTextContent('All folders')
    expect(within(screen.getByRole('table')).getByText('Client Alpha')).toBeInTheDocument()
  })

  it('filters rows and edits checkbox properties inline', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><DocumentTableView /></MemoryRouter>)
    await user.click(screen.getByRole('button', { name: /Done & archived/ }))
    const filter = screen.getByRole('textbox', { name: 'Filter by title or property' })
    await user.type(filter, 'Alpha')
    const table = screen.getByRole('table')
    expect(within(table).getByText('Client Alpha')).toBeInTheDocument()
    expect(within(table).queryByText('Client Beta')).toBeNull()

    const keepToggle = within(table).getByRole('button', { name: 'Keep active of Client Alpha' })
    await user.click(keepToggle)
    expect(mocks.setProp).toHaveBeenCalledWith(
      { id: 'd1', key: 'keep_active', value: true, createValues: false },
      expect.any(Object),
    )
  })
})
