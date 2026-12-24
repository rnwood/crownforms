import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { fieldAutocomplete, errorTargetHref } from "../form/a11y";
import {
  OTHER_CHOICE_VALUE,
  fieldAddressFields,
  fieldDomId,
  fieldMatrixConfig,
  fieldRangeConfig,
  fieldRatingConfig,
  isFileFieldType,
  FormAuthorityClientError,
  otherFieldKey,
  resolveConfirmationPage,
  whiteLabelBaseCss,
  type AuthoritativeFieldView,
  type AuthoritativeSessionResponse,
  type AuthoritativeViewState,
  type FormAuthorityClient,
  type FormChoice,
  type FormFileValue,
  type ResolvedTheme,
} from "@crownforms/core";
import { GovUkPage, type GovUkPageProps } from "../layout/GovUkPage";
import { WhiteLabelPage } from "../layout/WhiteLabelPage";
import { GovUkAlert, GovUkErrorSummary, GovUkSummaryList } from "../components/GovUkComponents";
import { ConfirmationPage } from "../form/ConfirmationPage";
import { hasHtmlMarkup, sanitizeFormHtml } from "../achieve/sanitize";
import {
  FILE_UPLOADS_UNAVAILABLE_MESSAGE,
  fileValues,
  formatFileSize,
  shouldAllowMultipleFiles,
  validateSelectedFile,
} from "../form/helpers";
import type { FormGeocodeAdapter, FormPaymentsAdapter, FormUploadsAdapter } from "../form/types";
import { SignatureControl } from "../form/FormField";
import { MapFieldControl } from "../form/MapField";
import { RichTextControl } from "../form/RichTextControl";
import { ServerPaymentField } from "./PaymentField";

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
  /** Upload endpoint adapter enabling `file` fields. */
  uploads?: FormUploadsAdapter | null;
  /** Alias for `uploads`. */
  uploadAdapter?: FormUploadsAdapter | null;
  /** Optional host geocoding adapter for `map` fields; falls back to manual coordinates without it. */
  geocode?: FormGeocodeAdapter | null;
  /** Force the GDS or optional non-GDS/white-label presentation. Defaults to theme.tokens.appearance.rendererStyle or "gds". */
  rendererStyle?: "gds" | "white-label";
  /** Host checkout adapter enabling `payment` fields (intents, status and outcomes). */
  payments?: FormPaymentsAdapter | null;
  /** Resolved flexible theme; defaults to the standard GOV.UK page chrome. */
  theme?: ResolvedTheme;
  /** Optional extra content rendered inside the form's main content (for example save-and-resume controls). */
  afterForm?: ReactNode;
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
  if (field.type === "checkboxes" || field.type === "ranking" || field.type === "file" || field.type === "image") return [];
  if (field.type === "matrix" || field.type === "address") return {};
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
    if (field.allowOther && field.otherValue !== undefined) output[otherFieldKey(field.key)] = field.otherValue;
  }
  return output;
}

