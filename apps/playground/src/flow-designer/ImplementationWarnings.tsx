import type { FormImplementationWarning } from "@crownforms/core";

interface ImplementationWarningsProps {
  warnings: FormImplementationWarning[];
  activeWarningId?: string | null;
  onJump: (warning: FormImplementationWarning) => void;
}

/**
 * Banner shown above the flow canvas for imported forms: lists every
 * unimplemented function or mapped-script snippet with a button that opens
 * the affected stage/field/route/action in the designer.
 */
export function ImplementationWarnings({ warnings, activeWarningId, onJump }: ImplementationWarningsProps) {
  if (warnings.length === 0) return null;
  return (
    <section className="cf-flow-warnings" role="region" aria-labelledby="cf-flow-warnings-title">
      <div className="cf-flow-warnings-header">
        <h2 id="cf-flow-warnings-title">
          Implementation warnings ({warnings.length})
        </h2>
        <p>
          These imported functions or scripts are not implemented by the common runtime and will be skipped. Select
          one to jump to its location in the designer.
        </p>
      </div>
      <ul className="cf-flow-warning-list">
        {warnings.map((warning) => (
          <li
            key={warning.id}
            className={`cf-flow-warning${activeWarningId === warning.id ? " cf-flow-warning--active" : ""}`}
          >
            <div className="cf-flow-warning-body">
              <strong>{warning.message}</strong>
              <span className="cf-flow-warning-location">{warning.label}</span>
              {warning.detail && warning.category === "expression" ? (
                <code className="cf-flow-warning-detail">{warning.detail}</code>
              ) : null}
            </div>
            <button
              type="button"
              className="cf-flow-warning-jump"
              aria-label={`Show in designer: ${warning.label}`}
              onClick={() => onJump(warning)}
            >
              Show in designer
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
