import { useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from "react";
import type {
  FormApi,
  FormApiHost,
  FormFlowProgress,
  FormPhase,
  FormValidationError,
} from "@crownforms/core";
import type { FormElement, Phase } from "./types";
import { filterErrorsForChangedValues } from "./FormValidation";
import { scrollToTop } from "./helpers";

/** Find the JavaScript API bound to a rendered form (by element, container or selector). */
export function getFormApi(target?: Element | Document | string | null): FormApi | undefined {
  if (typeof document === "undefined") return undefined;
  let element: Element | null = null;
  if (typeof target === "string") element = document.querySelector(target);
  else if (target && "querySelector" in target && !(target instanceof Element)) element = target.querySelector("[data-form-id]");
  else if (target) element = target;
  else element = document.querySelector("[data-form-id]");
  const direct = (element as FormElement | null)?.formApi;
  if (direct) return direct;
  const nested = element?.querySelector?.("[data-form-id]");
  return (nested as FormElement | null)?.formApi;
}

export interface FormApiHandlers {
  next: () => void;
  previous: () => void;
  submit: () => Promise<void>;
}

export interface FormApiHostBinding {
  phaseRef: RefObject<FormPhase>;
  stageRef: RefObject<string | null>;
  resultRef: RefObject<Record<string, unknown> | null>;
  handlersRef: RefObject<FormApiHandlers>;
  setErrors: Dispatch<SetStateAction<FormValidationError[]>>;
  setPhase: Dispatch<SetStateAction<Phase>>;
  setCurrentStageId: Dispatch<SetStateAction<string | null>>;
}

export function createFormApiHost({
  phaseRef,
  stageRef,
  resultRef,
  handlersRef,
  setErrors,
  setPhase,
  setCurrentStageId,
}: FormApiHostBinding): FormApiHost {
  return {
    getPhase: () => phaseRef.current,
    getStageId: () => stageRef.current,
    getResult: () => resultRef.current,
    goToStage: (stageId: string) => {
      setErrors([]);
      setPhase("form");
      setCurrentStageId(stageId);
      scrollToTop();
    },
    next: () => handlersRef.current.next(),
    previous: () => handlersRef.current.previous(),
    submit: () => handlersRef.current.submit(),
    valuesChanged: (changed: string[]) => {
      if (changed.length === 0) return;
      setErrors((current) => filterErrorsForChangedValues(current, changed));
    },
  };
}

export function bindFormApi({
  api,
  apiRef,
  root,
  onReady,
}: {
  api: FormApi;
  apiRef: RefObject<FormApi | null> | null | undefined;
  root: FormElement | null;
  onReady?: (api: FormApi) => void;
}): () => void {
  if (apiRef) apiRef.current = api;
  if (root) root.formApi = api;
  onReady?.(api);
  return () => {
    if (apiRef && apiRef.current === api) apiRef.current = null;
    if (root && root.formApi === api) delete root.formApi;
    api.dispose();
  };
}

export function useFormApiNotifications({
  api,
  phase,
  activeStageId,
  flowProgress,
  displayErrorKey,
  displayErrors,
}: {
  api: FormApi;
  phase: FormPhase;
  activeStageId: string | null;
  flowProgress: FormFlowProgress | null;
  displayErrorKey: string;
  displayErrors: FormValidationError[];
}): void {
  const previousPhaseRef = useRef<FormPhase>(phase);
  useEffect(() => {
    if (previousPhaseRef.current === phase) return;
    api.notify("phaseChange", { phase, previousPhase: previousPhaseRef.current });
    previousPhaseRef.current = phase;
  }, [phase, api]);
  const previousStageRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (previousStageRef.current === activeStageId) return;
    const previousStageId = previousStageRef.current ?? null;
    previousStageRef.current = activeStageId;
    api.notify("stageChange", { stageId: activeStageId, previousStageId, progress: flowProgress });
  }, [activeStageId, api]);
  const previousValidationKeyRef = useRef("");
  useEffect(() => {
    if (previousValidationKeyRef.current === displayErrorKey) return;
    previousValidationKeyRef.current = displayErrorKey;
    api.notify("validation", { errors: displayErrors });
  }, [displayErrorKey, api]);
}
