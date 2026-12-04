import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { useZenMode } from '@/app/sidebarStore'

beforeAll(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('min-width'), media: query, addEventListener: () => {}, removeEventListener: () => {},
  }))
})

const doc = {
  id: 'doc-1',
  path: 'documents/essay.md',
  folder: '',
  title: 'Calm Essay',
  kind: 'markdown' as const,
  word_count: 100,
  last_editor: 'user' as const,
  updated_at: '2026-12-04T09:00:00Z',
  created_by_actor: null,
  updated_by_actor: null,
  properties: { status: 'active' },
  properties_error: null,
  auto_archived_at: null,
  content: '# Calm Essay\n\nBody text.',
  hash: 'h1',
  sketch: null,
}

vi.mock('../api', () => ({
  useDocument: () => ({ data: doc, isError: false, error: null, refetch: vi.fn() }),
  useSetProperties: () => ({ mutate: vi.fn() }),
}))
vi.mock('../useAutosave', () => ({
  useAutosave: () => ({
    text: doc.content,
    setText: vi.fn(),
    state: 'saved',
    error: null,
    baseHash: () => 'h1',
    flush: async () => true,
    saveNow: vi.fn(),
    overwrite: vi.fn(),
  }),
}))
vi.mock('../useDocumentActions', () => ({
  useDocumentActions: () => ({
    project: null,
    pinned: false,
    error: null,
    togglePin: vi.fn(),
    rename: vi.fn(),
    moveToFolder: vi.fn(),
    confirmDelete: vi.fn(),
  }),
}))
vi.mock('../agentEdit', () => ({ useAgentEdit: () => null }))
vi.mock('../useOutline', () => ({ useOutline: () => ({ words: 42, outline: [], active: -1, jump: vi.fn() }) }))
vi.mock('../passage', () => ({ useShowPassage: () => undefined }))
vi.mock('../useSidePanel', () => ({
  useSidePanel: () => ({ wide: true, shown: false, toggle: vi.fn(), closeSheet: vi.fn(), open: false, setOpen: vi.fn() }),
}))
vi.mock('@/app/recentStore', () => ({ useRecordRecent: () => undefined }))
vi.mock('@/features/shares/shareStore', () => ({ useShareDialog: () => vi.fn() }))
vi.mock('@/features/links/DocumentBacklinks', () => ({ DocumentBacklinks: () => null }))
vi.mock('./HubList', () => ({ HubList: () => null }))
vi.mock('./PropertiesBar', () => ({ PropertiesBar: () => <div data-testid="props-bar" />, showsProperties: () => false }))
vi.mock('./RichEditor', () => ({ RichEditor: () => <div data-testid="rich-editor" contentEditable suppressContentEditableWarning /> }))
vi.mock('./DocumentChat', () => ({ DocumentChat: () => <div data-testid="doc-sidekick-chat">Sidekick ready</div> }))
vi.mock('./DocumentInfo', () => ({ DocumentInfo: () => <div data-testid="doc-info" /> }))
vi.mock('./RevisionsDialog', () => ({ RevisionsDialog: () => null }))
vi.mock('@/features/links/NewTaskDialog', () => ({ NewTaskDialog: () => null }))
vi.mock('@/features/files/components/LazyCodeEditor', () => ({ CodeEditor: () => null }))
vi.mock('@/features/sketch/SketchDocument', () => ({ SketchSession: () => null }))

const { DocumentEditor } = await import('./DocumentEditor')

beforeEach(() => {
  useZenMode.setState({ active: false })
})

describe('Zen Write Mode', () => {
  it('toggles via button and Alt+Z, opens AI sidekick, and Esc closes only the drawer', async () => {
    const user = userEvent.setup()
    const { container } = render(<MemoryRouter><DocumentEditor id="doc-1" /></MemoryRouter>)

    // Enter Write Mode via header button.
    expect(screen.getByTestId('props-bar')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Write Mode' }))
    expect(useZenMode.getState().active).toBe(true)
    expect(container.querySelector('[data-zen-mode="true"]')).not.toBeNull()
    expect(screen.queryByTestId('props-bar')).toBeNull()

    // Open the AI sidekick slide-over without leaving Write Mode.
    await user.click(screen.getByRole('button', { name: 'AI sidekick' }))
    expect(screen.getByTestId('doc-sidekick-chat')).toBeInTheDocument()

    // Esc closes the AI sidekick drawer only — Write Mode stays active.
    await user.keyboard('{Escape}')
    expect(screen.queryByTestId('doc-sidekick-chat')).toBeNull()
    expect(useZenMode.getState().active).toBe(true)

    // Pressing Esc again never exits Write Mode.
    await user.keyboard('{Escape}')
    expect(useZenMode.getState().active).toBe(true)

    // Alt+Z exits Write Mode cleanly.
    fireEvent.keyDown(window, { key: 'z', altKey: true })
    expect(useZenMode.getState().active).toBe(false)
    expect(screen.getByTestId('props-bar')).toBeInTheDocument()
  })
})
