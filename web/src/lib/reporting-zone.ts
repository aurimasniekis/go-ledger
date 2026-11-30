import { createContext, useContext } from 'react'

/**
 * The reporting time zone (GET /me reporting.timezone), for freshness and "today". The shell provides it once /me has
 * loaded; outside it (the /design gallery's static samples, unit tests) it is UTC.
 */
export const ReportingZoneContext = createContext<string>('UTC')

export function useReportingZone(): string {
  return useContext(ReportingZoneContext)
}
