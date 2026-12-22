import { useState, type FormEvent } from "react";
import type { AdminSessionInfo } from "../../admin-types";
import { adminApi, getErrorMessage } from "../api";
import { Icon } from "../icons";
import { Notice } from "../components";

export function AdminLogin({
  basePath,
  sessionInfo,
  onAuthenticated,
}: {
  basePath: string;
  sessionInfo: AdminSessionInfo;
  onAuthenticated: (session: AdminSessionInfo) => void;
}) {
  const roles = sessionInfo.roles;
  const [roleId, setRoleId] = useState(roles[0]?.id ?? "admin");
  const [displayName, setDisplayName] = useState("Admin User");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selectedRole = roles.find((role) => role.id === roleId) ?? roles[0];

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const info = await adminApi<AdminSessionInfo>(basePath, "/login", {
        method: "POST",
        json: { role: roleId, displayName },
      });
      onAuthenticated(info);
    } catch (reason: unknown) {
      setError(getErrorMessage(reason));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="cf-login-shell">
      <div className="cf-login-card">
        <div className="cf-login-brand">
          <span className="cf-login-brand__mark" aria-hidden="true">
            <Icon name="shield" size={24} />
          </span>
          <div>
            <strong>CrownForms</strong>
            <span>Admin console</span>
          </div>
        </div>
        <h1 className="cf-login-title">Sign in</h1>
        <p className="cf-login-subtitle">Choose a role to continue to the CrownForms administration area.</p>

        <Notice intent="warning">
          <strong>Fake development login.</strong> No password is required and sessions are kept in memory for now. Replace
          this with your real identity provider before going to production.
        </Notice>

        {error ? (
          <Notice intent="error" onDismiss={() => setError(null)}>
            {error}
          </Notice>
        ) : null}

        <form className="cf-login-form" onSubmit={(event) => void handleSubmit(event)}>
          <fieldset className="cf-fieldset">
            <legend className="cf-fieldset__legend">Select a role</legend>
            <div className="cf-login-roles">
              {roles.map((role) => (
                <label
                  key={role.id}
                  className={`cf-login-role${roleId === role.id ? " cf-login-role--selected" : ""}`}
                >
                  <input
                    type="radio"
                    name="role"
                    value={role.id}
                    checked={roleId === role.id}
                    onChange={() => setRoleId(role.id)}
                  />
                  <span className="cf-login-role__body">
                    <span className="cf-login-role__title">
                      {role.label}
                      <span className="cf-badge cf-badge--neutral">{role.id}</span>
                    </span>
                    <span className="cf-login-role__description">{role.description}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          <label className="cf-form-field">
            <span className="cf-form-field__label">Display name</span>
            <input
              className="cf-input"
              type="text"
              value={displayName}
              maxLength={80}
              autoComplete="name"
              onChange={(event) => setDisplayName(event.target.value)}
            />
            <span className="cf-form-field__hint">Shown in the admin header and used for this fake session only.</span>
          </label>

          <button type="submit" className="cf-btn cf-btn--primary cf-btn--block" disabled={submitting || !selectedRole}>
            {submitting ? "Signing in…" : `Sign in as ${selectedRole?.label ?? "Administrator"}`}
          </button>
        </form>

        <div className="cf-login-footer">
          <a className="cf-link" href={`${basePath}/`}>
            ← Back to public forms
          </a>
          <span className="cf-login-footer__note">Development placeholder</span>
        </div>
      </div>
    </div>
  );
}
