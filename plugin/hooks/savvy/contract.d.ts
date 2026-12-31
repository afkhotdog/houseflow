export type Phase = 'plan' | 'design' | 'delegate' | 'review' | 'close'

export type PlannedTask = {
  title: string
  tier: string
  after: number[]
  /** Its planned minutes of work; absent: none given. */
  minutes?: number
}

export type Flow = {
  title: string
  total: number
  done: number
  running: number
  phase: Phase
  isFinished: boolean
  tasks: PlannedTask[]
  /** True for the always-on feed: steps of the session's own task list, not a houseflow. */
  isAuto?: boolean
  /** When the flow finished, in ms: what the bar's finishing flourish is timed from. */
  doneAt?: number
  /** When the flow started, in ms: it names the job. */
  startedAt?: number
  /** It finished itself (all done, no agent at work for a few minutes) at an answered turn. */
  isSelfFinished?: boolean
}

export type PlanStatus = 'pending' | 'in_progress' | 'completed'

export type PlanItem = {
  /** The terminal task tools name a task by id; the list tools have none. */
  id?: string
  content: string
  status: PlanStatus
}

/** The session's own task list, as its tools last wrote it. */
export type AutoPlan = {
  items: PlanItem[]
  isDismissed: boolean
  /** When the list finished, so the bar can leave a while later; null while it has not. */
  doneAt: number | null
}

export type AgentStatus = 'running' | 'done' | 'failed'

export type AgentRun = {
  id: string
  agentId?: string
  type: string
  description: string
  model: string
  effort?: string
  status: AgentStatus
  startedAt: number
  endedAt?: number
  /** The size of its last model request, in tokens. */
  contextTokens: number
  steps: number
  round: number
  /** What the worker is doing: the kind of its latest tool call. */
  kind?: string
  /** Self-reported by the worker through the `step` tool. */
  stepDone?: number
  stepTotal?: number
  stepNote?: string
}

/**
 * What the band draws of one run: the agents list without its per-request figures, so a
 * worker's tokens, cost and steps do not redraw the band.
 */
export type CrewRun = {
  id: string
  description: string
  status: AgentStatus
  /** What it is doing (the kind of its latest tool call); null before its first. */
  kind?: string | null
  /** Its savvy tier, or `other`. */
  tier?: string
  /** Its steps done, as a share to a twentieth; null when it reports none. */
  at?: number | null
  /** Its steps, done of planned; null when it reports none. */
  steps?: { done: number; total: number } | null
  /** It runs on Fable (or Mythos): the line says so in gold. */
  isFable?: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'savvy-progress': {
      flow: Flow | null
      plan: AutoPlan | null
      agents: AgentRun[]
      crew: Shaped<CrewRun[]>
    }
  }
}
