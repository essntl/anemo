import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockApi, renderWithProviders, stubMatchMedia } from '@/test/pluginFixtures'
import { PluginKeys } from './PluginKeys'

/* A plugin's keys and accounts (spec 27 §3, §5): drawn by Anemo, write-only (only a hint of
 * a set value), and an OAuth connection shows its scopes and the address to register. */

const listing = (set: boolean) => ({
  secrets: [{ name: 'API_KEY', label: 'API key', help: 'From your account', allow_in_query: false, set, value_hint: set ? '••••1234' : null }],
  oauth: [{ id: 'acct', provider: 'discord', authorize_host: 'discord.com', scopes: ['identify'], granted_scopes: [], connected: false, expires_at: null, can_revoke: true, redirect_uri: 'https://anemo.example/api/plugins/a.b/oauth/acct/callback' }],
})

describe('plugin keys and accounts', () => {
  beforeEach(() => stubMatchMedia())
  afterEach(() => vi.unstubAllGlobals())

  it('sets a key without ever showing it, and lists an account with its scopes', async () => {
    const sent: unknown[] = []
    mockApi({
      'GET /api/plugins/a.b/secrets': () => listing(false),
      'PUT /api/plugins/a.b/secrets/API_KEY': ({ body }: { body: unknown }) => {
        sent.push(body)
        return listing(true)
      },
    })
    renderWithProviders(<PluginKeys pluginId="a.b" active />)
    const input = await screen.findByLabelText('Value of API key')
    expect(input).toHaveAttribute('type', 'password')
    await userEvent.type(input, 'secret-value-1234')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('••••1234')).toBeInTheDocument()
    expect(screen.queryByDisplayValue('secret-value-1234')).toBeNull()
    expect(sent).toEqual([{ value: 'secret-value-1234' }])
    expect(screen.getByText('Scopes: identify')).toBeInTheDocument()
    expect(screen.getByText('https://anemo.example/api/plugins/a.b/oauth/acct/callback')).toBeInTheDocument()
  })
})
