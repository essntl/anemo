/**
 * A plugin's keys and accounts, drawn by Anemo (never by the plugin) on its Settings tab
 * (docs/specs/27-plugin-platform-gaps.md §3, §5):
 *
 *  - each declared secret: set it (write-only: it is never shown again, only its last four
 *    characters), replace it or remove it;
 *  - each OAuth connection: its provider and scopes, the address to register with the
 *    provider, Connect (the provider's sign-in page; Anemo gets the callback) and Disconnect.
 *
 * The plugin's frames only ever name these ({{secret:NAME}}, {{oauth:id}}): the server
 * puts the value into the request.
 */
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import { KeyRound, Link2, Unlink, Webhook } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { toast } from '@/components/ui/toast'
import { t } from '@/lib/i18n'
import { useClearPluginSecret, useConnectPluginOAuth, useDisconnectPluginOAuth, useNewWebhookSecret, usePluginSecrets, usePluginWebhooks, useSetPluginSecret } from '../api'

const SECTION = 'text-[11.5px] font-semibold uppercase tracking-wider text-muted'

export function PluginKeys({ pluginId, active }: { pluginId: string; active: boolean }) {
  const query = usePluginSecrets(pluginId)
  const [params, setParams] = useSearchParams()
  // Back from the provider: say how it went, once.
  const outcome = params.get('oauth')
  useEffect(() => {
    if (!outcome) return
    toast(outcome === 'connected' ? { message: t('Connected.'), level: 'success' } : { message: t('The connection didn’t work. Try again.'), level: 'error' })
    setParams((p) => { p.delete('oauth'); return p }, { replace: true })
  }, [outcome, setParams])

  const hooks = usePluginWebhooks(pluginId).data?.webhooks ?? []
  const data = query.data
  if (!data || (data.secrets.length === 0 && data.oauth.length === 0 && hooks.length === 0)) return null
  return (
    <section aria-label={t('Keys and accounts')} className="flex flex-col gap-3 rounded-card border border-border bg-card p-(--card-x)">
      <div>
        <h3 className="text-[14px] font-semibold">{t('Keys and accounts')}</h3>
        <p className="text-[12.5px] text-muted">{t('Kept encrypted by Anemo and put into the plugin’s requests to the hosts it may reach. The plugin itself never sees them.')}</p>
      </div>
      {data.secrets.length > 0 && (
        <div className="flex flex-col gap-2">
          <h4 className={SECTION}>{t('Keys')}</h4>
          {data.secrets.map((s) => <SecretRow key={s.name} pluginId={pluginId} secret={s} />)}
        </div>
      )}
      {data.oauth.length > 0 && (
        <div className="flex flex-col gap-2">
          <h4 className={SECTION}>{t('Accounts')}</h4>
          {data.oauth.map((o) => <OAuthRow key={o.id} pluginId={pluginId} connection={o} active={active} />)}
        </div>
      )}
      {hooks.length > 0 && (
        <div className="flex flex-col gap-2">
          <h4 className={SECTION}>{t('Webhooks')}</h4>
          {hooks.map((h) => <WebhookRow key={h.id} pluginId={pluginId} hook={h} />)}
        </div>
      )}
    </section>
  )
}

type Secret = NonNullable<ReturnType<typeof usePluginSecrets>['data']>['secrets'][number]
type Connection = NonNullable<ReturnType<typeof usePluginSecrets>['data']>['oauth'][number]

function SecretRow({ pluginId, secret }: { pluginId: string; secret: Secret }) {
  const [value, setValue] = useState('')
  const [editing, setEditing] = useState(!secret.set)
  const save = useSetPluginSecret(pluginId)
  const clear = useClearPluginSecret(pluginId)
  const fail = (err: unknown) => toast({ message: errorMessage(err), level: 'error' })
  return (
    <div className="flex flex-col gap-1.5 rounded-control border border-border p-2.5" data-secret={secret.name}>
      <div className="flex items-center gap-2">
        <KeyRound className="h-4 w-4 shrink-0 text-muted" />
        <span className="min-w-0 flex-1">
          <span className="block text-[13.5px] font-medium">{secret.label}</span>
          <code className="text-[11.5px] text-muted">{secret.name}</code>
        </span>
        {secret.set ? <Badge tone="success">{secret.value_hint ?? t('Is set')}</Badge> : <Badge>{t('Not set')}</Badge>}
      </div>
      {secret.help && <p className="text-[12.5px] text-muted">{secret.help}</p>}
      {editing ? (
        <form className="flex gap-2" onSubmit={(e) => {
          e.preventDefault()
          if (!value) return
          save.mutate({ name: secret.name, value }, { onSuccess: () => { setValue(''); setEditing(false) }, onError: fail })
        }}>
          <Input type="password" autoComplete="off" spellCheck={false} value={value} onChange={(e) => setValue(e.target.value)}
            aria-label={t('Value of {name}', { name: secret.label })} placeholder={t('Paste the value')} className="flex-1" />
          <Button size="sm" variant="primary" type="submit" disabled={!value || save.isPending}>{t('Save')}</Button>
          {secret.set && <Button size="sm" variant="ghost" type="button" onClick={() => setEditing(false)}>{t('Cancel')}</Button>}
        </form>
      ) : (
        <div className="flex gap-2">
          <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>{t('Replace')}</Button>
          <Button size="sm" variant="ghost" disabled={clear.isPending} onClick={() => clear.mutate(secret.name, { onError: fail })}>{t('Remove')}</Button>
        </div>
      )}
    </div>
  )
}

