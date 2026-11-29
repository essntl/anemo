import { createContext, type ReactNode } from 'react'

/**
 * The project chip (All projects, Uncategorized, a project) of a page that filters by
 * project. The app layout provides it (app/ScopeControl) on those pages and <PageChips>
 * puts it first in the page's row of filter chips.
 */
export const ScopeChipContext = createContext<ReactNode>(null)
