/**
 * Phase 3.2 — Task Observer.
 *
 * A bounded, in-memory event stream for task/workflow execution: started,
 * progress, completed, failed, retry. Subscribers are notified synchronously
 * on each event; rotation drops the oldest events once maxEvents is reached.
 * Defensive copies on every read; callers can never mutate the stream.
 */

export type TaskEventType = "started" | "progress" | "completed" | "failed" | "retry";

export interface TaskEvent {
  eventId: string;
  taskId: string;
  type: TaskEventType;
  message: string;
  createdAt: string;
}

export interface TaskStats {
  totalEvents: number;
  byType: Record<TaskEventType, number>;
  byTask: Record<string, number>;
}

export const TASK_EVENT_TYPES: readonly TaskEventType[] = ["started", "progress", "completed", "failed", "retry"];

const DEFAULT_MAX_EVENTS = 500;

let eventCounter = 0;

function nowIso(): string {
  return new Date().toISOString();
}

function nextEventId(): string {
  eventCounter += 1;
  return `evt_${Date.now().toString(36)}_${eventCounter.toString(36)}`;
}

function copyEvent(event: TaskEvent): TaskEvent {
  return { ...event };
}

export class TaskObserver {
  private readonly events: TaskEvent[] = [];
  private readonly listeners = new Set<(event: TaskEvent) => void>();
  private readonly maxEvents: number;

  constructor(maxEvents = DEFAULT_MAX_EVENTS) {
    this.maxEvents = maxEvents > 0 ? Math.floor(maxEvents) : DEFAULT_MAX_EVENTS;
  }

  /** Record a new event. Returns the stored copy. */
  observe(taskId: string, type: TaskEventType, message: string): TaskEvent {
    const id = typeof taskId === "string" && taskId.length > 0 ? taskId : "unknown";
    const eventType: TaskEventType = TASK_EVENT_TYPES.includes(type) ? type : "progress";
    const event: TaskEvent = {
      eventId: nextEventId(),
      taskId: id,
      type: eventType,
      message: typeof message === "string" ? message : String(message ?? ""),
      createdAt: nowIso(),
    };
    this.events.push(event);
    this.rotateEvents();
    for (const listener of this.listeners) listener(copyEvent(event));
    return copyEvent(event);
  }

  /** Alias for observe(). */
  record(taskId: string, type: TaskEventType, message: string): TaskEvent {
    return this.observe(taskId, type, message);
  }

  /** All events, newest-last, for one task (or the whole stream when omitted). */
  getEvents(taskId?: string): TaskEvent[] {
    const out = taskId === undefined ? this.events : this.events.filter((event) => event.taskId === taskId);
    return out.map(copyEvent);
  }

  getLatestEvent(taskId?: string): TaskEvent | undefined {
    const events = this.getEvents(taskId);
    return events.length > 0 ? copyEvent(events[events.length - 1]) : undefined;
  }

  subscribe(listener: (event: TaskEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Drop oldest events beyond maxEvents. Returns how many were removed. */
  rotateEvents(): number {
    const overflow = this.events.length - this.maxEvents;
    if (overflow <= 0) return 0;
    this.events.splice(0, overflow);
    return overflow;
  }

  getStats(): TaskStats {
    const byType: Record<TaskEventType, number> = { started: 0, progress: 0, completed: 0, failed: 0, retry: 0 };
    const byTask: Record<string, number> = {};
    for (const event of this.events) {
      byType[event.type] += 1;
      byTask[event.taskId] = (byTask[event.taskId] ?? 0) + 1;
    }
    return { totalEvents: this.events.length, byType, byTask };
  }

  /** Clear events (optionally scoped to one task). Returns how many were removed. */
  clear(taskId?: string): number {
    if (taskId === undefined) {
      const removed = this.events.length;
      this.events.splice(0, this.events.length);
      return removed;
    }
    let removed = 0;
    for (let i = this.events.length - 1; i >= 0; i--) {
      if (this.events[i].taskId === taskId) {
        this.events.splice(i, 1);
        removed += 1;
      }
    }
    return removed;
  }

  get size(): number {
    return this.events.length;
  }
}