function OAuthRow({ pluginId, connection, active }: { pluginId: string; connection: Connection; active: boolean }) {
  const connect = useConnectPluginOAuth(pluginId)
  const disconnect = useDisconnectPluginOAuth(pluginId)
  const fail = (err: unknown) => toast({ message: errorMessage(err), level: 'error' })
  const provider = connection.provider === 'generic' ? connection.authorize_host : connection.provider
  return (
    <div className="flex flex-col gap-1.5 rounded-control border border-border p-2.5" data-oauth={connection.id}>
      <div className="flex items-center gap-2">
        <Link2 className="h-4 w-4 shrink-0 text-muted" />
        <span className="min-w-0 flex-1 text-[13.5px] font-medium">{t('Account at {provider}', { provider })}</span>
        {connection.connected ? <Badge tone="success">{t('Connected')}</Badge> : <Badge>{t('Not connected')}</Badge>}
      </div>
      <p className="text-[12.5px] text-muted">{t('Scopes: {scopes}', { scopes: (connection.connected ? connection.granted_scopes : connection.scopes).join(', ') || '—' })}</p>
      <p className="break-all text-[12px] text-muted">{t('Redirect address to register with the provider:')} <code>{connection.redirect_uri}</code></p>
      <div className="flex gap-2">
        {connection.connected ? (
          <Button size="sm" variant="ghost" icon={<Unlink className="h-3.5 w-3.5" />} disabled={disconnect.isPending}
            onClick={() => disconnect.mutate(connection.id, { onError: fail })}>{t('Disconnect')}</Button>
        ) : (
          <Button size="sm" variant="primary" disabled={!active || connect.isPending}
            onClick={() => connect.mutate(connection.id, { onSuccess: (r) => window.location.assign(r.url), onError: fail })}>{t('Connect')}</Button>
        )}
        {!active && !connection.connected && <span className="self-center text-[12px] text-muted">{t('Turn the plugin on to connect.')}</span>}
      </div>
    </div>
  )
}

type Hook = NonNullable<ReturnType<typeof usePluginWebhooks>['data']>['webhooks'][number]

/** A webhook's address, and a new signing secret shown once (the sender signs with it). */
function WebhookRow({ pluginId, hook }: { pluginId: string; hook: Hook }) {
  const rotate = useNewWebhookSecret(pluginId)
  const [secret, setSecret] = useState<string | null>(null)
  return (
    <div className="flex flex-col gap-1.5 rounded-control border border-border p-2.5" data-webhook={hook.id}>
      <div className="flex items-center gap-2">
        <Webhook className="h-4 w-4 shrink-0 text-muted" />
        <code className="min-w-0 flex-1 break-all text-[12px]">{hook.url}</code>
      </div>
      <p className="text-[12.5px] text-muted">{t('Requests must be signed with the secret (X-Anemo-Signature and X-Anemo-Timestamp). At most {n} an hour.', { n: hook.max_per_hour })}</p>
      {secret ? (
        <div className="flex flex-col gap-1">
          <p className="text-[12.5px] font-medium">{t('The new signing secret, shown only now:')}</p>
          <code data-webhook-secret className="select-all break-all rounded-control bg-surface-2 px-2 py-1 text-[12px]">{secret}</code>
        </div>
      ) : (
        <div>
          <Button size="sm" variant="ghost" disabled={rotate.isPending}
            onClick={() => rotate.mutate(hook.id, { onSuccess: (r) => setSecret(r.secret), onError: (err) => toast({ message: errorMessage(err), level: 'error' }) })}>
            {t('New signing secret')}
          </Button>
        </div>
      )}
    </div>
  )
}
