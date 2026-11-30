import { QueryClient } from '@tanstack/react-query'

/** The app's one query cache (main.tsx gives it to React; the router's loaders fill it ahead). */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30_000, retry: 1, refetchOnWindowFocus: false },
  },
})
