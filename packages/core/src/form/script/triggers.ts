import type { FormApi } from "../runtime/api";
import { executeScriptPlan } from "./execute";
import type { ScriptPlan, ScriptTrigger } from "./plan";

export interface ScriptRunContext {
  fieldKey?: string;
  changed?: string[];
}

export interface ScriptExecutionRecord {
  plan: ScriptPlan;
  trigger: ScriptTrigger;
  results: unknown[];
  errors: string[];
}

export interface AttachScriptPlansOptions {
  /** Run load/ready plans immediately and subscribe to change/action triggers (default true). */
  runInitial?: boolean;
  /** Called after every executed plan (also emitted as `api` `scriptExecuted`). */
  onExecuted?: (record: ScriptExecutionRecord) => void;
}

export interface ScriptPlanRunner {
  /** Plans managed by this runner (auto-run only). */
  readonly plans: ScriptPlan[];
  /** Run matching plans for a trigger. Used by renderers for validate/submit or by hosts manually. */
  run(trigger: ScriptTrigger, context?: ScriptRunContext): ScriptExecutionRecord[];
  dispose(): void;
}

const MAX_QUEUED_RUNS = 64;

/**
 * Attach a form's mapped `ScriptPlan`s to a `FormApi`: runs `load`/`ready`
 * plans when attached, queues matching `change` plans from API change events
 * and `click` plans from button `action` events, and exposes `run()` for
 * `validate`/`submit` triggers. Unmapped vendor statements are never executed.
 */
export function attachScriptPlans(api: FormApi, plans: ScriptPlan[], options: AttachScriptPlansOptions = {}): ScriptPlanRunner {
  const runnable = plans.filter((plan) => plan && plan.autoRun !== false);
  const unsubscribers: Array<() => void> = [];
  let disposed = false;
  let processing = false;
  let queuedRuns = 0;
  const queue: Array<{ trigger: ScriptTrigger; context: ScriptRunContext }> = [];

  const matches = (plan: ScriptPlan, trigger: ScriptTrigger, context: ScriptRunContext): boolean => {
    const planTrigger = plan.trigger ?? (trigger === "load" ? "load" : undefined);
    if (planTrigger !== trigger) return false;
    if (trigger === "change") {
      const fieldKey = plan.source.fieldKey;
      if (!fieldKey) return true;
      return Boolean(context.changed?.includes(fieldKey));
    }
    if (trigger === "click") {
      const fieldKey = plan.source.fieldKey;
      if (!fieldKey) return true;
      return context.fieldKey === fieldKey;
    }
    return true;
  };

  const executePlan = (plan: ScriptPlan, trigger: ScriptTrigger): ScriptExecutionRecord => {
    const outcome = executeScriptPlan(plan, api);
    const record: ScriptExecutionRecord = {
      plan,
      trigger,
      results: outcome.results,
      errors: outcome.errors,
    };
    api.notify("scriptExecuted", { plan, trigger, results: record.results, errors: record.errors });
    options.onExecuted?.(record);
    return record;
  };

  const executeMatching = (trigger: ScriptTrigger, context: ScriptRunContext = {}): ScriptExecutionRecord[] => {
    if (disposed) return [];
    const records: ScriptExecutionRecord[] = [];
    // Copy the list because scripts may change API state while iterating.
    for (const plan of runnable) {
      if (disposed) break;
      if (!matches(plan, trigger, context)) continue;
      records.push(executePlan(plan, trigger));
    }
    return records;
  };

  const processQueue = (): void => {
    if (processing || disposed) return;
    processing = true;
    try {
      while (!disposed && queue.length > 0 && queuedRuns < MAX_QUEUED_RUNS) {
        const next = queue.shift()!;
        queuedRuns += 1;
        executeMatching(next.trigger, next.context);
      }
      if (queue.length > 0) queue.length = 0;
    } finally {
      processing = false;
    }
  };

  const enqueue = (trigger: ScriptTrigger, context: ScriptRunContext = {}): void => {
    if (disposed) return;
    queue.push({ trigger, context });
    if (!processing) {
      queuedRuns = 0;
      processQueue();
    }
  };

  const hasChangePlans = runnable.some((plan) => plan.trigger === "change");
  const hasClickPlans = runnable.some((plan) => plan.trigger === "click");
  if (hasChangePlans) {
    unsubscribers.push(
      api.on("change", (event) => {
        if (event.changed.length > 0) enqueue("change", { changed: event.changed });
      }),
    );
  }
  if (hasClickPlans) {
    unsubscribers.push(
      api.on("action", (event) => {
        enqueue("click", { fieldKey: event.field.key });
      }),
    );
  }

  const runner: ScriptPlanRunner = {
    plans: runnable,
    run(trigger, context = {}) {
      return executeMatching(trigger, context);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      queue.length = 0;
      for (const unsubscribe of unsubscribers) unsubscribe();
      unsubscribers.length = 0;
    },
  };

  if (options.runInitial !== false) {
    // Run load then ready plans before queued change plans so initial setup is complete.
    processing = true;
    try {
      for (const initial of ["load", "ready"] as const) {
        for (const plan of runnable) {
          if (disposed) break;
          if (matches(plan, initial, {})) executePlan(plan, initial);
        }
      }
    } finally {
      processing = false;
    }
    queuedRuns = 0;
    processQueue();
  }

  return runner;
}