function ServerFileField({
  field,
  id,
  name,
  describedBy,
  disabled,
  uploads,
  value,
  onChange,
}: {
  field: AuthoritativeFieldView;
  id: string;
  name: string;
  describedBy?: string;
  disabled: boolean;
  uploads: FormUploadsAdapter;
  value: unknown;
  onChange: (files: FormFileValue[]) => void;
}) {
  const [uploading, setUploading] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const files = fileValues(value);
  const multiple = field.type === "image" ? field.image?.multiple === true : shouldAllowMultipleFiles(field as never);
  const accept =
    field.validation?.accept?.join(",") ?? (field.type === "image" ? field.image?.accept?.trim() || "image/*" : undefined);
  const handleFiles = async (selected: File[]): Promise<void> => {
    setLocalError(null);
    if (selected.length === 0) return;
    let nextFiles = multiple ? [...files] : [];
    for (const file of selected) {
      const message = validateSelectedFile(field as never, file, nextFiles.length, uploads.maxBytes);
      if (message) {
        setLocalError(message);
        return;
      }
      setUploading(true);
      try {
        const uploaded = await uploads.upload(file);
        nextFiles = [...nextFiles, uploaded];
        onChange(nextFiles);
      } catch (error) {
        setLocalError(error instanceof Error ? error.message : String(error));
        break;
      } finally {
        setUploading(false);
      }
    }
  };
  const remove = async (file: FormFileValue): Promise<void> => {
    setLocalError(null);
    try {
      await uploads.remove?.(file);
    } catch {
      // Keep local removal even if the host delete call fails.
    }
    onChange(files.filter((candidate) => candidate.id !== file.id));
  };
  return (
    <div>
      <input
        className={`govuk-file-upload${localError ? " govuk-file-upload--error" : ""}`}
        id={id}
        name={name}
        type="file"
        accept={accept}
        multiple={multiple}
        disabled={disabled || uploading}
        aria-describedby={[describedBy, uploading ? `${id}-upload-status` : "", localError ? `${id}-local-error` : ""].filter(Boolean).join(" ") || undefined}
        aria-invalid={localError ? true : undefined}
        onChange={(event) => {
          const selected = Array.from(event.currentTarget.files ?? []);
          const input = event.currentTarget;
          void handleFiles(selected).finally(() => {
            input.value = "";
          });
        }}
      />
      {uploading ? (
        <p className="govuk-hint cf-upload-status" id={`${id}-upload-status`} role="status" aria-live="polite">
          Uploading…
        </p>
      ) : null}
      {localError ? (
        <p className="govuk-error-message cf-upload-error" id={`${id}-local-error`} role="alert">
          <span className="govuk-visually-hidden">Error:</span> {localError}
        </p>
      ) : null}
      {files.length > 0 ? (
        <ul className="govuk-list cf-upload-list govuk-!-margin-top-2">
          {files.map((file) => (
            <li key={file.id || file.name}>
              <span>{file.name}</span>
              {file.size ? (
                <span className="govuk-hint govuk-!-display-inline"> ({formatFileSize(file.size)})</span>
              ) : null}{" "}
              <button
                type="button"
                className="govuk-link cf-upload-remove"
                disabled={disabled || uploading}
                aria-label={`Remove ${file.name}`}
                onClick={() => void remove(file)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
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
  uploads,
  uploadAdapter,
  geocode = null,
  rendererStyle,
  payments,
  theme,
  afterForm,
}: ServerFormRendererProps) {
  const effectiveTheme = theme ?? page?.theme;
  const effectiveRendererStyle = rendererStyle ?? effectiveTheme?.tokens.appearance.rendererStyle ?? "gds";
  const uploadsAdapter = uploads ?? uploadAdapter ?? null;
  const [response, setResponse] = useState<AuthoritativeSessionResponse | null>(initialResponse ?? null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(0);
  const [localValues, setLocalValues] = useState<Record<string, unknown>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [dismissedErrorSignature, setDismissedErrorSignature] = useState<string | null>(null);
  const [errorFocusSignal, setErrorFocusSignal] = useState(0);
  const [errorMessageDismissed, setErrorMessageDismissed] = useState(false);
  const [lookupChoices, setLookupChoices] = useState<Record<string, FormChoice[]>>({});
  const [lookupErrors, setLookupErrors] = useState<Record<string, string>>({});
  const [lookupLoading, setLookupLoading] = useState<Record<string, boolean>>({});
  const [lookupLoaded, setLookupLoaded] = useState<Record<string, boolean>>({});
  const requestedLookups = useRef(new Map<string, string>());
  const callbacksRef = useRef({ onReady, onResponse, onSubmitted });
  callbacksRef.current = { onReady, onResponse, onSubmitted };
  const submittedNotifiedRef = useRef(false);
  const idempotencyKeyRef = useRef<string | null>(null);
  const responseRef = useRef<AuthoritativeSessionResponse | null>(response);
  responseRef.current = response;
  // The authority hides values on the success view; retain the last visible
  // values so confirmation templates can interpolate `{{field:key}}` safely.
  const confirmationValuesRef = useRef<Record<string, unknown>>(initialResponse?.view.values ?? {});
  const chainRef = useRef<Promise<void>>(Promise.resolve());
  const pendingRef = useRef(0);

  const applyResponse = useCallback((next: AuthoritativeSessionResponse) => {
    responseRef.current = next;
    if (next.view.phase !== "success") {
      confirmationValuesRef.current = next.view.values ?? {};
    }
    setResponse(next);
    if (next.view.errors.length > 0) {
      setDismissedErrorSignature(null);
      setErrorFocusSignal((value) => value + 1);
    }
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
      if (sessionId) {
        try {
          return await client.getSession(sessionId);
        } catch (error) {
          // A stale local/resume session id should not strand the user; start a fresh draft when possible.
          if (
            formId &&
            error instanceof FormAuthorityClientError &&
            (error.status === 403 || error.status === 404)
          ) {
            return client.createSession(formId);
          }
          throw error;
        }
      }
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
      const message = error instanceof Error ? error.message : String(error);
      const body = error instanceof FormAuthorityClientError
        ? (error.body as { view?: AuthoritativeViewState } | undefined)
        : undefined;
      const hasViewErrors = Boolean(body?.view && body.view.errors.length > 0);
      // Validation errors are already announced by the error summary; avoid a second duplicate alert.
      setErrorMessage(hasViewErrors && message === "Validation failed." ? null : message);
      setErrorMessageDismissed(false);
      if (error instanceof FormAuthorityClientError) {
        if (body?.view) {
          setResponse((current) => (current ? { ...current, view: body.view! } : current));
          if (body.view.errors.length > 0) {
            setDismissedErrorSignature(null);
            setErrorFocusSignal((value) => value + 1);
          }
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
        setErrorMessageDismissed(false);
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

  const requestLookup = useCallback(
    (sessionId: string, fieldKey: string): void => {
      setLookupLoading((current) => ({ ...current, [fieldKey]: true }));
      void client
        .lookup(sessionId, fieldKey)
        .then((result) => {
          setLookupChoices((current) => ({ ...current, [fieldKey]: result.choices }));
          setLookupErrors((current) => {
            const next = { ...current };
            delete next[fieldKey];
            return next;
          });
          setLookupLoaded((current) => ({ ...current, [fieldKey]: true }));
        })
        .catch((error: unknown) => {
          setLookupErrors((current) => ({ ...current, [fieldKey]: error instanceof Error ? error.message : String(error) }));
        })
        .finally(() => {
          setLookupLoading((current) => ({ ...current, [fieldKey]: false }));
        });
    },
    [client],
  );

  // Load choices for visible lookup-backed fields from the authoritative backend,
  // respecting each field's run policy (initial, onChange, manual or once).
  useEffect(() => {
    if (!currentResponse || !view) return;
    const allFields = collectAllFields(view.sections.flatMap((section) => (section.visible ? section.fields : [])));
    for (const field of allFields) {
      if (!field.lookup) continue;
      const trigger = field.lookupTrigger ?? "initial";
      if (trigger === "manual") continue;
      const key = `${currentResponse.view.sessionId}:${field.key}`;
      const signature =
        trigger === "onChange" ? `onChange:${field.lookupDependencyKey ?? currentResponse.view.revision}` : trigger;
      if (requestedLookups.current.get(key) === signature) continue;
      requestedLookups.current.set(key, signature);
      requestLookup(currentResponse.view.sessionId, field.key);
    }
  }, [currentResponse, requestLookup, view]);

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

  const errorSummaryId = view ? `server-form-error-summary-${view.sessionId}` : "";
  const errorSignature = view ? view.errors.map((error) => `${error.message}|${error.targetId}|${error.path ?? ""}`).join("||") : "";
  const lastFocusedErrorSignal = useRef(0);
  useEffect(() => {
    if (!view || view.errors.length === 0) {
      setDismissedErrorSignature(null);
      return;
    }
    if (errorFocusSignal === 0 || errorFocusSignal === lastFocusedErrorSignal.current) return;
    lastFocusedErrorSignal.current = errorFocusSignal;
    if (dismissedErrorSignature === errorSignature) return;
    const target = document.getElementById(errorSummaryId);
    if (target instanceof HTMLElement) target.focus({ preventScroll: true });
  }, [errorFocusSignal, errorSummaryId, errorSignature, dismissedErrorSignature, view]);
  const errorSummary =
    view && view.errors.length > 0 && dismissedErrorSignature !== errorSignature ? (
      <GovUkErrorSummary
        id={errorSummaryId}
        errors={view.errors.map((error) => ({ text: error.message, href: `#${errorTargetHref(error)}` }))}
        onDismiss={() => setDismissedErrorSignature(errorSignature)}
      />
    ) : null;

  const renderField = (field: AuthoritativeFieldView, repeater?: RepeaterContext, keyPrefix = ""): ReactNode => {
    if (!field.visible || field.type === "hidden") return null;
    const id = keyPrefix ? `${fieldDomId(field.key)}-${keyPrefix}` : fieldDomId(field.key);
    const errorMessages = field.errors ?? [];
    const fieldError = errorMessages[0];
    const fieldHint = field.hint;
    const hint =
      fieldHint ??
      (field.type === "map" ? "Enter coordinates as latitude, longitude (for example 53.0, -2.0)." : undefined);
    const scopedName = `${field.key}-${keyPrefix || "root"}`;
    const hintId = `${id}-hint`;
    const errorId = `${id}-error`;
    const describedBy = [hint ? hintId : "", fieldError ? errorId : ""].filter(Boolean).join(" ") || undefined;
    const label = field.label || field.key;
    const hiddenLabel = field.layout?.labelPosition === "hidden";
    const runtimeField = field as unknown as { props?: Record<string, unknown>; extensions?: Record<string, unknown> };
    const isPassword =
      field.type === "password" ||
      field.layout?.displayStyle === "password" ||
      runtimeField.props?.inputType === "password" ||
      (typeof runtimeField.extensions?.goss === "object" &&
        runtimeField.extensions.goss !== null &&
        (runtimeField.extensions.goss as Record<string, unknown>).inputType === "password");
    const autocomplete = fieldAutocomplete(field, {
      key: field.key,
      label,
      type: isPassword ? "password" : field.type,
      password: isPassword,
    });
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
      const children = (field.children ?? []).map((child) => renderField(child, repeater, keyPrefix));
      if (!field.label) {
        return (
          <div key={`${keyPrefix}-${field.key}`} className="cf-form-group" data-server-field-key={field.key}>
            {children}
          </div>
        );
      }
      return (
        <fieldset
          key={`${keyPrefix}-${field.key}`}
          className="govuk-fieldset cf-form-group"
          data-server-field-key={field.key}
        >
          <legend className={`govuk-fieldset__legend govuk-fieldset__legend--m${hiddenLabel ? " govuk-visually-hidden" : ""}`}>
            {field.label}
          </legend>
          {children}
        </fieldset>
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
            <legend className={`govuk-fieldset__legend govuk-fieldset__legend--m${hiddenLabel ? " govuk-visually-hidden" : ""}`}>
              {label}
            </legend>
            {hintNode}
            {errorNode}
            {instances.map((instance) => {
              const path = [...rootRepeater.path, { fieldKey: field.key, index: instance.index }];
              const scopeKey = path.map((segment) => `${segment.fieldKey}-${segment.index}`).join("-");
              const itemHeadingId = `${id}-item-${instance.index}-heading`;
              return (
                <div
                  className="cf-form-repeater__item"
                  key={`${field.key}-${instance.index}`}
                  role="group"
                  aria-labelledby={itemHeadingId}
                >
                  <h3 className="govuk-heading-s" id={itemHeadingId}>
                    {(field.label || "Item") + " " + (instance.index + 1)}
                  </h3>
                  {instance.fields.map((child) => renderField(child, { field: rootRepeater.field, path }, scopeKey))}
                  {canRemove && field.removeLabel ? (
                    <button
                      type="button"
                      className="govuk-button govuk-button--warning govuk-button--secondary"
                      aria-describedby={itemHeadingId}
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
    const lookupIsLoading = field.lookup ? Boolean(lookupLoading[field.key]) : false;
    const lookupHasLoaded = field.lookup ? Boolean(lookupLoaded[field.key]) : false;
    const manualLookup = field.lookup && field.lookupTrigger === "manual";
    const optionsNode = field.lookup ? (
      <>
        {lookupError ? <p className="govuk-error-message">Could not load choices: {lookupError}</p> : null}
        {manualLookup ? (
          <div className="govuk-form-group">
            <button
              type="button"
              className="govuk-button govuk-button--secondary govuk-!-margin-bottom-2"
              id={`${id}-lookup-button`}
              disabled={actionsBusy || lookupIsLoading}
              onClick={() => {
                const current = responseRef.current;
                if (current) requestLookup(current.view.sessionId, field.key);
              }}
            >
              {lookupIsLoading ? "Loading choices." : lookupError ? "Try loading choices again" : "Load choices"}
            </button>
          </div>
        ) : null}
        {lookupError && !manualLookup ? (
          <div className="govuk-form-group">
            <button
              type="button"
              className="govuk-button govuk-button--secondary govuk-!-margin-bottom-2"
              id={`${id}-lookup-retry`}
              disabled={actionsBusy || lookupIsLoading}
              onClick={() => {
                const current = responseRef.current;
                if (current) requestLookup(current.view.sessionId, field.key);
              }}
            >
              Try loading choices again
            </button>
          </div>
        ) : null}
        {lookupIsLoading ? (
          <p className="govuk-hint" role="status">
            Loading choices.
          </p>
        ) : null}
        {!lookupError && !lookupIsLoading && choices.length === 0 && lookupHasLoaded ? (
          <p className="govuk-hint">{field.lookupNoResultsMessage ?? "No matches found."}</p>
        ) : null}
      </>
    ) : null;
    const update = (next: unknown): void => applyChange(field.key, next, repeater);
    const otherKey = otherFieldKey(field.key);
    const otherValue = Object.prototype.hasOwnProperty.call(localValues, otherKey)
      ? readString(localValues[otherKey])
      : readString(field.otherValue);
    const otherId = `${id}-other`;
    const otherConditionalId = `${otherId}-conditional`;
    const otherLabel = field.otherLabel?.trim() || "Other";
    const updateOther = (next: string): void => applyChange(otherKey, next, repeater);
    const otherControl = (
      <div className="govuk-radios__conditional cf-other-conditional" id={otherConditionalId}>
        <div className="govuk-form-group">
          <label className="govuk-label" htmlFor={otherId}>
            Enter {otherLabel.toLowerCase()} details
          </label>
          <input
            className="govuk-input"
            id={otherId}
            name={`${scopedName}__other`}
            type="text"
            value={otherValue}
            readOnly={field.readOnly}
            disabled={disabled}
            aria-controls={id}
            aria-describedby={describedBy}
            aria-invalid={fieldError ? true : undefined}
            onChange={(event) => updateOther(event.currentTarget.value)}
          />
        </div>
      </div>
    );
    const inputClass = `govuk-input${fieldError ? " govuk-input--error" : ""}`;
    const wrapper = (control: ReactNode, className = "govuk-form-group") => (
      <div
        key={`${keyPrefix}-${field.key}`}
        className={`${className}${fieldError ? " govuk-form-group--error" : ""}`}
        data-server-field-key={field.key}
      >
        <label className={`govuk-label${hiddenLabel ? " govuk-visually-hidden" : ""}`} htmlFor={id}>
          {label}
        </label>
        {hintNode}
        {errorNode}
        {optionsNode}
        {control}
      </div>
    );

    const displayChoices = (() => {
      if (!field.allowOther) return choices;
      if (choices.some((option) => option.value === OTHER_CHOICE_VALUE)) return choices;
      return [...choices, { label: otherLabel, value: OTHER_CHOICE_VALUE }];
    })();

    if (field.type === "checkbox" && !field.allowOther) {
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
                name={scopedName}
                type="checkbox"
                checked={value === true}
                disabled={disabled}
                aria-describedby={describedBy}
                aria-invalid={fieldError ? true : undefined}
                onChange={(event) => update(event.currentTarget.checked)}
              />
              <label
                className={`govuk-label govuk-checkboxes__label${hiddenLabel ? " govuk-visually-hidden" : ""}`}
                htmlFor={id}
              >
                {label}
              </label>
              {hintNode}
              {errorNode}
            </div>
          </div>
        </div>
      );
    }

    if (field.type === "checkboxes" || (field.type === "checkbox" && field.allowOther)) {
      const selected = Array.isArray(value) ? value.map(String) : [];
      const otherSelected = Boolean(field.allowOther) && selected.includes(OTHER_CHOICE_VALUE);
      return (
        <div
          key={`${keyPrefix}-${field.key}`}
          className={`govuk-form-group${fieldError ? " govuk-form-group--error" : ""}`}
          data-server-field-key={field.key}
        >
          <fieldset className="govuk-fieldset" aria-describedby={describedBy}>
            <legend className={`govuk-fieldset__legend${hiddenLabel ? " govuk-visually-hidden" : ""}`}>{label}</legend>
            {hintNode}
            {errorNode}
            {optionsNode}
            <div className="govuk-checkboxes" data-module="govuk-checkboxes">
              {displayChoices.map((option) => {
                const optionId = `${id}-${option.value.replace(/[^A-Za-z0-9_-]/g, "-")}`;
                const isOther = Boolean(field.allowOther) && option.value === OTHER_CHOICE_VALUE;
                return (
                  <div className="govuk-checkboxes__item" key={option.value}>
                    <input
                      className="govuk-checkboxes__input"
                      id={optionId}
                      name={scopedName}
                      type="checkbox"
                      value={option.value}
                      checked={selected.includes(option.value)}
                      disabled={disabled || option.disabled}
                      aria-describedby={describedBy}
                      aria-invalid={fieldError ? true : undefined}
                      {...(isOther ? { "aria-controls": otherConditionalId, "aria-expanded": otherSelected } : {})}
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
                    {isOther && otherSelected ? otherControl : null}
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
      const otherSelected = Boolean(field.allowOther) && selected === OTHER_CHOICE_VALUE;
      return (
        <div
          key={`${keyPrefix}-${field.key}`}
          className={`govuk-form-group${fieldError ? " govuk-form-group--error" : ""}`}
          data-server-field-key={field.key}
        >
          <fieldset className="govuk-fieldset" aria-describedby={describedBy}>
            <legend className={`govuk-fieldset__legend${hiddenLabel ? " govuk-visually-hidden" : ""}`}>{label}</legend>
            {hintNode}
            {errorNode}
            {optionsNode}
            <div className="govuk-radios" data-module="govuk-radios">
              {displayChoices.map((option) => {
                const optionId = `${id}-${option.value.replace(/[^A-Za-z0-9_-]/g, "-")}`;
                const isOther = Boolean(field.allowOther) && option.value === OTHER_CHOICE_VALUE;
                return (
                  <div className="govuk-radios__item" key={option.value}>
                    <input
                      className="govuk-radios__input"
                      id={optionId}
                      type="radio"
                      name={scopedName}
                      value={option.value}
                      checked={selected === option.value}
                      disabled={disabled || option.disabled}
                      aria-describedby={describedBy}
                      aria-invalid={fieldError ? true : undefined}
                      {...(isOther ? { "aria-controls": otherConditionalId, "aria-expanded": otherSelected } : {})}
                      onChange={() => update(option.value)}
                    />
                    <label className="govuk-label govuk-radios__label" htmlFor={optionId}>
                      {option.label}
                    </label>
                    {isOther && otherSelected ? otherControl : null}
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
      const otherSelected =
        Boolean(field.allowOther) &&
        (Array.isArray(selected) ? selected.includes(OTHER_CHOICE_VALUE) : selected === OTHER_CHOICE_VALUE);
      return wrapper(
        <>
          <select
            className={`govuk-select${fieldError ? " govuk-select--error" : ""}`}
            id={id}
            name={field.key}
            value={selected}
            multiple={Boolean(field.multiple)}
            disabled={disabled}
            aria-describedby={describedBy}
            aria-invalid={fieldError ? true : undefined}
            autoComplete={autocomplete}
            {...(field.allowOther ? { "aria-controls": otherConditionalId, "aria-expanded": otherSelected } : {})}
            onChange={(event) => {
              if (field.multiple) update(Array.from(event.currentTarget.selectedOptions).map((option) => option.value));
              else update(event.currentTarget.value);
            }}
          >
            {!field.multiple ? <option value="">{field.selectLabel ?? "Select an option"}</option> : null}
            {displayChoices.map((option) => (
              <option key={option.value} value={option.value} disabled={option.disabled}>
                {option.label}
              </option>
            ))}
          </select>
          {otherSelected ? otherControl : null}
        </>,
      );
    }

    if (field.type === "textarea" || field.type === "richText") {
      if (field.type === "richText") {
        const richTextConfig = {
          editor: field.richText?.editor ?? ("plain" as const),
          toolbar: field.richText?.toolbar ?? (["bold", "italic", "underline", "bulletList", "numberList", "clear"] as const),
          ...(field.richText?.maxLength !== undefined ? { maxLength: field.richText.maxLength } : {}),
          sanitize: field.richText?.sanitize !== false,
        };
        return wrapper(
          <RichTextControl
            id={id}
            name={field.key}
            value={value}
            onChange={update}
            disabled={disabled}
            rows={field.layout?.rows ?? 5}
            describedBy={describedBy}
            ariaLabel={label}
            placeholder={field.placeholder}
            config={{ ...richTextConfig, toolbar: [...richTextConfig.toolbar] }}
          />,
        );
      }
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
          autoComplete={autocomplete}
          onChange={(event) => update(event.currentTarget.value)}
        />,
      );
    }

    if (field.type === "map") {
      const mapConfig =
        field.map ?? { center: { lat: 54.0, lng: -2.0 }, zoom: 10, height: 260, step: 0.0005 };
      return (
        <MapFieldControl
          key={`${keyPrefix}-${field.key}`}
          id={id}
          name={field.key}
          fieldKey={field.key}
          label={label}
          labelHidden={hiddenLabel}
          hint={hint}
          hintId={hint ? hintId : undefined}
          error={fieldError}
          errorId={fieldError ? errorId : undefined}
          describedBy={describedBy}
          placeholder={field.placeholder}
          value={value}
          onChange={update}
          disabled={disabled}
          config={mapConfig}
          geocode={geocode}
          autoComplete={autocomplete}
        />
      );
    }

    if (isFileFieldType(field.type)) {
      if (!uploadsAdapter || uploadsAdapter.enabled === false) {
        return wrapper(<p className="govuk-hint cf-upload-unavailable">{FILE_UPLOADS_UNAVAILABLE_MESSAGE}</p>);
      }
      const uploadDescription = [
        describedBy,
        field.type === "image"
          ? field.image?.multiple
            ? "You can upload one or more images."
            : "Upload an image."
          : field.validation?.maxFiles && field.validation.maxFiles > 1
            ? `You can upload up to ${field.validation.maxFiles} files.`
            : null,
        field.validation?.maxFileSizeMb ? `Maximum size ${field.validation.maxFileSizeMb}MB per file.` : null,
      ]
        .filter(Boolean)
        .join(" ");
      return wrapper(
        <>
          {uploadDescription ? (
            <div className="govuk-hint" id={`${id}-upload-hint`}>
              {uploadDescription}
            </div>
          ) : null}
          <ServerFileField
            field={field}
            id={id}
            name={field.key}
            describedBy={[describedBy, uploadDescription ? `${id}-upload-hint` : ""].filter(Boolean).join(" ") || undefined}
            disabled={disabled}
            uploads={uploadsAdapter}
            value={value}
            onChange={(files) => update(files)}
          />
        </>,
      );
    }

    if (field.type === "range") {
      const range = fieldRangeConfig(field as never);
      const numericValue = Number(readString(value));
      const currentValue = Number.isFinite(numericValue) && readString(value) !== "" ? numericValue : range.min;
      return wrapper(
        <div className="cf-range">
          <input
            className={`govuk-range${fieldError ? " govuk-input--error" : ""}`}
            id={id}
            name={field.key}
            type="range"
            min={range.min}
            max={range.max}
            step={range.step}
            value={currentValue}
            disabled={disabled}
            aria-describedby={describedBy}
            aria-invalid={fieldError ? true : undefined}
            onChange={(event) => update(event.currentTarget.value)}
          />
          {range.showValue ? (
            <output className="govuk-body cf-range__value" htmlFor={id} aria-live="polite">
              {currentValue}
              {range.suffix ? ` ${range.suffix}` : ""}
            </output>
          ) : null}
        </div>,
      );
    }

    if (field.type === "rating") {
      const rating = fieldRatingConfig(field as never);
      const selected = readString(value);
      const values = Array.from({ length: Math.max(0, rating.max - rating.min + 1) }, (_item, index) => rating.min + index);
      return (
        <div
          key={`${keyPrefix}-${field.key}`}
          className={`govuk-form-group${fieldError ? " govuk-form-group--error" : ""}`}
          data-server-field-key={field.key}
        >
          <fieldset className="govuk-fieldset" aria-describedby={describedBy}>
            <legend className={`govuk-fieldset__legend govuk-fieldset__legend--m${hiddenLabel ? " govuk-visually-hidden" : ""}`}>{label}</legend>
            {hintNode}
            {errorNode}
            <div className="govuk-radios govuk-radios--inline cf-rating">
              {values.map((score, index) => {
                const optionId = `${id}-${score}`;
                const optionLabel = rating.labels[index] || `${score} out of ${rating.max}`;
                const prefix = rating.icon === "star" ? `${"★".repeat(score)} ` : rating.icon === "heart" ? `${"♥".repeat(score)} ` : "";
                return (
                  <div className="govuk-radios__item" key={score}>
                    <input
                      className="govuk-radios__input"
                      id={optionId}
                      name={scopedName}
                      type="radio"
                      value={String(score)}
                      checked={selected === String(score)}
                      disabled={disabled}
                      aria-describedby={describedBy}
                      aria-invalid={fieldError ? true : undefined}
                      onChange={() => update(String(score))}
                    />
                    <label className="govuk-label govuk-radios__label" htmlFor={optionId}>
                      {prefix}
                      {optionLabel}
                    </label>
                  </div>
                );
              })}
            </div>
          </fieldset>
        </div>
      );
    }

    if (field.type === "ranking") {
      const allValues = choices.map((option) => option.value);
      const current = Array.isArray(value) ? value.map(String) : [];
      const ordered = [...current.filter((item) => allValues.includes(item)), ...allValues.filter((item) => !current.includes(item))];
      const move = (index: number, delta: -1 | 1): void => {
        const target = index + delta;
        if (target < 0 || target >= ordered.length) return;
        const next = [...ordered];
        [next[index], next[target]] = [next[target]!, next[index]!];
        update(next);
      };
      return (
        <div
          key={`${keyPrefix}-${field.key}`}
          className={`govuk-form-group${fieldError ? " govuk-form-group--error" : ""}`}
          data-server-field-key={field.key}
        >
          <fieldset className="govuk-fieldset" aria-describedby={describedBy}>
            <legend className={`govuk-fieldset__legend govuk-fieldset__legend--m${hiddenLabel ? " govuk-visually-hidden" : ""}`}>{label}</legend>
            {hintNode}
            {errorNode}
            <ol className="govuk-list cf-ranking">
              {ordered.map((optionValue, index) => {
                const option = choices.find((candidate) => candidate.value === optionValue);
                if (!option) return null;
                return (
                  <li key={option.value} className="cf-ranking__item">
                    <span className="cf-ranking__label">{option.label}</span>
                    <span className="cf-ranking__actions">
                      <button
                        type="button"
                        className="govuk-button govuk-button--secondary govuk-!-margin-bottom-0"
                        disabled={disabled || index === 0}
                        aria-label={`Move ${option.label} up`}
                        onClick={() => move(index, -1)}
                      >
                        Up
                      </button>
                      <button
                        type="button"
                        className="govuk-button govuk-button--secondary govuk-!-margin-bottom-0"
                        disabled={disabled || index === ordered.length - 1}
                        aria-label={`Move ${option.label} down`}
                        onClick={() => move(index, 1)}
                      >
                        Down
                      </button>
                    </span>
                  </li>
                );
              })}
            </ol>
          </fieldset>
        </div>
      );
    }

    if (field.type === "matrix") {
      const matrix = fieldMatrixConfig(field as never);
      const answers = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
      return (
        <div
          key={`${keyPrefix}-${field.key}`}
          className={`govuk-form-group${fieldError ? " govuk-form-group--error" : ""}`}
          data-server-field-key={field.key}
        >
          <fieldset className="govuk-fieldset" aria-describedby={describedBy}>
            <legend className={`govuk-fieldset__legend govuk-fieldset__legend--m${hiddenLabel ? " govuk-visually-hidden" : ""}`}>{label}</legend>
            {hintNode}
            {errorNode}
            <div className="govuk-table-responsive">
              <table className="govuk-table cf-matrix">
                <thead>
                  <tr>
                    <td />
                    {matrix.columns.map((column) => (
                      <th scope="col" className="govuk-table__header" key={column.value}>
                        {column.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {matrix.rows.map((row) => {
                    const raw = answers[row.value];
                    const selectedValues = Array.isArray(raw) ? raw.map(String) : raw === undefined || raw === null ? [] : [String(raw)];
                    return (
                      <tr key={row.value}>
                        <th scope="row" className="govuk-table__header">
                          {row.label}
                        </th>
                        {matrix.columns.map((column) => {
                          const cellId = `${id}-${row.value}-${column.value}`.replace(/[^A-Za-z0-9_-]/g, "-");
                          const checked = selectedValues.includes(column.value);
                          return (
                            <td className="govuk-table__cell" key={column.value}>
                              {matrix.multiple ? (
                                <>
                                  <input
                                    className="govuk-checkboxes__input"
                                    id={cellId}
                                    type="checkbox"
                                    checked={checked}
                                    disabled={disabled}
                                    aria-label={`${row.label}: ${column.label}`}
                                    onChange={(event) => {
                                      const nextSelected = new Set(selectedValues);
                                      if (event.currentTarget.checked) nextSelected.add(column.value);
                                      else nextSelected.delete(column.value);
                                      update({ ...answers, [row.value]: [...nextSelected] });
                                    }}
                                  />
                                  <label className="govuk-label govuk-checkboxes__label govuk-visually-hidden" htmlFor={cellId}>
                                    {row.label}: {column.label}
                                  </label>
                                </>
                              ) : (
                                <>
                                  <input
                                    className="govuk-radios__input"
                                    id={cellId}
                                    name={`${scopedName}-${row.value}`}
                                    type="radio"
                                    checked={checked}
                                    disabled={disabled}
                                    aria-label={`${row.label}: ${column.label}`}
                                    onChange={() => update({ ...answers, [row.value]: column.value })}
                                  />
                                  <label className="govuk-label govuk-radios__label govuk-visually-hidden" htmlFor={cellId}>
                                    {row.label}: {column.label}
                                  </label>
                                </>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </fieldset>
        </div>
      );
    }

    if (field.type === "address") {
      const addressFields = fieldAddressFields(field as never);
      const address = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
      return (
        <div
          key={`${keyPrefix}-${field.key}`}
          className={`govuk-form-group${fieldError ? " govuk-form-group--error" : ""}`}
          data-server-field-key={field.key}
        >
          <fieldset className="govuk-fieldset" aria-describedby={describedBy}>
            <legend className={`govuk-fieldset__legend govuk-fieldset__legend--m${hiddenLabel ? " govuk-visually-hidden" : ""}`}>{label}</legend>
            {hintNode}
            {errorNode}
            {addressFields.map((subfield) => {
              const subId = `${id}-${subfield.key}`;
              const raw = address[subfield.key];
              return (
                <div className="govuk-form-group" key={subfield.key}>
                  <label className="govuk-label" htmlFor={subId}>
                    {subfield.label}
                  </label>
                  <input
                    className="govuk-input"
                    id={subId}
                    name={`${field.key}-${subfield.key}`}
                    type="text"
                    value={raw === undefined || raw === null ? "" : String(raw)}
                    placeholder={subfield.placeholder}
                    disabled={disabled}
                    autoComplete={subfield.autocomplete}
                    onChange={(event) => update({ ...address, [subfield.key]: event.currentTarget.value })}
                  />
                </div>
              );
            })}
          </fieldset>
        </div>
      );
    }

    if (field.type === "signature") {
      return (
        <div
          key={`${keyPrefix}-${field.key}`}
          className={`govuk-form-group${fieldError ? " govuk-form-group--error" : ""}`}
          data-server-field-key={field.key}
        >
          <fieldset className="govuk-fieldset" aria-describedby={describedBy}>
            <legend className={`govuk-fieldset__legend govuk-fieldset__legend--m${hiddenLabel ? " govuk-visually-hidden" : ""}`}>{label}</legend>
            {hintNode}
            {errorNode}
            <SignatureControl
              id={id}
              label={label}
              value={value}
              readOnly={Boolean(disabled)}
              onChange={(next) => update(next)}
              {...(field.signature?.height ? { height: field.signature.height } : {})}
              {...(field.signature?.penColor ? { penColor: field.signature.penColor } : {})}
              {...(field.signature?.backgroundColor ? { backgroundColor: field.signature.backgroundColor } : {})}
            />
          </fieldset>
        </div>
      );
    }

    if (field.type === "payment") {
      return (
        <ServerPaymentField
          key={`${keyPrefix}-${field.key}`}
          field={field}
          id={id}
          scopeKey={id}
          label={label}
          hiddenLabel={hiddenLabel}
          hintNode={hintNode}
          errorNode={errorNode}
          describedBy={describedBy}
          disabled={disabled}
          value={value}
          sessionId={view?.sessionId ?? ""}
          payments={payments ?? null}
          onChange={update}
        />
      );
    }

    if (field.type === "calculated") {
      return wrapper(
        <input className="govuk-input" id={id} value={readString(value)} readOnly disabled aria-describedby={describedBy} />,
      );
    }

    const inputType = isPassword
      ? "password"
      : field.type === "email"
        ? "email"
        : field.type === "phone"
          ? "tel"
          : field.type === "url"
            ? "url"
            : field.type === "date"
              ? "date"
              : field.type === "datetime"
                ? "datetime-local"
                : field.type === "time"
                  ? "time"
                  : "text";
    const inputMode =
      field.type === "number" ? "decimal" : field.type === "email" ? "email" : field.type === "phone" ? "tel" : field.type === "url" ? "url" : undefined;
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
        autoComplete={autocomplete}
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
    const whiteLabel = effectiveRendererStyle === "white-label";
    if (whiteLabel && chrome) {
      return (
        <WhiteLabelPage
          serviceName={page?.serviceName ?? effectiveTheme?.text.serviceName ?? "CrownForms"}
          organisationName={effectiveTheme?.text.organisationName}
          productName={page?.productName ?? effectiveTheme?.text.productName}
          footerText={effectiveTheme?.text.footerText}
          footerLinks={effectiveTheme?.text.footerLinks}
          homepageUrl={page?.homepageUrl ?? effectiveTheme?.text.homepageUrl}
          serviceUrl={page?.serviceUrl ?? effectiveTheme?.text.serviceUrl}
          skipLinkText={page?.skipLinkText ?? effectiveTheme?.text.skipLinkText}
          mainId={page?.mainId}
          beforeContent={page?.beforeContent}
          theme={effectiveTheme}
        >
          {content}
        </WhiteLabelPage>
      );
    }
    return chrome ? (
      <GovUkPage
        phase="alpha"
        phaseText="This is a new service - your feedback will help us to improve it."
        {...page}
        theme={effectiveTheme}
        serviceName={page?.serviceName ?? "CrownForms"}
      >
        {content}
      </GovUkPage>
    ) : (
      <main className={whiteLabel ? "cf-wl__main" : "govuk-main-wrapper"}>{content}</main>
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
    const submittedAt = confirmation?.submittedAt ? String(confirmation.submittedAt) : "";
    const confirmationPage = resolveConfirmationPage(definition, {
      ...(confirmation?.reference !== undefined && confirmation?.reference !== null
        ? { reference: String(confirmation.reference) }
        : {}),
      ...(typeof confirmation?.message === "string" ? { message: confirmation.message } : {}),
      ...(submittedAt ? { submittedAt } : {}),
      ...(typeof confirmation?.caseReference === "string" ? { caseReference: confirmation.caseReference } : {}),
      ...(typeof confirmation?.caseStatus === "string" ? { caseStatus: confirmation.caseStatus } : {}),
      ...(typeof confirmation?.caseStatusUrl === "string" ? { caseStatusUrl: confirmation.caseStatusUrl } : {}),
      values: confirmationValuesRef.current,
      messagePriority: "context",
    });
    inner = (
      <>
        {errorSummary}
        <ConfirmationPage
          page={confirmationPage}
          onBackToStart={onBackToStart}
          backHref={backHref}
          variant={effectiveRendererStyle === "white-label" ? "white-label" : "gds"}
          legacyBackAction={false}
        />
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
        {errorMessage && !errorMessageDismissed ? (
          <GovUkAlert
            id="server-error-alert"
            role={view.errors.length > 0 ? "status" : "alert"}
            onDismiss={() => setErrorMessageDismissed(true)}
          >
            <p className="govuk-body">{errorMessage}</p>
          </GovUkAlert>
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
        {errorMessage && !errorMessageDismissed ? (
          <GovUkAlert
            id="server-error-alert"
            role={view.errors.length > 0 ? "status" : "alert"}
            onDismiss={() => setErrorMessageDismissed(true)}
          >
            <p className="govuk-body">{errorMessage}</p>
          </GovUkAlert>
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
      {afterForm}
    </div>
  );
  const whiteLabel = effectiveRendererStyle === "white-label";
  if (!chrome) {
    const main = (
      <main className={whiteLabel ? "cf-wl__main" : `govuk-main-wrapper ${page?.mainClasses ?? ""}`.trim()}>
        {whiteLabel ? <div className="cf-wl__container">{wrapped}</div> : wrapped}
      </main>
    );
    const styleText = effectiveTheme?.css ?? (whiteLabel ? whiteLabelBaseCss() : null);
    return effectiveTheme || whiteLabel ? (
      <div
        className={whiteLabel ? "cf-theme cf-wl cf-wl--embed" : "cf-theme"}
        data-theme-id={effectiveTheme?.id}
        data-renderer={whiteLabel ? "white-label" : undefined}
        data-cf-header-style={effectiveTheme?.tokens.appearance.headerStyle}
        lang={effectiveTheme?.text.lang}
        dir={effectiveTheme?.text.direction}
      >
        {styleText ? <style>{styleText}</style> : null}
        {main}
      </div>
    ) : main;
  }
  const serviceName = page?.serviceName ?? definition.title ?? definition.name;
  if (whiteLabel) {
    return (
      <WhiteLabelPage
        serviceName={page?.serviceName ?? effectiveTheme?.text.serviceName ?? serviceName}
        organisationName={effectiveTheme?.text.organisationName}
        productName={page?.productName ?? effectiveTheme?.text.productName}
        footerText={effectiveTheme?.text.footerText}
        footerLinks={effectiveTheme?.text.footerLinks}
        homepageUrl={page?.homepageUrl ?? effectiveTheme?.text.homepageUrl}
        serviceUrl={page?.serviceUrl ?? effectiveTheme?.text.serviceUrl}
        skipLinkText={page?.skipLinkText ?? effectiveTheme?.text.skipLinkText}
        mainId={page?.mainId}
        beforeContent={page?.beforeContent}
        theme={effectiveTheme}
      >
        {wrapped}
      </WhiteLabelPage>
    );
  }
  return (
    <GovUkPage
      phase="alpha"
      phaseText="This is a new service - your feedback will help us to improve it."
      {...page}
      theme={effectiveTheme}
      serviceName={serviceName}
    >
      {wrapped}
    </GovUkPage>
  );
}
