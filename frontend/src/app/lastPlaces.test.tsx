import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Link, Route, Routes, useLocation } from 'react-router'
import { beforeEach, describe, expect, it } from 'vitest'
import { placeHref, placeTarget, sectionOf, useLastPlaces, usePlaceTarget, useRememberPlace } from './lastPlaces'

beforeEach(() => {
  localStorage.clear()
  useLastPlaces.setState({ places: {} })
})

describe('the last place in each section (spec 30)', () => {
  it('knows the section of an address', () => {
    expect(sectionOf('/c/123')).toBe('chats')
    expect(sectionOf('/')).toBe('chats')
    expect(sectionOf('/documents/abc')).toBe('documents')
    expect(sectionOf('/settings/appearance')).toBe('settings')
    expect(sectionOf('/login')).toBeUndefined()
  })

  it('opens a section where you were, and its list when you are in it', () => {
    const places = { chats: '/c/123', tasks: '/tasks?view=board', settings: '/settings/appearance' }
    expect(placeHref('chats', '/chats', '/tasks', places)).toBe('/c/123')
    expect(placeHref('tasks', '/tasks', '/home', places)).toBe('/tasks?view=board')
    expect(placeHref('settings', '/settings', '/home', places)).toBe('/settings/appearance')
    // Already in the section: its list.
    expect(placeHref('chats', '/chats', '/c/123', places)).toBe('/chats')
    expect(placeHref('tasks', '/tasks', '/tasks', places)).toBe('/tasks')
    // Never been there: its list.
    expect(placeHref('code', '/code', '/home', places)).toBe('/code')
  })

  it('placeTarget: the one rule for every way into a section; other addresses as they are', () => {
    const places = { chats: '/c/123', documents: '/documents/d1', settings: '/settings/appearance' }
    expect(placeTarget('/chats', '/documents/d1', places)).toBe('/c/123')
    expect(placeTarget('/chats', '/c/123', places)).toBe('/chats')
    expect(placeTarget('/settings', '/home', places)).toBe('/settings/appearance')
    expect(placeTarget('/settings', '/settings/appearance', places)).toBe('/settings')
    // Not a section's list: as it is (a new chat, an item, a section of Settings).
    expect(placeTarget('/', '/home', places)).toBe('/')
    expect(placeTarget('/documents/d2', '/home', places)).toBe('/documents/d2')
    expect(placeTarget('/settings/pages', '/home', places)).toBe('/settings/pages')
  })

  it("does not remember a new chat's empty page: Chats reopens the last chat", () => {
    useLastPlaces.getState().remember('/c/7')
    useLastPlaces.getState().remember('/')
    expect(useLastPlaces.getState().places.chats).toBe('/c/7')
  })

  it('remembers every address the app shows, on this device', async () => {
    function App() {
      useRememberPlace()
      const { pathname, search } = useLocation()
      const chats = usePlaceTarget('/chats')
      return (
        <>
          <output data-testid="here">{pathname + search}</output>
          <Link to="/c/42">chat</Link>
          <Link to="/tasks?view=board">tasks</Link>
          <Link to={chats}>Chats</Link>
        </>
      )
    }
    render(<MemoryRouter initialEntries={['/home']}><Routes><Route path="*" element={<App />} /></Routes></MemoryRouter>)
    await userEvent.click(screen.getByText('chat'))
    await userEvent.click(screen.getByText('tasks'))
    expect(useLastPlaces.getState().places).toEqual({ home: '/home', chats: '/c/42', tasks: '/tasks?view=board' })
    expect(JSON.parse(localStorage.getItem('anemo.lastPlaces')!).state.places.chats).toBe('/c/42')
    // From Tasks, Chats opens the chat you were in; there, Chats leads to the list.
    await userEvent.click(screen.getByText('Chats'))
    expect(screen.getByTestId('here')).toHaveTextContent('/c/42')
    expect(screen.getByText('Chats')).toHaveAttribute('href', '/chats')
  })
})
