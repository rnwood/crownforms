import { useEffect, useState } from "react";
import type { OfflineCapableClient, OfflineClientState } from "./offline-client";

/** Status banner for offline drafts, queued submissions and conflicts. */
export function OfflineStatusBanner({ client }: { client: OfflineCapableClient }) {
  const [state, setState] = useState<OfflineClientState>(() => client.getState());
  useEffect(() => client.subscribe(setState), [client]);
  const syncedCount = state.lastSummary?.synced ?? 0;
  const conflicts = state.lastSummary?.conflicts ?? 0;
  const show =
    !state.online ||
    state.pending > 0 ||
    state.syncing ||
    Boolean(state.lastError) ||
    syncedCount > 0;
  if (!show) return null;
  return (
    <div className="cf-offline-status" data-offline-status={state.online ? "online" : "offline"}>
      {!state.online ? (
        <div className="govuk-inset-text" role="status">
          You are offline. Your answers are saved on this device and queued submissions will be sent automatically
          when you are back online.
        </div>
      ) : null}
      {state.pending > 0 ? (
        <div className="govuk-inset-text" role="status" data-offline-pending={String(state.pending)}>
          <p className="govuk-body govuk-!-margin-bottom-2">
            Offline submissions waiting to sync: <strong>{state.pending}</strong>.
          </p>
          {state.online && !state.syncing ? (
            <button
              type="button"
              className="govuk-button govuk-button--secondary govuk-!-margin-bottom-0"
              onClick={() => void client.sync().catch(() => undefined)}
            >
              Sync now
            </button>
          ) : null}
        </div>
      ) : null}
      {state.syncing ? (
        <p className="govuk-body-s" role="status">
          Syncing offline submissions.
        </p>
      ) : null}
      {state.lastError ? (
        <div className="govuk-error-summary cf-offline-error" role="alert" data-offline-error>
          <h2 className="govuk-error-summary__title">Offline sync needs attention</h2>
          <div className="govuk-error-summary__body">
            <p className="govuk-body">{state.lastError}</p>
            {conflicts > 0 ? (
              <p className="govuk-body-s">
                Conflicted submissions are kept on this device and are not overwritten. Reload the form to review
                your answers or retry after the form is republished.
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
      {syncedCount > 0 && state.pending === 0 && !state.lastError ? (
        <div className="govuk-inset-text" role="status" data-offline-synced={String(syncedCount)}>
          Offline submission{syncedCount === 1 ? "" : "s"} synced: <strong>{syncedCount}</strong>.
        </div>
      ) : null}
    </div>
  );
}
