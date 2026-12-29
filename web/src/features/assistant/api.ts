import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { usePagedList } from '@/lib/paged'
import { sortingKey } from '@/features/sorting/api'
import type { Answered, Assistant, AssistantTerms, Question, SortedBy, SortingResults } from './types'

export const useAssistant = (enabled = true) =>
  useQuery({
    queryKey: [...sortingKey, 'assistant'],
    enabled,
    queryFn: ({ signal }) => apiFetch<Assistant>('/api/v1/assistant', { signal }),
    refetchInterval: (q) => (q.state.data?.run?.state === 'running' ? 2000 : false),
  })

const CONSENT = '/api/v1/assistant/consent'
export const useTerms = (enabled = true) =>
  useQuery({ queryKey: [...sortingKey, 'consent'], enabled, queryFn: ({ signal }) => apiFetch<AssistantTerms>(CONSENT, { signal }) })
/** Agrees to exactly the list that was shown; the server refuses another one. */
export const grantConsent = (t: AssistantTerms) => apiFetch<AssistantTerms>(CONSENT, { method: 'POST', json: { fields: t.sends.map((s) => s.id), text_version: t.text_version } })
export const revokeConsent = () => apiFetch<AssistantTerms>(CONSENT + '/revoke', { method: 'POST', json: {} })

export const useQuestions = (enabled = true) => usePagedList<Question>([...sortingKey, 'questions'], '/api/v1/assistant/questions', { limit: '200' }, { enabled })
export const answerQuestion = (transactionId: string, option: number) =>
  apiFetch<Answered>(`/api/v1/transactions/${encodeURIComponent(transactionId)}/question/answer`, { method: 'POST', json: { option } })

/** This month's sorted transactions and the counts of the whole month. */
export const useResults = (by: SortedBy | undefined, enabled = true) =>
  useInfiniteQuery({
    queryKey: [...sortingKey, 'results', by ?? 'all'],
    enabled,
    initialPageParam: '',
    queryFn: ({ pageParam, signal }) => {
      const q = new URLSearchParams({ limit: '10' })
      if (by) q.set('by', by)
      if (pageParam) q.set('cursor', pageParam)
      return apiFetch<SortingResults>('/api/v1/sorting-results?' + q, { signal })
    },
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  })
