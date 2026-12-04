import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type Schemas, unwrap } from '@/api/client'

export type DailyBriefSettings = Schemas['DailyBriefSettings']
export type DailyBriefOut = Schemas['DailyBriefOut']
export type DailyBriefState = Schemas['DailyBriefStateOut']
export type DailyBriefMcpTool = Schemas['DailyBriefMcpToolOut']

export const dailyBriefKey = ['daily-brief'] as const
export const dailyBriefMcpToolsKey = ['daily-brief', 'mcp-tools'] as const

/** Latest Daily Brief + rolling last 7 runs; polls briskly while a refresh is running. */
export function useDailyBrief() {
  return useQuery({
    queryKey: dailyBriefKey,
    queryFn: async () => unwrap(await api.GET('/api/daily-brief')),
    refetchInterval: (query) => (query.state.data?.running ? 2000 : false),
  })
}

export function useRefreshDailyBrief() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async () => unwrap(await api.POST('/api/daily-brief/refresh')),
    onSuccess: () => void qc.invalidateQueries({ queryKey: dailyBriefKey }),
  })
}

/** Enabled MCP tools across enabled servers, annotated with read-only status. */
export function useDailyBriefMcpTools() {
  return useQuery({
    queryKey: dailyBriefMcpToolsKey,
    queryFn: async () => unwrap(await api.GET('/api/daily-brief/mcp-tools')),
  })
}
