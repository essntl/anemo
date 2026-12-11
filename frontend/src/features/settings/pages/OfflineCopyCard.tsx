/**
 * Settings → General → Offline copy (docs/specs/43-offline-copy.md): per device, off by
 * default. On: this device keeps what the pages showed (and captures made offline) so the app
 * opens at once and works read-only without a connection. Off, "Delete the copy" or signing
 * out removes it.
 */
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Card, CardHeader } from '@/components/ui/Card'
import { SettingRow, SettingRows } from '@/components/ui/SettingRow'
import { toast } from '@/components/ui/toast'
import { dateLocale, t } from '@/lib/i18n'
import { clearOfflineCopy, offlineCopyOn, offlineCopySavedAt, setOfflineCopy } from '@/lib/offlineCopy'

export function OfflineCopyCard() {
  const [on, setOn] = useState(offlineCopyOn)
  const [savedAt, setSavedAt] = useState<number | null>(null)
  useEffect(() => {
    if (on) void offlineCopySavedAt().then(setSavedAt)
  }, [on])
  return (
    <Card id="offline-copy">
      <CardHeader title={t('Offline copy')}
        description={t('Off by default: your data stays on your server. On, this device keeps what the pages showed, so Anemo opens at once and can be read without a connection; captures made offline are sent when you are back.')} />
      <SettingRows>
        <SettingRow title={t('Keep a copy on this device')}
          description={on && savedAt ? t('Last saved {when}.', { when: new Date(savedAt).toLocaleString(dateLocale(), { dateStyle: 'medium', timeStyle: 'short' }) }) : t('Only this device. Signing out deletes the copy.')}
          checked={on} onCheckedChange={(next) => { setOn(next); void setOfflineCopy(next) }} />
        {on && (
          <SettingRow title={t('Delete the copy now')} description={t('It is kept again from the next page you open.')}
            control={<Button size="sm" variant="secondary" onClick={() => void clearOfflineCopy().then(() => { setSavedAt(null); toast({ message: t('The copy on this device is deleted.') }) })}>{t('Delete')}</Button>} />
        )}
      </SettingRows>
    </Card>
  )
}
