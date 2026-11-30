import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { projectsKey, type Project } from '@/features/tasks/api'
import { useProjectStore } from './projectStore'
import { ScopeControl } from './ScopeControl'

const project = (id: string, name: string, archived = false) => ({ id, name, color: '#1f9d6b', archived }) as Project

function show(projects: Project[] = [project('p1', 'Thesis'), project('p2', 'Old', true)]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(projectsKey, projects)
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ScopeControl />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/** Opens the choices and returns the menu. */
async function openMenu() {
  await userEvent.click(screen.getByRole('button', { name: /^Showing / }))
  return screen.getByRole('menu', { name: 'Show' })
}

const scope = () => useProjectStore.getState().scope

beforeEach(() => {
  localStorage.clear()
  useProjectStore.setState({ scope: { projectId: null, view: 'all' } })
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
    expect(scope()).toEqual({ projectId: null, view: 'uncategorized' })
    // Choosing closes the list, and the chip names the choice.
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Showing Uncategorized' })).toBeInTheDocument()
    await userEvent.click(within(await openMenu()).getByRole('menuitemradio', { name: 'All projects' }))
    expect(scope()).toEqual({ projectId: null, view: 'all' })
  })

  it('lists the projects that are not archived, and chooses one', async () => {
    show()
    const menu = await openMenu()
    expect(within(menu).getAllByRole('menuitemradio').map((el) => el.getAttribute('aria-label'))).toEqual(['All projects', 'Uncategorized', 'Thesis'])
    await userEvent.click(within(menu).getByRole('menuitemradio', { name: 'Thesis' }))
    expect(scope()?.projectId).toBe('p1')
    // The chip now names the project, and the list marks it.
    expect(screen.getByRole('button', { name: 'Showing Thesis' })).toBeInTheDocument()
    const again = await openMenu()
    expect(within(again).getByRole('menuitemradio', { name: 'Thesis' })).toHaveAttribute('aria-checked', 'true')
    expect(within(again).getByRole('menuitemradio', { name: 'All projects' })).toHaveAttribute('aria-checked', 'false')
  })

  it('is one choice for every page (spec 30): the chip on any page shows what was chosen on another', async () => {
    useProjectStore.setState({ scope: { projectId: null, view: 'uncategorized' } })
    show()
    expect(screen.getByRole('button', { name: 'Showing Uncategorized' })).toBeInTheDocument()
    await userEvent.click(within(await openMenu()).getByRole('menuitemradio', { name: 'Thesis' }))
    expect(useProjectStore.getState().scope).toEqual({ projectId: 'p1', view: 'uncategorized' })
  })

  it('leaving a project with All projects forgets it', async () => {
    useProjectStore.setState({ scope: { projectId: 'p1', view: 'all' } })
    show()
    await userEvent.click(within(await openMenu()).getByRole('menuitemradio', { name: 'All projects' }))
    expect(scope()).toEqual({ projectId: null, view: 'all' })
  })

  it('a project that was archived or deleted falls back to the view chosen last', () => {
    useProjectStore.setState({ scope: { projectId: 'p2', view: 'uncategorized' } })
    show()
    expect(screen.getByRole('button', { name: 'Showing Uncategorized' })).toBeInTheDocument()
  })

  it('counts every choice, the one already chosen too, so a page can act on it (Files, spec 30)', async () => {
    useProjectStore.setState({ scope: { projectId: 'p1', view: 'all' }, picks: 0 })
    show()
    await userEvent.click(within(await openMenu()).getByRole('menuitemradio', { name: 'Thesis' }))
    expect(useProjectStore.getState().picks).toBe(1)
    expect(scope()).toEqual({ projectId: 'p1', view: 'all' })
  })

  it("away from the project's place: dimmed, and one tap goes back instead of opening the list", async () => {
    const back = vi.fn()
    useProjectStore.setState({ scope: { projectId: 'p1', view: 'all' }, chipBack: back })
    try {
      show()
      const chip = screen.getByRole('button', { name: 'Back to Thesis' })
      expect(chip).toHaveAttribute('data-away', 'true')
      await userEvent.click(chip)
      expect(back).toHaveBeenCalledOnce()
      expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    } finally {
      useProjectStore.setState({ chipBack: null })
    }
  })

  it('without projects the list offers to create one', async () => {
    show([])
    const menu = await openMenu()
    expect(within(menu).getByRole('menuitem', { name: 'Create a project…' })).toBeInTheDocument()
    expect(within(menu).getAllByRole('menuitemradio')).toHaveLength(2)
  })
})
