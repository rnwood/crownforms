import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  fieldDomId,
  FormAuthorityClientError,
  type AuthoritativeFieldView,
  type AuthoritativeSessionResponse,
  type AuthoritativeViewState,
  type FormAuthorityClient,
  type FormChoice,
} from "@crownforms/core";
import { GovUkPage, type GovUkPageProps } from "../layout/GovUkPage";
import { GovUkErrorSummary, GovUkPanel, GovUkSummaryList } from "../components/GovUkComponents";
import { hasHtmlMarkup, sanitizeFormHtml } from "../achieve/sanitize";

export interface ServerFormRendererProps {
  client: FormAuthorityClient;
  /** Form id to create a new session for (unless sessionId/initialResponse is supplied). */
  formId?: string;
  /** Resume an existing server session. */
  sessionId?: string;
  /** Optional initial response (for SSR/tests) to avoid an initial create/get fetch. */
  initialResponse?: AuthoritativeSessionResponse;
  chrome?: boolean;
  page?: Partial<Omit<GovUkPageProps, "children">>;
  backHref?: string;
  onBackToStart?: () => void;
  onReady?: (response: AuthoritativeSessionResponse) => void;
  onResponse?: (response: AuthoritativeSessionResponse) => void;
  onSubmitted?: (response: AuthoritativeSessionResponse) => void;
  onAction?: (field: AuthoritativeFieldView) => void;
  /** Idempotency key factory for submit (one key is kept per session). */
  idempotencyKey?: () => string;
}

type RepeaterContext = {
  field: AuthoritativeFieldView;
  path: Array<{ fieldKey: string; index: number }>;
};

type RepeaterTarget = RepeaterContext & { leafKey: string; leafValue: unknown };

function isDisplayView(field: AuthoritativeFieldView): boolean {
  return ["html", "static", "heading", "divider", "button", "hidden", "group", "repeater", "calculated"].includes(field.type);
}

function defaultViewValue(field: AuthoritativeFieldView): unknown {
  if (field.type === "checkbox") return false;
  if (field.type === "checkboxes" || field.type === "file") return [];
  return "";
}

function collectViewValues(fields: AuthoritativeFieldView[], target?: RepeaterTarget, segIndex = 0): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const field of fields) {
    if (!field.visible || field.type === "hidden") continue;
    if (field.type === "group") {
      Object.assign(output, collectViewValues(field.children ?? [], target, segIndex));
      continue;
    }
    if (field.type === "repeater") {
      const segment = target?.path[segIndex];
      if (target && segment && segment.fieldKey === field.key) {
        output[field.key] = (field.instances ?? []).map((instance, index) => {
          if (index !== segment.index) return collectViewValues(instance.fields);
          if (segIndex === target.path.length - 1) {
            const item = collectViewValues(instance.fields);
            item[target.leafKey] = target.leafValue;
            return item;
          }
          return collectViewValues(instance.fields, target, segIndex + 1);
        });
      } else {
        output[field.key] = (field.instances ?? []).map((instance) => collectViewValues(instance.fields));
      }
      continue;
    }
    if (isDisplayView(field) || field.readOnly) continue;
    output[field.key] = field.value !== undefined ? field.value : defaultViewValue(field);
  }
  return output;
}

