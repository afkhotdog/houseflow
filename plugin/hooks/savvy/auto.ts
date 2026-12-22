// The always-on feed for the progress bar.
//
// Savvy's bar is fed by /houseflow reporting its plan. This lets the same bar follow the task
// list every session keeps, whoever started the work: the desktop app's plan tool
// (`mcp__ccd_turn__update_plan`, closed by `mcp__ccd_turn__wrap_up`), and the terminal's
// TodoWrite and TaskCreate / TaskUpdate. With no list, running subagents still show as work.
//
// Pure reducers only: the atom lives in register.tsx, where `claude plugin validate` reads
// every state reference.

import type { AutoPlan, Flow, PlanItem, PlanStatus } from './types'

export const MAX_ITEMS = 50
// How long a finished bar stays before it leaves by itself.
export const DONE_LINGER_MS = 15_000

const STATUSES: readonly PlanStatus[] = ['pending', 'in_progress', 'completed']

const isStatus = (value: unknown): value is PlanStatus => typeof value === 'string' && (STATUSES as readonly string[]).includes(value)

const fresh = (items: PlanItem[]): AutoPlan => ({ items: items.slice(0, MAX_ITEMS), isDismissed: false, doneAt: null })

// Rows as a list tool wrote them: anything without text is dropped, an unknown status is pending.
function itemsOf(rows: unknown): PlanItem[] | null {
  if (!Array.isArray(rows)) return null
  const out: PlanItem[] = []
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) continue
    const { content, status } = row as { content?: unknown; status?: unknown }
    if (typeof content !== 'string' || content.trim() === '') continue
    out.push({ content: content.trim(), status: isStatus(status) ? status : 'pending' })
  }
  return out
}

export const isFinished = (plan: AutoPlan | null): boolean =>
  plan !== null && plan.items.length > 0 && plan.items.every(item => item.status === 'completed')

/**
 * The desktop app's plan tool: `items` replaces the list; `advance` completes the step in
 * progress and starts the next pending one; `done` (1-based) completes steps and `start`
 * (1-based) puts one in progress.
 */
export function fromPlanCall(prev: AutoPlan | null, input: unknown): AutoPlan | null {
  if (typeof input !== 'object' || input === null) return prev
  const call = input as { items?: unknown; advance?: unknown; done?: unknown; start?: unknown }
  const replaced = itemsOf(call.items)
  if (replaced !== null) return replaced.length > 0 ? fresh(replaced) : null
  if (prev === null) return prev
  let items = prev.items
  if (call.advance === true) {
    const at = items.findIndex(item => item.status === 'in_progress')
    items = items.map((item, i) => (i === at ? { ...item, status: 'completed' as const } : item))
    const nextUp = items.findIndex(item => item.status === 'pending')
    if (nextUp >= 0 && !items.some(item => item.status === 'in_progress')) {
      items = items.map((item, i) => (i === nextUp ? { ...item, status: 'in_progress' as const } : item))
    }
  }
  if (Array.isArray(call.done)) {
    const done = new Set(call.done.filter((n): n is number => Number.isInteger(n)).map(n => n - 1))
    items = items.map((item, i) => (done.has(i) ? { ...item, status: 'completed' as const } : item))
  }
  if (Number.isInteger(call.start)) {
    const at = (call.start as number) - 1
    items = items.map((item, i) => (i === at && item.status !== 'completed' ? { ...item, status: 'in_progress' as const } : item))
  }
  return items === prev.items ? prev : { ...prev, items }
}

// The turn's wrap-up checks off whatever is left.
export function allDone(prev: AutoPlan | null): AutoPlan | null {
  if (prev === null || prev.items.every(item => item.status === 'completed')) return prev
  return { ...prev, items: prev.items.map(item => ({ ...item, status: 'completed' as const })) }
}

/**
 * The turn's wrap-up as called: `blocked: true` says the work waits on the user, so nothing is checked off and
 * the line keeps the step it stands at. (The line has no words or colour of its own for waiting.)
 */
