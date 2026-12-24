import { CaptchaWidget } from "@crownforms/renderer";
import type { BootstrapCaptcha } from "./bootstrap";

export interface CaptchaGateProps {
  captcha: BootstrapCaptcha;
  /** Heading/service context shown above the widget. */
  title?: string;
  onVerified: (token: string) => void;
}

/**
 * Intro gate shown before a form session is created when the host protects
 * session creation with CAPTCHA. Verification happens server-side on the
 * session-creation request; once the widget yields a token the form mounts
 * and the client attaches the token header.
 */
export function CaptchaGate({ captcha, title, onVerified }: CaptchaGateProps) {
  return (
    <div className="cf-captcha-gate">
      <h1 className="govuk-heading-l">Verify you are human</h1>
      <p className="govuk-body">
        {title ? `Complete the security check to start ${title}.` : "Complete the security check to start this form."}
      </p>
      <CaptchaWidget
        provider={captcha.provider}
        siteKey={captcha.siteKey}
        scriptUrl={captcha.scriptUrl}
        action={captcha.expectedAction}
        onToken={(token) => {
          if (token) onVerified(token);
        }}
      />
    </div>
  );
}