function readString(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

function interpolateMessage(template: string, reference: string, title: string, submittedAt: string): string {
  return template
    .replaceAll("{{0}}", reference)
    .replaceAll("#HIDDENUNQFORMREFNO#", reference)
    .replaceAll("{{1}}", title)
    .replaceAll("{{5}}", submittedAt.slice(0, 10));
}

function findActiveSection(view: AuthoritativeViewState) {
  if (view.phase !== "form" || !view.sectionId) return undefined;
  return view.sections.find((section) => section.id === view.sectionId && section.visible);
}

function collectAllFields(fields: AuthoritativeFieldView[]): AuthoritativeFieldView[] {
  const result: AuthoritativeFieldView[] = [];
  const visit = (list: AuthoritativeFieldView[]): void => {
    for (const field of list) {
      if (!field.visible) continue;
      result.push(field);
      if (field.children?.length) visit(field.children);
      for (const instance of field.instances ?? []) visit(instance.fields);
    }
  };
  visit(fields);
  return result;
}

/**
 * Server-authoritative frontend renderer. It renders only the backend view
 * state and sends input/navigation/submit commands to the authoritative API;
 * the browser never evaluates rules or calculations for trust decisions.
 */
export function ServerFormRenderer({
  client,
  formId,
  sessionId,
  initialResponse,
  chrome = true,
  page,
  backHref = "/",
  onBackToStart,
  onReady,
  onResponse,
  onSubmitted,
  onAction,
  idempotencyKey,
}: ServerFormRendererProps) {
  const [response, setResponse] = useState<AuthoritativeSessionResponse | null>(initialResponse ?? null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(0);
  const [localValues, setLocalValues] = useState<Record<string, unknown>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [lookupChoices, setLookupChoices] = useState<Record<string, FormChoice[]>>({});
  const [lookupErrors, setLookupErrors] = useState<Record<string, string>>({});
  const requestedLookups = useRef(new Set<string>());
  const callbacksRef = useRef({ onReady, onResponse, onSubmitted });
  callbacksRef.current = { onReady, onResponse, onSubmitted };
  const submittedNotifiedRef = useRef(false);
  const idempotencyKeyRef = useRef<string | null>(null);
  const responseRef = useRef<AuthoritativeSessionResponse | null>(response);
  responseRef.current = response;
  const chainRef = useRef<Promise<void>>(Promise.resolve());
  const pendingRef = useRef(0);

  const applyResponse = useCallback((next: AuthoritativeSessionResponse) => {
    responseRef.current = next;
    setResponse(next);
    callbacksRef.current.onResponse?.(next);
    if (next.view.status === "submitted" && !submittedNotifiedRef.current) {
      submittedNotifiedRef.current = true;
      callbacksRef.current.onSubmitted?.(next);
    }
  }, []);

  useEffect(() => {
    if (initialResponse) {
      applyResponse(initialResponse);
      callbacksRef.current.onReady?.(initialResponse);
      return;
    }
    let cancelled = false;
    setLoadError(null);
    setErrorMessage(null);
    setBusy(true);
    const load = async (): Promise<AuthoritativeSessionResponse> => {
      if (sessionId) return client.getSession(sessionId);
      if (!formId) throw new Error("ServerFormRenderer requires formId, sessionId or initialResponse.");
      return client.createSession(formId);
    };
    load()
      .then((loaded) => {
        if (cancelled) return;
        applyResponse(loaded);
        callbacksRef.current.onReady?.(loaded);
      })
      .catch((error: unknown) => {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (!cancelled) setBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [applyResponse, client, formId, initialResponse, sessionId]);

  const handleClientError = useCallback(
    async (error: unknown) => {
      setErrorMessage(error instanceof Error ? error.message : String(error));
      if (error instanceof FormAuthorityClientError) {
        const body = error.body as { view?: AuthoritativeViewState } | undefined;
        if (body?.view) {
          setResponse((current) => (current ? { ...current, view: body.view! } : current));
        }
        if (error.status === 409) {
          const current = responseRef.current;
          if (current) {
            try {
              applyResponse(await client.getSession(current.view.sessionId));
            } catch {
              // Keep the error message; next user action will retry.
            }
          }
        }
      }
    },
    [applyResponse, client],
  );

  const enqueueCommand = useCallback(
    (command: (current: AuthoritativeSessionResponse) => Promise<AuthoritativeSessionResponse>) => {
      const execute = async (): Promise<void> => {
        const current = responseRef.current;
        if (!current) return;
        setErrorMessage(null);
        try {
          applyResponse(await command(current));
        } catch (error) {
          await handleClientError(error);
        }
      };
      pendingRef.current += 1;
      setPending(pendingRef.current);
      const next = chainRef.current.then(execute, execute).finally(() => {
        pendingRef.current = Math.max(0, pendingRef.current - 1);
        setPending(pendingRef.current);
        if (pendingRef.current === 0) setLocalValues({});
      });
      chainRef.current = next;
      return next;
    },
    [applyResponse, handleClientError],
  );

  const currentResponse = response;
  const view = currentResponse?.view;

  // Load choices for visible lookup-backed fields from the authoritative backend.
  useEffect(() => {
    if (!currentResponse || !view) return;
    const allFields = collectAllFields(view.sections.flatMap((section) => (section.visible ? section.fields : [])));
    for (const field of allFields) {
      if (!field.lookup) continue;
      const key = `${currentResponse.view.sessionId}:${currentResponse.view.revision}:${field.key}`;
      if (requestedLookups.current.has(key)) continue;
      requestedLookups.current.add(key);
      void client
        .lookup(currentResponse.view.sessionId, field.key)
        .then((result) => {
          setLookupChoices((current) => ({ ...current, [field.key]: result.choices }));
          setLookupErrors((current) => {
            const next = { ...current };
            delete next[field.key];
            return next;
          });
        })
        .catch((error: unknown) => {
          setLookupErrors((current) => ({ ...current, [field.key]: error instanceof Error ? error.message : String(error) }));
        });
    }
  }, [client, currentResponse, view]);

  const applyChange = useCallback(
    (fieldKey: string, value: unknown, repeater?: RepeaterContext) => {
      const current = responseRef.current;
      if (!current) return;
      if (repeater) {
        const rootValues = collectViewValues([repeater.field], {
          ...repeater,
          leafKey: fieldKey,
          leafValue: value,
          path: repeater.path,
        }) as Record<string, unknown>;
        const nextRoot = rootValues[repeater.field.key];
        void enqueueCommand((latest) =>
          client.applyInputs(latest.view.sessionId, latest.view.revision, { [repeater.field.key]: nextRoot }),
        );
        return;
      }
      // Optimistic display only: the server view replaces this once the queued PATCH completes.
      setLocalValues((previous) => ({ ...previous, [fieldKey]: value }));
      void enqueueCommand((latest) =>
        client.applyInputs(latest.view.sessionId, latest.view.revision, { [fieldKey]: value }),
      );
    },
    [client, enqueueCommand],
  );

  const applyRepeaterArray = useCallback(
    (field: AuthoritativeFieldView, nextArray: Array<Record<string, unknown>>) => {
      void enqueueCommand((latest) =>
        client.applyInputs(latest.view.sessionId, latest.view.revision, { [field.key]: nextArray }),
      );
    },
    [client, enqueueCommand],
  );

  const navigate = useCallback(
    (action: "next" | "previous") => {
      void enqueueCommand((current) => client.navigate(current.view.sessionId, current.view.revision, action));
    },
    [client, enqueueCommand],
  );

  const submit = useCallback(() => {
    void enqueueCommand((current) => {
      if (!idempotencyKeyRef.current) {
        idempotencyKeyRef.current = idempotencyKey?.() ?? `${current.view.sessionId}-${Date.now()}`;
      }
      return client.submit(current.view.sessionId, current.view.revision, idempotencyKeyRef.current);
    });
  }, [client, enqueueCommand, idempotencyKey]);
  const actionsBusy = busy || pending > 0;

  const errorSummary = view ? (
    <GovUkErrorSummary
      id={`server-form-error-summary-${view.sessionId}`}
      errors={view.errors.map((error) => ({ text: error.message, href: `#${error.targetId}` }))}
    />
  ) : null;

  const renderField = (field: AuthoritativeFieldView, repeater?: RepeaterContext, keyPrefix = ""): ReactNode => {
    if (!field.visible || field.type === "hidden") return null;
    const id = keyPrefix ? `${fieldDomId(field.key)}-${keyPrefix}` : fieldDomId(field.key);
    const errorMessages = field.errors ?? [];
    const fieldError = errorMessages[0];
    const hint = field.hint;
    const hintId = `${id}-hint`;
    const errorId = `${id}-error`;
    const describedBy = [hint ? hintId : "", fieldError ? errorId : ""].filter(Boolean).join(" ") || undefined;
    const label = field.label || field.key;
    const hintNode = hint ? (
      <div className="govuk-hint" id={hintId}>
        {hint}
      </div>
    ) : null;
    const errorNode = fieldError ? (
      <p className="govuk-error-message" id={errorId}>
        <span className="govuk-visually-hidden">Error:</span> {fieldError}
      </p>
    ) : null;
    const disabled = busy || field.readOnly;

    if (field.type === "html") {
      return (
        <div key={`${keyPrefix}-${field.key}`} className="cf-form-html govuk-body" data-server-field-key={field.key}>
          {field.label ? <h2 className="govuk-heading-m">{field.label}</h2> : null}
          <div dangerouslySetInnerHTML={{ __html: sanitizeFormHtml(field.content ?? field.description ?? "") }} />
        </div>
      );
    }
    if (field.type === "static") {
      const content = field.content ?? "";
      return (
        <div key={`${keyPrefix}-${field.key}`} className="cf-form-static govuk-body" data-server-field-key={field.key}>
          {content ? (
            hasHtmlMarkup(content) ? (
              <div dangerouslySetInnerHTML={{ __html: sanitizeFormHtml(content) }} />
            ) : (
              content.split("\n").map((line, index) => (
                <p className="govuk-body" key={index}>
                  {line}
                </p>
              ))
            )
          ) : (
            <p className="govuk-body">{label}</p>
          )}
        </div>
      );
    }
    if (field.type === "heading") {
      return (
        <h2 key={`${keyPrefix}-${field.key}`} className="govuk-heading-m" data-server-field-key={field.key}>
          {label}
        </h2>
      );
    }
    if (field.type === "divider") {
      return <hr key={`${keyPrefix}-${field.key}`} className="govuk-section-break govuk-section-break--l govuk-section-break--visible" />;
    }
    if (field.type === "button") {
      return (
        <div key={`${keyPrefix}-${field.key}`} className="govuk-form-group">
          <button type="button" className="govuk-button govuk-button--secondary" id={id} disabled={actionsBusy} onClick={() => onAction?.(field)}>
            {label}
          </button>
        </div>
      );
    }
    if (field.type === "group") {
      return (
        <div key={`${keyPrefix}-${field.key}`} className="cf-form-group" data-server-field-key={field.key}>
          {field.label ? <legend className="govuk-fieldset__legend govuk-fieldset__legend--m">{field.label}</legend> : null}
          {(field.children ?? []).map((child) => renderField(child, repeater, keyPrefix))}
        </div>
      );
    }
    if (field.type === "repeater") {
      const instances = field.instances ?? [];
      const canAdd = field.maxItems === undefined || instances.length < field.maxItems;
      const canRemove = instances.length > (field.minItems ?? 0);
      const rootRepeater: RepeaterContext = repeater ?? { field, path: [] };
      const applyItems = (items: Array<Record<string, unknown>>): void => {
        if (repeater) applyChange(field.key, items, repeater);
        else applyRepeaterArray(field, items);
      };
      return (
        <div key={`${keyPrefix}-${field.key}`} className="cf-form-repeater govuk-form-group" data-server-field-key={field.key}>
          <fieldset className="govuk-fieldset">
            <legend className="govuk-fieldset__legend govuk-fieldset__legend--m">{label}</legend>
            {hintNode}
            {errorNode}
            {instances.map((instance) => {
              const path = [...rootRepeater.path, { fieldKey: field.key, index: instance.index }];
              const scopeKey = path.map((segment) => `${segment.fieldKey}-${segment.index}`).join("-");
              return (
                <div className="cf-form-repeater__item" key={`${field.key}-${instance.index}`}>
                  <h3 className="govuk-heading-s">{(field.label || "Item") + " " + (instance.index + 1)}</h3>
                  {instance.fields.map((child) => renderField(child, { field: rootRepeater.field, path }, scopeKey))}
                  {canRemove && field.removeLabel ? (
                    <button
                      type="button"
                      className="govuk-button govuk-button--warning govuk-button--secondary"
                      disabled={actionsBusy}
                      onClick={() => {
                        const values = collectViewValues([field]);
                        const items = Array.isArray(values[field.key]) ? (values[field.key] as Array<Record<string, unknown>>) : [];
                        items.splice(instance.index, 1);
                        applyItems(items);
                      }}
                    >
                      {field.removeLabel}
                    </button>
                  ) : null}
                </div>
              );
            })}
            {canAdd ? (
              <button
                type="button"
                className="govuk-button govuk-button--secondary"
                disabled={actionsBusy}
                onClick={() => {
                  const values = collectViewValues([field]);
                  const items = Array.isArray(values[field.key]) ? (values[field.key] as Array<Record<string, unknown>>) : [];
                  items.push({});
                  applyItems(items);
                }}
              >
                {field.addLabel ?? "Add another"}
              </button>
            ) : null}
          </fieldset>
        </div>
      );
    }

    const value =
      !repeater && Object.prototype.hasOwnProperty.call(localValues, field.key)
        ? localValues[field.key]
        : field.value;
    const choices = field.lookup ? lookupChoices[field.key] ?? field.options ?? [] : field.options ?? [];
    const lookupError = field.lookup ? lookupErrors[field.key] : undefined;
    const optionsNode = field.lookup && lookupError ? <p className="govuk-error-message">Could not load choices: {lookupError}</p> : null;
    const update = (next: unknown): void => applyChange(field.key, next, repeater);
    const inputClass = `govuk-input${fieldError ? " govuk-input--error" : ""}`;
    const wrapper = (control: ReactNode, className = "govuk-form-group") => (
      <div
        key={`${keyPrefix}-${field.key}`}
        className={`${className}${fieldError ? " govuk-form-group--error" : ""}`}
        data-server-field-key={field.key}
      >
        <label className="govuk-label" htmlFor={id}>
          {label}
        </label>
        {hintNode}
        {errorNode}
        {optionsNode}
        {control}
      </div>
    );

    if (field.type === "checkbox") {
      return (
        <div
          key={`${keyPrefix}-${field.key}`}
          className={`govuk-form-group${fieldError ? " govuk-form-group--error" : ""}`}
          data-server-field-key={field.key}
        >
          <div className="govuk-checkboxes" data-module="govuk-checkboxes">
            <div className="govuk-checkboxes__item">
              <input
                className="govuk-checkboxes__input"
                id={id}
                name={field.key}
                type="checkbox"
                checked={value === true}
                disabled={disabled}
                aria-describedby={describedBy}
                onChange={(event) => update(event.currentTarget.checked)}
              />
              <label className="govuk-label govuk-checkboxes__label" htmlFor={id}>
                {label}
              </label>
              {hintNode}
              {errorNode}
            </div>
          </div>
        </div>
      );
    }

    if (field.type === "checkboxes") {
      const selected = Array.isArray(value) ? value.map(String) : [];
      return (
        <div
          key={`${keyPrefix}-${field.key}`}
          className={`govuk-form-group${fieldError ? " govuk-form-group--error" : ""}`}
          data-server-field-key={field.key}
        >
          <fieldset className="govuk-fieldset">
            <legend className="govuk-fieldset__legend">{label}</legend>
            {hintNode}
            {errorNode}
            {optionsNode}
            <div className="govuk-checkboxes" data-module="govuk-checkboxes">
              {choices.map((option) => {
                const optionId = `${id}-${option.value.replace(/[^A-Za-z0-9_-]/g, "-")}`;
                return (
                  <div className="govuk-checkboxes__item" key={option.value}>
                    <input
                      className="govuk-checkboxes__input"
                      id={optionId}
                      type="checkbox"
                      value={option.value}
                      checked={selected.includes(option.value)}
                      disabled={disabled || option.disabled}
                      onChange={(event) => {
                        const next = new Set(selected);
                        if (event.currentTarget.checked) next.add(option.value);
                        else next.delete(option.value);
                        update([...next]);
                      }}
                    />
                    <label className="govuk-label govuk-checkboxes__label" htmlFor={optionId}>
                      {option.label}
                    </label>
                  </div>
                );
              })}
            </div>
          </fieldset>
        </div>
      );
    }

    if (field.type === "radio") {
      const selected = readString(value);
      return (
        <div
          key={`${keyPrefix}-${field.key}`}
          className={`govuk-form-group${fieldError ? " govuk-form-group--error" : ""}`}
          data-server-field-key={field.key}
        >
          <fieldset className="govuk-fieldset">
            <legend className="govuk-fieldset__legend">{label}</legend>
            {hintNode}
            {errorNode}
            {optionsNode}
            <div className="govuk-radios" data-module="govuk-radios">
              {choices.map((option) => {
                const optionId = `${id}-${option.value.replace(/[^A-Za-z0-9_-]/g, "-")}`;
                return (
                  <div className="govuk-radios__item" key={option.value}>
                    <input
                      className="govuk-radios__input"
                      id={optionId}
                      type="radio"
                      name={field.key}
                      value={option.value}
                      checked={selected === option.value}
                      disabled={disabled || option.disabled}
                      onChange={() => update(option.value)}
                    />
                    <label className="govuk-label govuk-radios__label" htmlFor={optionId}>
                      {option.label}
                    </label>
                  </div>
                );
              })}
            </div>
          </fieldset>
        </div>
      );
    }

    if (field.type === "select" || field.type === "lookup") {
      const selected = field.multiple && Array.isArray(value) ? value.map(String) : readString(value);
      return wrapper(
        <select
          className={`govuk-select${fieldError ? " govuk-select--error" : ""}`}
          id={id}
          name={field.key}
          value={selected}
          multiple={Boolean(field.multiple)}
          disabled={disabled}
          aria-describedby={describedBy}
          aria-invalid={fieldError ? true : undefined}
          onChange={(event) => {
            if (field.multiple) update(Array.from(event.currentTarget.selectedOptions).map((option) => option.value));
            else update(event.currentTarget.value);
          }}
        >
          {!field.multiple ? <option value="">{field.selectLabel ?? "Select an option"}</option> : null}
          {choices.map((option) => (
            <option key={option.value} value={option.value} disabled={option.disabled}>
              {option.label}
            </option>
          ))}
        </select>,
      );
    }

    if (field.type === "textarea" || field.type === "richText") {
      return wrapper(
        <textarea
          className={`govuk-textarea${fieldError ? " govuk-textarea--error" : ""}`}
          id={id}
          name={field.key}
          rows={field.layout?.rows ?? 5}
          value={readString(value)}
          disabled={disabled}
          aria-describedby={describedBy}
          aria-invalid={fieldError ? true : undefined}
          onChange={(event) => update(event.currentTarget.value)}
        />,
      );
    }

    if (field.type === "file") {
      return wrapper(
        <div>
          <input className="govuk-file-upload" id={id} type="file" disabled />
          <p className="govuk-hint">File uploads require a host file-upload endpoint.</p>
        </div>,
      );
    }

    if (field.type === "calculated") {
      return wrapper(
        <input className="govuk-input" id={id} value={readString(value)} readOnly disabled aria-describedby={describedBy} />,
      );
    }

    const inputType = field.type === "date" ? "date" : field.type === "datetime" ? "datetime-local" : field.type === "time" ? "time" : "text";
    const inputMode = field.type === "number" ? "decimal" : undefined;
    return wrapper(
      <input
        className={inputClass}
        id={id}
        name={field.key}
        type={inputType}
        inputMode={inputMode}
        value={readString(value)}
        placeholder={field.placeholder}
        readOnly={field.readOnly}
        disabled={disabled}
        aria-describedby={describedBy}
        aria-invalid={fieldError ? true : undefined}
        onChange={(event) => update(field.type === "number" ? event.currentTarget.value : event.currentTarget.value)}
      />,
    );
  };

  if (loadError) {
    const content = (
      <div className="govuk-error-summary" role="alert">
        <h1 className="govuk-error-summary__title">This form could not be loaded</h1>
        <div className="govuk-error-summary__body">
          <p className="govuk-body">{loadError}</p>
          {onBackToStart ? (
            <p className="govuk-body">
              <a
                className="govuk-link"
                href={backHref}
                onClick={(event) => {
                  event.preventDefault();
                  onBackToStart();
                }}
              >
                Back
              </a>
            </p>
          ) : null}
        </div>
      </div>
    );
    return chrome ? (
      <GovUkPage
        phase="alpha"
        phaseText="This is a new service - your feedback will help us to improve it."
        {...page}
        serviceName={page?.serviceName ?? "CrownForms"}
      >
        {content}
      </GovUkPage>
    ) : (
      <main className="govuk-main-wrapper">{content}</main>
    );
  }

  if (!currentResponse || !view) {
    return (
      <div role="status" aria-live="polite">
        {busy || loadError === null ? "Loading form." : loadError}
      </div>
    );
  }

  const definition = currentResponse.definition;
  let inner: ReactNode;
  if (view.phase === "success") {
    const confirmation = view.confirmation;
    const template = confirmation?.message ?? definition.submission?.message ?? "";
    const submittedAt = confirmation?.submittedAt ? String(confirmation.submittedAt) : "";
    const message = template ? interpolateMessage(template, confirmation?.reference ?? "", definition.title ?? definition.name, submittedAt) : "";
    inner = (
      <>
        {errorSummary}
        <GovUkPanel title="Application complete">
          <p className="govuk-body">Your reference number</p>
          <p className="govuk-body">
            <strong>{confirmation?.reference}</strong>
          </p>
        </GovUkPanel>
        {message ? <p className="govuk-body cf-form-message">{message}</p> : null}
      </>
    );
  } else if (view.phase === "check") {
    const grouped = new Map<string, Array<{ key: string; label: string; value: string }>>();
    for (const row of view.summary ?? []) {
      const group = grouped.get(row.sectionTitle || row.sectionId) ?? [];
      group.push({ key: row.key, label: row.label, value: row.value });
      grouped.set(row.sectionTitle || row.sectionId, group);
    }
    inner = (
      <>
        {errorSummary}
        {errorMessage ? (
          <div className="govuk-error-summary" role="alert">
            <h2 className="govuk-error-summary__title">There is a problem</h2>
            <div className="govuk-error-summary__body">
              <p className="govuk-body">{errorMessage}</p>
            </div>
          </div>
        ) : null}
        <h1 className="govuk-heading-xl">Check your answers</h1>
        {[...grouped.entries()].map(([title, rows]) => (
          <div key={title}>
            <h2 className="govuk-heading-m">{title}</h2>
            <GovUkSummaryList rows={rows} />
          </div>
        ))}
        <div className="govuk-button-group">
          <button
            type="button"
            className="govuk-button"
            data-module="govuk-button"
            id="server-submit"
            disabled={actionsBusy}
            onClick={submit}
          >
            {actionsBusy ? "Submitting." : definition.submission?.continueLabel ?? "Submit"}
          </button>
          <button
            type="button"
            className="govuk-button govuk-button--secondary"
            disabled={actionsBusy}
            onClick={() => navigate("previous")}
          >
            Back
          </button>
        </div>
      </>
    );
  } else {
    const section = findActiveSection(view);
    const totalSteps = view.totalSteps;
    inner = (
      <form
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          navigate("next");
        }}
        noValidate
      >
        {view.step > 1 ? (
          <button type="button" className="govuk-back-link" disabled={actionsBusy} onClick={() => navigate("previous")}>
            Back
          </button>
        ) : null}
        {errorSummary}
        {errorMessage ? (
          <div className="govuk-error-summary" role="alert">
            <h2 className="govuk-error-summary__title">There is a problem</h2>
            <div className="govuk-error-summary__body">
              <p className="govuk-body">{errorMessage}</p>
            </div>
          </div>
        ) : null}
        {totalSteps > 1 ? (
          <div className="govuk-caption-l" aria-live="polite">
            Step {view.step} of {totalSteps}
          </div>
        ) : null}
        {section ? (
          <>
            <h1 className="govuk-heading-xl">{section.title || definition.title || definition.name}</h1>
            {section.description ? <p className="govuk-body-l">{section.description}</p> : null}
            {section.fields.map((field) => renderField(field))}
            <button type="submit" className="govuk-button" data-module="govuk-button" id="server-continue" disabled={actionsBusy}>
              Continue
            </button>
          </>
        ) : (
          <>
            <h1 className="govuk-heading-xl">{definition.title ?? definition.name}</h1>
            <p className="govuk-body">This form has no visible questions.</p>
            <button
              type="button"
              className="govuk-button"
              disabled={actionsBusy}
              onClick={() => navigate("next")}
            >
              Continue
            </button>
          </>
        )}
      </form>
    );
  }

  const wrapped = (
    <div data-server-form-id={view.sessionId} data-server-form-revision={view.revision}>
      {inner}
    </div>
  );
  if (!chrome) {
    return <main className={`govuk-main-wrapper ${page?.mainClasses ?? ""}`.trim()}>{wrapped}</main>;
  }
  const serviceName = page?.serviceName ?? definition.title ?? definition.name;
  return (
    <GovUkPage
      phase="alpha"
      phaseText="This is a new service - your feedback will help us to improve it."
      {...page}
      serviceName={serviceName}
    >
      {wrapped}
    </GovUkPage>
  );
}
