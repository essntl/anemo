import { fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderRoutes } from '@/test/pluginFixtures'
import { settingsKey } from '../api'
import { SettingsIndex, SettingsLayout } from './SettingsLayout'

/** The window's width: what each `(min-width: …)` query answers. */
const windowWidth = (width: number) =>
  vi.stubGlobal('matchMedia', (query: string) => {
    const min = /min-width:\s*(\d+)px/.exec(query)
    return { matches: min ? width >= Number(min[1]) : false, media: query, addEventListener: () => {}, removeEventListener: () => {} }
  })

const routes = [{
  path: '/settings',
  element: <SettingsLayout />,
  children: [
    { index: true, element: <SettingsIndex /> },
    { path: 'general', element: <p>General section</p> },
    { path: 'usage', element: <p>Usage section</p> },
  ],
}]
const show = (at: string) => renderRoutes(routes, at, (client) => client.setQueryData(settingsKey, {}))
/** The list of sections; hidden (by class) where one section shows at a time. */
const list = () => screen.getByRole('link', { name: 'General' }).closest('nav')!.parentElement!

it('filters translated section names and hides empty groups without changing the open section', () => {
  windowWidth(1280)
  show('/settings/general')
  const filter = screen.getByRole('searchbox', { name: 'Filter sections' })
  fireEvent.change(filter, { target: { value: '  MODELS ' } })
  expect(screen.getByRole('link', { name: /Providers/ })).toHaveAttribute('href', '/settings/providers')
  expect(screen.queryByText('Personalization')).toBeNull()
  expect(screen.getByText('General section')).toBeVisible()
  fireEvent.change(filter, { target: { value: 'xyz' } })
  expect(screen.getByRole('status')).toHaveTextContent('No matching sections')
  fireEvent.change(filter, { target: { value: '' } })
  expect(screen.getByText('Personalization')).toBeVisible()
})

it('finds the setting inside a section and opens the only match with Enter', async () => {
  windowWidth(820)
  const { router } = show('/settings')
  const filter = screen.getByRole('searchbox')
  fireEvent.change(filter, { target: { value: 'long chats' } })
  expect(screen.getByRole('link', { name: /General/ })).toHaveAttribute('href', '/settings/general#long-chats')
  fireEvent.keyDown(filter, { key: 'Escape' })
  expect(filter).toHaveValue('')
  fireEvent.change(filter, { target: { value: 'long chats' } })
  fireEvent.keyDown(filter, { key: 'Enter' })
  await vi.waitFor(() => expect(router.state.location.hash).toBe('#long-chats'))
})

afterEach(() => vi.unstubAllGlobals())

describe('Settings below 1024px (a tablet upright): the list, then a section', () => {
  it('shows the list of sections at /settings, no section', () => {
    windowWidth(820)
    const { router } = show('/settings')
    expect(router.state.location.pathname).toBe('/settings')
    expect(list()).not.toHaveClass('hidden')
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument()
  })

  it('shows a section alone, titled by its name, with the way back to the list', () => {
    windowWidth(820)
    show('/settings/usage')
    expect(screen.getByText('Usage section')).toBeInTheDocument()
    expect(list()).toHaveClass('hidden')
    expect(screen.getByRole('heading', { level: 1, name: 'Usage' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back to Settings' })).toHaveAttribute('href', '/settings')
  })
})

describe('Settings from 1024px (a tablet on its side, desktop): list and section side by side', () => {
  it('opens the first section at /settings', async () => {
    windowWidth(1180)
    const { router } = show('/settings')
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/settings/general'))
  })

  it('keeps the list beside a section, without a back link', () => {
    windowWidth(1180)
    show('/settings/usage')
    expect(screen.getByText('Usage section')).toBeInTheDocument()
    expect(list()).toHaveClass('lg:block')
    expect(screen.queryByRole('link', { name: 'Back to Settings' })).toBeNull()
  })
})
