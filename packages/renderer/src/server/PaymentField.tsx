import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { buildPaymentValue, fromMinorUnits, type AuthoritativeFieldView } from "@crownforms/core";
import type { FormPaymentsAdapter, PaymentIntentView } from "../form/types";

export interface ServerPaymentFieldProps {
  field: AuthoritativeFieldView;
  id: string;
  /** Unique DOM/scope identifier used to persist a pending hosted-checkout intent. */
  scopeKey: string;
  label: string;
  hiddenLabel: boolean;
  hintNode: ReactNode;
  errorNode: ReactNode;
  describedBy?: string;
  disabled: boolean;
  value: unknown;
  sessionId: string;
  payments: FormPaymentsAdapter | null;
  onChange: (next: unknown) => void;
}

function readRecorded(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value);
}

function isPendingStatus(status: string): boolean {
  return status === "created" || status === "pending";
}

function isStoppedStatus(status: string): boolean {
  return status === "failed" || status === "cancelled" || status === "refunded";
}

function paymentStatusMessage(status: string): string {
  if (status === "failed") return "Payment failed. No payment was taken. Check your details and try again.";
  if (status === "cancelled") return "Payment cancelled. No payment was taken. You can try again when you are ready.";
  if (status === "refunded") return "This payment was refunded. Contact the service if you need help.";
  return "Payment could not be completed. Try again.";
}

function pendingStorageKey(sessionId: string, scopeKey: string): string {
  return `crownforms:payment:${sessionId}:${scopeKey}`;
}

function readStoredIntent(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    const value = window.localStorage.getItem(key);
    return value && value.trim() !== "" ? value : null;
  } catch {
    return null;
  }
}

function storePendingIntent(key: string, intentId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, intentId);
  } catch {
    // Storage may be unavailable in private browsing; the intent still works in-page.
  }
}

function clearStoredIntent(key: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage failures.
  }
}

function newIdempotencyKey(sessionId: string, fieldKey: string): string {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `field:${sessionId}:${fieldKey}:${random}`.slice(0, 200);
}

/**
 * Payment field checkout control for the server-authoritative renderer.
 * Creates intents through the host adapter, redirects to hosted checkouts,
 * polls/refreshes pending or embedded status, and records paid outcomes via
 * the normal authoritative input path.
 */
