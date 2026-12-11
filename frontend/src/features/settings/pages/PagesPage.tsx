/**
 * Settings > Pages: where each page of the app goes: on the rail (tablets and computers),
 * in the launcher ("All", a phone's More), or off; and in what order. On phones, start with the phone's
 * four tabs (`phone_tabs`, spec 28 §3). Saved at once (settings section `navigation`).
 */
import { ArrowDown, ArrowUp, LayoutGrid, Plus, RotateCcw } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { Button } from '@/components/ui/Button'
import { Card, CardBody, CardHeader } from '@/components/ui/Card'
import { Select } from '@/components/ui/Select'
import { useDeviceClass } from '@/hooks/useDeviceClass'
import { cn } from '@/lib/cn'
import { msg, t } from '@/lib/i18n'
import { useSaveSection } from '../api'
import {
  ALWAYS_ON, DEFAULT_NAVIGATION, movePage, type Navigation, PAGE_INFO, type PageId, type PhoneTab, phoneTabChoices, type Place, PLACES, setPhoneTab, shiftPage, useNavigation,
} from '../navigation'

const PLACE_LABEL: Record<Place, string> = { pinned: msg('Rail'), more: msg('All pages'), off: msg('Off') }
const PLACE_HINT: Record<Place, string> = {
  pinned: msg('On the rail at the left, on tablets and computers.'),
  more: msg('One step away, under “All” on the rail and under “More” on a phone.'),
  off: msg('Not part of your Anemo: in no menu and not in search.'),
}
const ARROW = 'press flex h-8 w-8 shrink-0 items-center justify-center rounded-control text-muted hover:bg-surface-hover hover:text-text disabled:pointer-events-none disabled:opacity-30 pointer-coarse:h-10 pointer-coarse:w-10 relative touch-target'

function PageRow({ id, index, count, place, onMove, onShift }: {
  id: PageId
  index: number
  count: number
  place: Place
  onMove: (place: Place) => void
  onShift: (by: -1 | 1) => void
}) {
  const { icon: Icon, label, title } = PAGE_INFO[id]
  const name = t(title ?? label)
  const places = ALWAYS_ON.includes(id) ? PLACES.filter((p) => p !== 'off') : PLACES
  return (
    <li className="flex items-center gap-1 py-1.5 sm:gap-2">
      <Icon className={cn('h-[17px] w-[17px] shrink-0 max-[360px]:hidden', place === 'off' ? 'text-subtle' : 'text-muted')} aria-hidden />
      <span data-page-name className={cn('min-w-0 flex-1 text-base font-medium wrap-anywhere max-[380px]:text-sm', place === 'off' && 'text-muted')}>{name}</span>
      {place !== 'off' && (
        <>
          <button type="button" className={ARROW} disabled={index === 0} onClick={() => onShift(-1)}
            aria-label={t('Move {page} up', { page: name })} title={t('Move up')}>
            <ArrowUp className="h-4 w-4" />
          </button>
          <button type="button" className={ARROW} disabled={index === count - 1} onClick={() => onShift(1)}
            aria-label={t('Move {page} down', { page: name })} title={t('Move down')}>
            <ArrowDown className="h-4 w-4" />
          </button>
        </>
      )}
      <Select className={cn(
        'w-24 shrink-0 gap-1 px-1.5 text-sm max-[380px]:w-20 sm:w-40 sm:px-3 sm:text-base',
        'max-sm:h-auto! max-sm:min-h-11 max-sm:leading-tight max-sm:[&>span:first-child]:whitespace-normal max-sm:[&>span:first-child]:wrap-anywhere',
      )} aria-label={t('Where {page} goes', { page: name })} value={place}
        onValueChange={(v) => onMove(v as Place)}
        options={places.map((p) => ({ value: p, label: t(PLACE_LABEL[p]) }))} />
    </li>
  )
}

/** A phone tab's name: its page's, or More. */
const tabName = (tab: PhoneTab) => (tab === 'more' ? t('More') : t(PAGE_INFO[tab].title ?? PAGE_INFO[tab].label))

/**
 * The phone's four tabs, with the new-chat ＋ fixed between the second and the third. A
 * page already in another slot swaps with it; More can move but not go (its slot offers
 * only the other tabs), so every page stays reachable.
 */
