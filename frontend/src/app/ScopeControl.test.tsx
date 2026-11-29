import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { projectsKey, type Project } from '@/features/tasks/api'
import { useProjectStore } from './projectStore'
import { ScopeControl } from './ScopeControl'

const project = (id: string, name: string, archived = false) => ({ id, name, color: '#1f9d6b', archived }) as Project

function show(projects: Project[] = [project('p1', 'Thesis'), project('p2', 'Old', true)], variant: 'field' | 'chip' = 'chip', page?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(projectsKey, projects)
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ScopeControl variant={variant} page={page} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/** Opens the choices and returns the menu. */
async function openMenu() {
  await userEvent.click(screen.getByRole('button', { name: /^Showing / }))
  return screen.getByRole('menu', { name: 'Show' })
}

const tasks = () => useProjectStore.getState().scopes.tasks

beforeEach(() => {
  localStorage.clear()
  useProjectStore.setState({ page: '/tasks', scopes: {} })
})

describe('ScopeControl', () => {
  it('starts on All projects, and says so on the chip', async () => {
    show()
    expect(screen.getByRole('button', { name: 'Showing All projects' })).toBeInTheDocument()
    const menu = await openMenu()
    expect(within(menu).getByRole('menuitemradio', { name: 'All projects' })).toHaveAttribute('aria-checked', 'true')
    expect(within(menu).getByRole('menuitemradio', { name: 'Uncategorized' })).toHaveAttribute('aria-checked', 'false')
  })

  it('Uncategorized shows what is in no project, and All projects goes back', async () => {
    show()
    await userEvent.click(within(await openMenu()).getByRole('menuitemradio', { name: 'Uncategorized' }))
    expect(tasks()).toEqual({ projectId: null, view: 'uncategorized' })
    // Choosing closes the list, and the chip names the choice.
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Showing Uncategorized' })).toBeInTheDocument()
    await userEvent.click(within(await openMenu()).getByRole('menuitemradio', { name: 'All projects' }))
    expect(tasks()).toEqual({ projectId: null, view: 'all' })
  })

  it('lists the projects that are not archived, and chooses one', async () => {
    show()
    const menu = await openMenu()
    expect(within(menu).getAllByRole('menuitemradio').map((el) => el.getAttribute('aria-label'))).toEqual(['All projects', 'Uncategorized', 'Thesis'])
    await userEvent.click(within(menu).getByRole('menuitemradio', { name: 'Thesis' }))
    expect(tasks()?.projectId).toBe('p1')
    // The chip now names the project, and the list marks it.
    expect(screen.getByRole('button', { name: 'Showing Thesis' })).toBeInTheDocument()
    const again = await openMenu()
    expect(within(again).getByRole('menuitemradio', { name: 'Thesis' })).toHaveAttribute('aria-checked', 'true')
    expect(within(again).getByRole('menuitemradio', { name: 'All projects' })).toHaveAttribute('aria-checked', 'false')
  })

  it('changes only the page it is on', async () => {
    useProjectStore.setState({ scopes: { documents: { projectId: null, view: 'uncategorized' } } })
    show()
    await userEvent.click(within(await openMenu()).getByRole('menuitemradio', { name: 'Thesis' }))
    expect(useProjectStore.getState().scopes).toEqual({
      documents: { projectId: null, view: 'uncategorized' },
      tasks: { projectId: 'p1', view: 'all' },
    })
  })

  it('leaving a project with All projects forgets it', async () => {
    useProjectStore.setState({ scopes: { tasks: { projectId: 'p1', view: 'all' } } })
    show()
    await userEvent.click(within(await openMenu()).getByRole('menuitemradio', { name: 'All projects' }))
    expect(tasks()).toEqual({ projectId: null, view: 'all' })
  })

  it('a project that was archived or deleted falls back to the view chosen last', () => {
    useProjectStore.setState({ scopes: { tasks: { projectId: 'p2', view: 'uncategorized' } } })
    show()
    expect(screen.getByRole('button', { name: 'Showing Uncategorized' })).toBeInTheDocument()
  })

  it('without projects the list offers to create one', async () => {
    show([])
    const menu = await openMenu()
    expect(within(menu).getByRole('menuitem', { name: 'Create a project…' })).toBeInTheDocument()
    expect(within(menu).getAllByRole('menuitemradio')).toHaveLength(2)
  })

  it('the field in the phone menu chooses for the page it names (the chats)', async () => {
    show(undefined, 'field', 'chats')
    await userEvent.click(within(await openMenu()).getByRole('menuitemradio', { name: 'Thesis' }))
    expect(useProjectStore.getState().scopes).toEqual({ chats: { projectId: 'p1', view: 'all' } })
    expect(screen.getByRole('button', { name: 'Showing Thesis' })).toBeInTheDocument()
  })
})
