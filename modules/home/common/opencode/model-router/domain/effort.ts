import type { Candidate } from "./catalog"

export type Decision = Readonly<{ model: string; effort?: string }> | undefined

export function decision(candidate: Candidate | undefined, selectedEffort: string | undefined, explicitEffort?: string): Decision {
  if (!candidate) return undefined
  const effort = explicitEffort && candidate.efforts.includes(explicitEffort)
    ? explicitEffort
    : !explicitEffort && selectedEffort && candidate.efforts.includes(selectedEffort)
      ? selectedEffort
      : undefined
  return { model: candidate.id, ...(effort ? { effort } : {}) }
}
