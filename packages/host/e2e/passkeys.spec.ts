import crypto from "node:crypto";
import { expect, test } from "@playwright/test";

function base32Decode(secret: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const character of secret.toUpperCase().replace(/[\s=-]/g, "")) {
    const index = alphabet.indexOf(character);
    if (index < 0) throw new Error("Invalid base32 secret");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function totp(secret: string, timeMs = Date.now()): string {
  const counter = Math.floor(timeMs / 1000 / 30);
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(counter));
  const digest = crypto.createHmac("sha1", base32Decode(secret)).update(buffer).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff);
  return String(binary % 1_000_000).padStart(6, "0");
}

test.describe("Admin passkey MFA, recovery code regeneration and step-up modal", () => {
  test("registers a passkey, verifies step-up with it, adds TOTP, regenerates recovery codes and removes the passkey", async ({
    page,
    context,
  }) => {
    const client = await context.newCDPSession(page);
    await client.send("WebAuthn.enable");
    const { authenticatorId } = await client.send("WebAuthn.addVirtualAuthenticator", {
      options: {
        protocol: "ctap2",
        ctap2Version: "ctap2_1",
        transport: "internal",
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
    expect(authenticatorId).toBeTruthy();

    await page.goto("/admin", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: "Sign in", level: 1 })).toBeVisible();
    await page.getByRole("button", { name: "Sign in", exact: true }).click();

    const setupDialog = page.getByRole("dialog");
    await expect(setupDialog.getByRole("heading", { name: "Set up multi-factor authentication" })).toBeVisible();
    await setupDialog.getByRole("button", { name: "Open MFA settings" }).click();
    await expect(page).toHaveURL(/\/admin\/security$/);
    await expect(page.getByRole("heading", { name: "MFA & security", level: 1 })).toBeVisible();

    // Register a passkey; the first passkey also verifies the session.
    await page.getByLabel("Passkey name (optional)").fill("E2E laptop");
    await page.getByRole("button", { name: "Add passkey" }).click();
    await expect(page.getByText("Passkey added and this session is verified.")).toBeVisible();
    const registered = page.getByRole("list", { name: "Registered passkeys" });
    await expect(registered.getByText("E2E laptop")).toBeVisible();
    await expect(page.getByText("Your session is verified, so you can add or remove passkeys.")).toBeVisible();

    // The verified session reaches the gated overview.
    await page.getByRole("link", { name: "Overview", exact: true }).first().click();
    await expect(page).toHaveURL(/\/admin\/?$/);
    await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible();

    // ---- Passkey sign-in from the public login page ----
    await context.clearCookies();
    await page.goto("/login?returnTo=/", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: "Sign in", level: 1 })).toBeVisible();
    const publicPasskeyButton = page.getByRole("button", { name: "Sign in with a passkey" });
    await expect(publicPasskeyButton).toBeVisible();
    await publicPasskeyButton.click();
    await expect(page.getByText("Signed in as")).toBeVisible({ timeout: 15_000 });
    const publicSession = await page.request.get("/auth/session");
    expect(await publicSession.json()).toMatchObject({
      authenticated: true,
      user: { displayName: "Admin User" },
    });

    // ---- Passkey sign-in from the admin login page ----
    await context.clearCookies();
    await page.goto("/admin", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: "Sign in", level: 1 })).toBeVisible();
    const adminPasskeyButton = page.getByRole("button", { name: "Sign in with a passkey" });
    await expect(adminPasskeyButton).toBeVisible();
    await adminPasskeyButton.click();
    // Sign-in alone does not carry MFA step-up; the global-admin policy opens the verify modal.
    const loginVerifyDialog = page.getByRole("dialog");
    await expect(
      loginVerifyDialog.getByRole("heading", { name: "Verify with multi-factor authentication" }),
    ).toBeVisible({ timeout: 15_000 });
    await loginVerifyDialog.getByRole("button", { name: "Use passkey" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.reload({ waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible();

    // Revoke step-up and use the passkey from the global step-up modal.
    await page.getByRole("link", { name: "MFA & security" }).first().click();
    await page.getByRole("button", { name: "Revoke step-up" }).click();
    await expect(page.getByText("Step-up verification was revoked", { exact: false })).toBeVisible();
    await page.getByRole("link", { name: "Overview", exact: true }).first().click();
    const verifyDialog = page.getByRole("dialog");
    await expect(verifyDialog.getByRole("heading", { name: "Verify with multi-factor authentication" })).toBeVisible();
    await verifyDialog.getByRole("button", { name: "Use passkey" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.reload({ waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible();

    // Add a TOTP authenticator as an additional factor and confirm it.
    await page.getByRole("link", { name: "MFA & security" }).first().click();
    await page.getByRole("button", { name: "Set up authenticator app" }).click();
    const secret = (await page.getByTestId("mfa-secret").textContent())!.trim();
    expect(secret).toMatch(/^[A-Z2-7]{20,}$/);
    await page.getByLabel("Authenticator confirmation code").fill(totp(secret));
    await page.getByRole("button", { name: "Confirm and enable MFA" }).click();
    await expect(page.getByText("Multi-factor authentication is enabled and this session is verified.")).toBeVisible();

    // Regenerate recovery codes after the confirmed step-up.
    const regenerate = page.getByRole("button", { name: "Regenerate recovery codes" });
    await expect(regenerate).toBeEnabled();
    await regenerate.click();
    await expect(page.getByText("New recovery codes were generated", { exact: false })).toBeVisible();
    const newCodes = page.getByRole("list", { name: "New recovery codes" });
    await expect(newCodes.getByRole("listitem")).toHaveCount(8);
    const codes = await newCodes.getByRole("listitem").allTextContents();
    expect(codes[0]).toMatch(/^[A-Z2-7]{5}-[A-Z2-7]{5}$/);
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download recovery codes" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("crownforms-recovery-codes.txt");

    // Remove the passkey (TOTP remains enabled).
    page.once("dialog", (dialog) => void dialog.accept());
    await registered.getByRole("button", { name: "Remove" }).click();
    await expect(page.getByText("Passkey \"E2E laptop\" was removed.")).toBeVisible();
    await expect(page.getByText("No passkeys are registered for your account yet.")).toBeVisible();
    await expect(page.getByText("MFA enabled").locator("..")).toContainText("Yes");
  });
});