function PhoneTabs({ navigation, onChange }: { navigation: Navigation; onChange: (next: Navigation) => void }) {
  const slot = (index: number) => {
    const tab = navigation.phone_tabs[index]
    const Icon = tab === 'more' ? LayoutGrid : PAGE_INFO[tab].icon
    const label = t('Tab {n}', { n: index + 1 })
    return (
      <li key={index} className="flex items-center gap-2 py-1.5">
        <span className="w-14 shrink-0 text-sm text-muted">{label}</span>
        <Select icon={<Icon className="size-4 shrink-0" aria-hidden />} className="min-w-0 flex-1 md:max-w-64" aria-label={label} value={tab}
          onValueChange={(v) => onChange({ ...navigation, phone_tabs: setPhoneTab(navigation.phone_tabs, index, v as PhoneTab) })}
          options={phoneTabChoices(navigation, index).map((choice) => ({ value: choice, label: tabName(choice) }))} />
      </li>
    )
  }
  return (
    <ol aria-label={t('Phone tabs')} className="divide-y divide-border">
      {slot(0)}
      {slot(1)}
      <li aria-label={t('New chat, always in the middle')} className="flex items-center gap-2 py-2.5 text-sm text-muted">
        <span className="w-14 shrink-0" />
        <span className="flex h-7 w-9 items-center justify-center rounded-control bg-accent text-accent-contrast" aria-hidden><Plus className="h-4 w-4" /></span>
        {t('New chat, always in the middle')}
      </li>
      {slot(2)}
      {slot(3)}
    </ol>
  )
}

export function PagesPage() {
  const phone = useDeviceClass().device === 'phone'
  const navigation = useNavigation()
  const save = useSaveSection('navigation')
  const change = (next: Navigation) => {
    if (next !== navigation) save.mutate(next)
  }
  const isDefault = JSON.stringify(navigation) === JSON.stringify(DEFAULT_NAVIGATION)
  const withTools = (Object.keys(PAGE_INFO) as PageId[]).filter((id) => PAGE_INFO[id].hasTools).map((id) => t(PAGE_INFO[id].label)).join(', ')

  const tabs = (
    <Card id="phone-tabs">
      <CardHeader title={t('Phone tabs')}
        description={t('The four tabs along the bottom of a phone, around the button for a new chat. More is always one of them: it opens every other page.')} />
      <CardBody>
        <PhoneTabs navigation={navigation} onChange={change} />
      </CardBody>
    </Card>
  )

  return (
    <div className="flex flex-col gap-(--card-gap)">
      {phone && tabs}
      <Card className="max-[380px]:[--card-x:0.625rem]">
        <CardHeader title={t('Pages')}
          description={t('Choose which pages are on the rail, which wait one step away under “All”, and which you don’t use at all.')}
          actions={
            <Button size="sm" variant="secondary" className="shrink-0" icon={<RotateCcw className="h-3.5 w-3.5" />}
              disabled={isDefault} onClick={() => change(DEFAULT_NAVIGATION)}>
              {t('Reset')}
            </Button>
          } />
        <CardBody className="flex flex-col gap-5">
          {PLACES.map((place) => (
            <section key={place} id={place === 'pinned' ? 'rail' : place === 'more' ? 'all-pages' : 'off'} aria-label={t(PLACE_LABEL[place])}>
              <h4 className="text-xs font-semibold uppercase tracking-wider text-subtle">{t(PLACE_LABEL[place])}</h4>
              <p className="mt-0.5 text-sm text-muted">{t(PLACE_HINT[place])}</p>
              {navigation[place].length === 0 ? (
                <p className="mt-2 rounded-control border border-dashed border-border px-3 py-2.5 text-sm text-subtle">
                  {place === 'off' ? t('Every page is on.') : t('No pages here.')}
                </p>
              ) : (
                <ul className="mt-1.5 divide-y divide-border">
                  {navigation[place].map((id, index) => (
                    <PageRow key={id} id={id} index={index} count={navigation[place].length} place={place}
                      onMove={(to) => change(movePage(navigation, id, to))}
                      onShift={(by) => change(shiftPage(navigation, id, by))} />
                  ))}
                </ul>
              )}
            </section>
          ))}
          {save.isError && <p className="text-sm text-error">{errorMessage(save.error)}</p>}
        </CardBody>
      </Card>

      {!phone && tabs}

      <Card>
        <CardHeader title={t('What turning a page off does')} />
        <CardBody className="flex flex-col gap-2 text-sm text-muted">
          <p>{t('The page leaves the rail, the launcher, the phone tabs and the search box, its widgets leave Home, and its address leads Home. Nothing is deleted: turn it back on and everything is as you left it.')}</p>
          <p>{t('Agents lose the tools of these pages when they are off, and are not told about them: {pages}. This applies from the next message on.', { pages: withTools })}</p>
          <p>{t('Home, the Inbox and Chats stay on: the app opens on Home, approvals wait in the Inbox, and your conversations are in Chats.')}</p>
        </CardBody>
      </Card>
    </div>
  )
}
