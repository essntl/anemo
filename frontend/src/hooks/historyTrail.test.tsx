import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createBrowserRouter, Link, Outlet, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'
import { clearHistoryTrail, previousAddress, useBackLink, useHistoryTrail } from './historyTrail'

function Layout() {
  useHistoryTrail()
  return <Outlet />
}

function List() {
  return <Link to="/documents/1">Open the document</Link>
}

function Detail() {
  const back = useBackLink((address) => address.split('?')[0] === '/documents')
  return <Link to="/documents" onClick={back}>All documents</Link>
}

/** The app on a real (jsdom) browser history, starting at `at`. */
function show(at: string) {
  window.history.replaceState(null, '', at)
  const router = createBrowserRouter([
    { element: <Layout />, children: [{ path: '/home', element: <Link to="/documents/1">Open the document</Link> }, { path: '/documents', element: <List /> }, { path: '/documents/:id', element: <Detail /> }] },
  ])
  render(<RouterProvider router={router} />)
  return router
}
const place = () => (window.history.state as { idx: number }).idx

afterEach(() => clearHistoryTrail())

describe('a back button of list → detail', () => {
  it('goes back in the history when the page before was the list', async () => {
    const router = show('/documents?sort=title')
    const start = place()
    await userEvent.click(screen.getByRole('link', { name: 'Open the document' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/documents/1'))
    expect(previousAddress()).toBe('/documents?sort=title')
    await userEvent.click(screen.getByRole('link', { name: 'All documents' }))
    // Back to the entry it came from (with its filters), not a new one on top.
    await waitFor(() => expect(router.state.location.pathname).toBe('/documents'))
    expect(router.state.location.search).toBe('?sort=title')
    expect(place()).toBe(start)
  })

  it('follows its link when the page before was something else', async () => {
    const router = show('/home')
    const start = place()
    await userEvent.click(screen.getByRole('link', { name: 'Open the document' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/documents/1'))
    await userEvent.click(screen.getByRole('link', { name: 'All documents' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/documents'))
    expect(place()).toBe(start + 2)
  })

  it('follows its link when the detail was opened first (nothing before it)', async () => {
    const router = show('/documents/1')
    expect(previousAddress()).toBeUndefined()
    await act(async () => {
      await userEvent.click(screen.getByRole('link', { name: 'All documents' }))
    })
    await waitFor(() => expect(router.state.location.pathname).toBe('/documents'))
  })
})
