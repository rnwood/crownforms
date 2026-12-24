import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CaptchaWidget } from "../src";

afterEach(() => {
  cleanup();
  delete (window as unknown as { turnstile?: unknown }).turnstile;
  delete (window as unknown as { hcaptcha?: unknown }).hcaptcha;
  document.querySelectorAll('script[data-cf-captcha-provider]').forEach((script) => script.remove());
});

describe("CaptchaWidget", () => {
  it("renders the accessible mock checkbox and emits deterministic tokens", () => {
    const onToken = vi.fn();
    render(<CaptchaWidget provider="mock" siteKey="mock-site" onToken={onToken} />);
    const checkbox = screen.getByLabelText("Verify you are human") as HTMLInputElement;
    expect(checkbox.type).toBe("checkbox");
    expect(screen.getByText(/Test CAPTCHA is enabled/)).toBeTruthy();
    fireEvent.click(checkbox);
    expect(onToken).toHaveBeenLastCalledWith("pass:mock-site");
    fireEvent.click(checkbox);
    expect(onToken).toHaveBeenLastCalledWith(null);
  });

  it("loads Turnstile, forwards callbacks, and removes the widget on unmount", async () => {
    const script = document.createElement("script");
    script.dataset.cfCaptchaProvider = "turnstile";
    script.dataset.loaded = "true";
    document.head.appendChild(script);
    const renderMock = vi.fn(() => "widget-1");
    const removeMock = vi.fn();
    (window as unknown as { turnstile: unknown }).turnstile = { render: renderMock, remove: removeMock };
    const onToken = vi.fn();
    const { unmount } = render(
      <CaptchaWidget provider="turnstile" siteKey="site-key" action="session" onToken={onToken} />,
    );
    await waitFor(() => expect(renderMock).toHaveBeenCalledTimes(1));
    const [element, options] = renderMock.mock.calls[0] as unknown as [HTMLElement, Record<string, unknown>];
    expect(element).toBeInstanceOf(HTMLElement);
    expect(options).toMatchObject({ sitekey: "site-key", theme: "light", action: "session" });
    expect(typeof options.callback).toBe("function");
    (options.callback as (token: string) => void)("turnstile-token");
    expect(onToken).toHaveBeenLastCalledWith("turnstile-token");
    (options["expired-callback"] as () => void)();
    expect(onToken).toHaveBeenLastCalledWith(null);
    (options["error-callback"] as () => void)();
    expect(onToken).toHaveBeenLastCalledWith(null);
    unmount();
    expect(removeMock).toHaveBeenCalledWith("widget-1");
  });

  it("renders hCaptcha with the provider script URL and reports load failures with a retry control", async () => {
    const script = document.createElement("script");
    script.dataset.cfCaptchaProvider = "hcaptcha";
    script.dataset.loaded = "true";
    document.head.appendChild(script);
    const renderMock = vi.fn((_element: HTMLElement, _options: Record<string, unknown>) => "hc-widget");
    (window as unknown as { hcaptcha: unknown }).hcaptcha = { render: renderMock, remove: vi.fn() };
    const onToken = vi.fn();
    const { unmount } = render(<CaptchaWidget provider="hcaptcha" siteKey="hc-site" onToken={onToken} theme="dark" />);
    await waitFor(() => expect(renderMock).toHaveBeenCalledTimes(1));
    expect(renderMock.mock.calls[0]?.[1]).toMatchObject({ sitekey: "hc-site", theme: "dark" });
    unmount();

    // A failing script load shows an accessible error and a reload button.
    const failed = document.createElement("script");
    failed.dataset.cfCaptchaProvider = "recaptcha";
    document.head.appendChild(failed);
    render(<CaptchaWidget provider="recaptcha" siteKey="rc-site" scriptUrl="https://captcha.invalid/api.js" onToken={onToken} />);
    // Trigger the script error path (jsdom does not fetch external scripts).
    fireEvent.error(failed);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/could not be loaded/i));
    expect(screen.getByRole("button", { name: "Reload CAPTCHA" })).toBeTruthy();
    failed.remove();
  });
});