export function wrappedUp(prev: AutoPlan | null, input: unknown): AutoPlan | null {
  const isBlocked = typeof input === 'object' && input !== null && (input as { blocked?: unknown }).blocked === true
  return isBlocked ? prev : allDone(prev)
}

// The terminal's TodoWrite: the whole list each time.
export function fromTodos(prev: AutoPlan | null, todos: unknown): AutoPlan | null {
  const items = itemsOf(todos)
  if (items === null) return prev
  return items.length > 0 ? fresh(items) : null
}

// The terminal's TaskCreate, once it answered with the task's id. A list that had finished or
// was dismissed starts over.
export function withTask(prev: AutoPlan | null, id: unknown, subject: unknown): AutoPlan | null {
  if (typeof id !== 'string' || id === '' || typeof subject !== 'string' || subject.trim() === '') return prev
  const item: PlanItem = { id, content: subject.trim(), status: 'pending' }
  if (prev === null || prev.isDismissed || isFinished(prev)) return fresh([item])
  if (prev.items.some(known => known.id === id)) return prev
  return { ...prev, items: [...prev.items, item].slice(-MAX_ITEMS) }
}

// The terminal's TaskUpdate: a status change, a new subject, or the task deleted.
export function withTaskUpdate(prev: AutoPlan | null, input: unknown): AutoPlan | null {
  if (prev === null || typeof input !== 'object' || input === null) return prev
  const { taskId, status, subject } = input as { taskId?: unknown; status?: unknown; subject?: unknown }
  if (typeof taskId !== 'string' || !prev.items.some(item => item.id === taskId)) return prev
  if (status === 'deleted') {
    const items = prev.items.filter(item => item.id !== taskId)
    return items.length > 0 ? { ...prev, items } : null
  }
  return {
    ...prev,
    items: prev.items.map(item =>
      item.id !== taskId
        ? item
        : { ...item, status: isStatus(status) ? status : item.status, content: typeof subject === 'string' && subject.trim() !== '' ? subject.trim() : item.content },
    ),
  }
}

// Stamps the moment a list finished, and clears the stamp when it is no longer finished.
export function stamped(plan: AutoPlan | null, at: number): AutoPlan | null {
  if (plan === null) return plan
  const done = isFinished(plan)
  if (done && plan.doneAt === null) return { ...plan, doneAt: at }
  if (!done && plan.doneAt !== null) return { ...plan, doneAt: null }
  return plan
}

// What a new prompt leaves of the last one's list: a finished or dismissed one is gone.
export function onNewTurn(plan: AutoPlan | null): AutoPlan | null {
  if (plan === null) return plan
  return isFinished(plan) || plan.isDismissed ? null : plan
}

/**
 * The bar's flow for the always-on feed, or null when there is nothing to show. With a list:
 * the step in progress as the title and completed steps of the total. With none: the running
 * subagents, named by the first one's task.
 */
export function flowOf(plan: AutoPlan | null, running: readonly { description: string }[]): Flow | null {
  if (plan !== null && plan.isDismissed) return null
  if (plan !== null && plan.items.length > 0) {
    const done = plan.items.filter(item => item.status === 'completed').length
    const current =
      plan.items.find(item => item.status === 'in_progress') ??
      (done === plan.items.length ? plan.items[plan.items.length - 1] : plan.items.find(item => item.status === 'pending')) ??
      plan.items[0]
    return {
      title: current?.content ?? '',
      total: plan.items.length,
      done,
      running: running.length,
      phase: 'delegate',
      isFinished: done === plan.items.length,
      tasks: [],
      isAuto: true,
    }
  }
  if (running.length === 0) return null
  return {
    title: running[0]?.description.trim() || 'Subagents',
    total: 0,
    done: 0,
    running: running.length,
    phase: 'delegate',
    isFinished: false,
    tasks: [],
    isAuto: true,
  }
}
