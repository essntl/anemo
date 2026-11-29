/** Route `handle` for pages that render their own phone top bar (see AppLayout). */
export interface RouteHandle {
  /** The page has its own header everywhere and no phone tab bar (a conversation). */
  ownMobileHeader?: boolean
  /** The page has its own header on a phone only (an open document, a Claude Code job): the app's top bar is hidden there. */
  ownPhoneHeader?: boolean
}