export function ServerPaymentField({
  field,
  id,
  scopeKey,
  label,
  hiddenLabel,
  hintNode,
  errorNode,
  describedBy,
  disabled,
  value,
  sessionId,
  payments,
  onChange,
}: ServerPaymentFieldProps) {
  const payment = field.payment ?? {};
  const currency = (payment.currency ?? "GBP").toUpperCase();
  const amount = payment.amount !== undefined ? String(payment.amount) : "";
  const amountLabel = amount ? `${currency} ${amount}` : "";
  const recorded = readRecorded(value);
  const storageKey = pendingStorageKey(sessionId, scopeKey);

  const [intent, setIntent] = useState<PaymentIntentView | null>(null);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [failedAttempt, setFailedAttempt] = useState(false);

  const paymentsRef = useRef(payments);
  paymentsRef.current = payments;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const recordedRef = useRef(recorded);
  recordedRef.current = recorded;
  const currencyRef = useRef(currency);
  currencyRef.current = currency;
  const paymentRef = useRef(payment);
  paymentRef.current = payment;
  const recordedIntentRef = useRef<string | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const scopeRef = useRef({ sessionId, fieldKey: field.key });
  scopeRef.current = { sessionId, fieldKey: field.key };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const recordPayment = useCallback(
    (paid: PaymentIntentView) => {
      if (recordedIntentRef.current === paid.id) return;
      recordedIntentRef.current = paid.id;
      clearStoredIntent(storageKey);
      const useCurrency = (paid.currency || currencyRef.current || "GBP").toUpperCase();
      const fallbackAmount = Number(paymentRef.current.amount);
      const majorAmount =
        typeof paid.amount === "number" && Number.isFinite(paid.amount)
          ? fromMinorUnits(paid.amount, useCurrency)
          : Number.isFinite(fallbackAmount)
            ? fallbackAmount
            : undefined;
      const nextValue = buildPaymentValue(
        paid.provider || paymentRef.current.provider || "sandbox",
        paid.status || "paid",
        majorAmount,
        useCurrency,
      );
      onChangeRef.current(nextValue);
    },
    [storageKey],
  );

  const applyIntent = useCallback(
    (next: PaymentIntentView) => {
      if (!mountedRef.current) return;
      setIntent(next);
      const status = String(next.status ?? "");
      if (status === "paid") {
        const alreadyRecorded = recordedIntentRef.current === next.id;
        setLocalError(null);
        setNotice("Payment received.");
        setFailedAttempt(false);
        if (!alreadyRecorded) recordPayment(next);
        return;
      }
      if (isStoppedStatus(status)) {
        clearStoredIntent(storageKey);
        setNotice(null);
        setLocalError(paymentStatusMessage(status));
        setFailedAttempt(true);
        return;
      }
      setLocalError(null);
      setFailedAttempt(false);
      setNotice(
        next.redirectUrl
          ? "Payment is pending. Continue to the payment provider to finish paying, then check the status."
          : "Payment is pending. Complete the payment, then check the status below.",
      );
    },
    [recordPayment, storageKey],
  );

  const refreshIntent = useCallback(
    async (intentId: string, options: { silent?: boolean } = {}) => {
      const adapter = paymentsRef.current;
      if (!adapter || adapter.enabled === false || inFlightRef.current) return;
      inFlightRef.current = true;
      if (!options.silent) {
        setChecking(true);
        setLocalError(null);
      }
      try {
        const next = await adapter.getIntent(intentId);
        applyIntent(next);
      } catch (error) {
        if (mountedRef.current && !options.silent) {
          setLocalError(error instanceof Error ? error.message : "Could not check the payment status. Try again.");
        }
      } finally {
        inFlightRef.current = false;
        if (mountedRef.current && !options.silent) setChecking(false);
      }
    },
    [applyIntent],
  );

  // Recover a pending intent after returning from a hosted checkout page.
  useEffect(() => {
    const adapter = paymentsRef.current;
    if (!adapter || adapter.enabled === false) return;
    if (recordedRef.current) {
      clearStoredIntent(storageKey);
      return;
    }
    const pendingId = readStoredIntent(storageKey);
    if (!pendingId) return;
    let cancelled = false;
    inFlightRef.current = true;
    setChecking(true);
    adapter
      .getIntent(pendingId)
      .then((next) => {
        if (!cancelled) applyIntent(next);
      })
      .catch(() => {
        if (!cancelled) clearStoredIntent(storageKey);
      })
      .finally(() => {
        inFlightRef.current = false;
        if (!cancelled && mountedRef.current) setChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, [applyIntent, storageKey]);

  const intentId = intent?.id;
  const intentStatus = intent ? String(intent.status ?? "") : "";
  const pollIntervalMs = payments?.pollIntervalMs ?? 2500;
  useEffect(() => {
    if (!intentId || !isPendingStatus(intentStatus)) return;
    if (!Number.isFinite(pollIntervalMs) || pollIntervalMs <= 0 || payments?.enabled === false) return;
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void refreshIntent(intentId, { silent: true });
    }, pollIntervalMs);
    return () => {
      window.clearInterval(timer);
    };
  }, [intentId, intentStatus, payments?.enabled, pollIntervalMs, refreshIntent]);

  const redirectToHosted = (url: string): void => {
    const adapter = paymentsRef.current;
    if (adapter?.redirect) {
      adapter.redirect(url);
      return;
    }
    if (typeof window !== "undefined") window.location.assign(url);
  };

  const startPayment = async (): Promise<void> => {
    const adapter = paymentsRef.current;
    if (!adapter || adapter.enabled === false || disabled || busy) return;
    setBusy(true);
    setLocalError(null);
    setNotice(null);
    const currentPayment = paymentRef.current;
    const { sessionId: currentSessionId, fieldKey } = scopeRef.current;
    try {
      const created = await adapter.createIntent({
        sessionId: currentSessionId,
        fieldKey,
        ...(currentPayment.provider ? { provider: currentPayment.provider } : {}),
        ...(currentPayment.amount !== undefined ? { amount: currentPayment.amount } : {}),
        currency: currencyRef.current,
        ...(currentPayment.description ? { description: currentPayment.description } : {}),
        ...(currentPayment.testMode !== undefined ? { testMode: currentPayment.testMode } : {}),
        ...(typeof window !== "undefined" ? { returnUrl: window.location.href } : {}),
        idempotencyKey: newIdempotencyKey(currentSessionId, fieldKey),
      });
      if (!mountedRef.current) return;
      const status = String(created.status ?? "");
      if (status === "paid" || isStoppedStatus(status)) {
        applyIntent(created);
        return;
      }
      if (created.redirectUrl) {
        storePendingIntent(storageKey, created.id);
        setIntent(created);
        setNotice("Redirecting you to the payment provider.");
        redirectToHosted(created.redirectUrl);
        return;
      }
      storePendingIntent(storageKey, created.id);
      applyIntent(created);
    } catch (error) {
      if (mountedRef.current) {
        setLocalError(error instanceof Error ? error.message : "Could not start the payment. Try again.");
        setFailedAttempt(true);
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const continueToPayment = (): void => {
    if (!intent?.redirectUrl || disabled) return;
    storePendingIntent(storageKey, intent.id);
    redirectToHosted(intent.redirectUrl);
  };

  const checkStatus = (): void => {
    if (!intent) return;
    void refreshIntent(intent.id);
  };

  const cancelPayment = (): void => {
    clearStoredIntent(storageKey);
    setIntent(null);
    setNotice(null);
    setFailedAttempt(true);
    setLocalError("Payment cancelled. No payment was taken. You can try again when you are ready.");
  };

  const clearPayment = (): void => {
    recordedIntentRef.current = null;
    onChangeRef.current("");
    setIntent(null);
    setNotice(null);
    setLocalError(null);
    setFailedAttempt(false);
    clearStoredIntent(storageKey);
  };

  const pending = Boolean(intent && isPendingStatus(String(intent.status ?? "")));
  const paidIntent = Boolean(intent && String(intent.status ?? "") === "paid");
  const paidDisplay =
    recorded ||
    (paidIntent && intent
      ? buildPaymentValue(
          intent.provider || payment.provider || "sandbox",
          intent.status || "paid",
          typeof intent.amount === "number" && Number.isFinite(intent.amount)
            ? fromMinorUnits(intent.amount, (intent.currency || currency).toUpperCase())
            : amount,
          (intent.currency || currency).toUpperCase(),
        )
      : "");

  return (
    <div
      className={`govuk-form-group${(field.errors?.length ?? 0) > 0 ? " govuk-form-group--error" : ""}`}
      data-server-field-key={field.key}
    >
      <fieldset className="govuk-fieldset" aria-describedby={describedBy}>
        <legend className={`govuk-fieldset__legend govuk-fieldset__legend--m${hiddenLabel ? " govuk-visually-hidden" : ""}`}>
          {label}
        </legend>
        {hintNode}
        {errorNode}
        <div className="cf-payment" id={`${id}-payment`} data-payment-field={field.key}>
          <p className="govuk-body cf-payment__amount">
            {amount ? `Amount due: ${currency} ${amount}` : "Payment required"}
          </p>
          {payment.description ? <p className="govuk-body">{payment.description}</p> : null}
          {paidDisplay ? (
            <>
              <p className="govuk-body cf-payment__status" role="status">
                Payment recorded ({paidDisplay}).
              </p>
              {!disabled ? (
                <button type="button" className="govuk-link cf-payment__clear" onClick={clearPayment}>
                  Clear payment
                </button>
              ) : null}
            </>
          ) : !payments || payments.enabled === false ? (
            <p className="govuk-hint cf-payment__unavailable">Online payment is not available in this service</p>
          ) : (
            <>
              {localError ? (
                <p className="govuk-error-message cf-payment__error" role="alert">
                  {localError}
                </p>
              ) : null}
              {notice ? (
                <p className="govuk-body cf-payment__status" role="status">
                  {notice}
                </p>
              ) : null}
              {pending ? (
                <div className="cf-payment__actions">
                  <button
                    type="button"
                    className="govuk-button govuk-button--secondary"
                    disabled={disabled || checking}
                    onClick={checkStatus}
                  >
                    {checking ? "Checking payment status." : "Check payment status"}
                  </button>
                  {intent?.redirectUrl ? (
                    <button
                      type="button"
                      className="govuk-button govuk-button--secondary"
                      disabled={disabled}
                      onClick={continueToPayment}
                    >
                      Continue to payment
                    </button>
                  ) : null}
                  <button type="button" className="govuk-link cf-payment__clear" disabled={disabled} onClick={cancelPayment}>
                    Cancel payment
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="govuk-button govuk-button--secondary"
                  disabled={disabled || busy || checking}
                  onClick={() => void startPayment()}
                >
                  {busy
                    ? "Starting payment."
                    : amountLabel
                      ? `${failedAttempt ? "Try paying" : "Pay"} ${amountLabel}${failedAttempt ? " again" : ""}`
                      : failedAttempt
                        ? "Try again"
                        : "Pay now"}
                </button>
              )}
            </>
          )}
        </div>
      </fieldset>
    </div>
  );
}
