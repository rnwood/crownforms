import type { AchieveFormEngine, EngineOptions, RendererMode, SubmitContext } from "@crownforms/core";

export function defaultEngineOptions(options: Omit<EngineOptions, "onChange" | "mode"> | undefined, mode: RendererMode): EngineOptions {
  return { ...options, mode };
}

export function defaultSubmitHandler() {
  return {
    message: "Your answers were processed in the browser. No data was sent because no submit handler was configured.",
  };
}

export function createSubmitContext(engine: AchieveFormEngine): SubmitContext {
  return {
    values: engine.allValues(),
    tokens: engine.buildTokens(),
    payload: engine.buildSubmissionPayload(),
    snapshot: engine.getSnapshot(),
  };
}
