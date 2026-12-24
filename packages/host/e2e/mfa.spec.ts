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

test.describe("Admin MFA enrolment and step-up UI", () => {
  test("prompts to set up MFA, enrols with QR/secret/recovery codes, verifies and revokes step-up", async ({ page }) => {
    await page.goto("/admin", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: "Sign in", level: 1 })).toBeVisible();
    await page.getByRole("button", { name: "Sign in", exact: true }).click();

    // The global-admin policy blocks overview and AdminApp opens the setup prompt.
    const setupDialog = page.getByRole("dialog");
    await expect(setupDialog.getByRole("heading", { name: "Set up multi-factor authentication" })).toBeVisible();
    await setupDialog.getByRole("button", { name: "Open MFA settings" }).click();
    await expect(page).toHaveURL(/\/admin\/security$/);
    await expect(page.getByRole("heading", { name: "MFA & security", level: 1 })).toBeVisible();

    await page.getByRole("button", { name: "Set up authenticator app" }).click();
    const secret = (await page.getByTestId("mfa-secret").textContent())!.trim();
    expect(secret).toMatch(/^[A-Z2-7]{20,}$/);
    await expect(page.getByRole("img", { name: /QR code/i })).toBeVisible();
    await expect(page.getByRole("list", { name: "Recovery codes" }).getByRole("listitem")).toHaveCount(8);
    const recoveryCodes = await page.getByRole("list", { name: "Recovery codes" }).getByRole("listitem").allTextContents();
    expect(recoveryCodes[0]).toMatch(/^[A-Z2-7]{5}-[A-Z2-7]{5}$/);

    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download recovery codes" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("crownforms-recovery-codes.txt");

    await page.getByLabel("Authenticator confirmation code").fill(totp(secret));
    await page.getByRole("button", { name: "Confirm and enable MFA" }).click();
    await expect(page.getByText("Multi-factor authentication is enabled and this session is verified.")).toBeVisible();
    await expect(page.getByText("This session is verified for MFA-protected actions.")).toBeVisible();

    // With the step-up cookie set, the gated overview is accessible.
    await page.getByRole("link", { name: "Overview", exact: true }).first().click();
    await expect(page).toHaveURL(/\/admin\/?$/);
    await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible();

    // Revoke step-up: the next overview request triggers the step-up prompt.
    await page.getByRole("link", { name: "MFA & security" }).first().click();
    await page.getByRole("button", { name: "Revoke step-up" }).click();
    await expect(page.getByText("Step-up verification was revoked", { exact: false })).toBeVisible();
    await page.getByRole("link", { name: "Overview", exact: true }).first().click();

    const verifyDialog = page.getByRole("dialog");
    await expect(verifyDialog.getByRole("heading", { name: "Verify with multi-factor authentication" })).toBeVisible();
    const promptInput = verifyDialog.getByLabel("Authentication or recovery code");
    await promptInput.fill("000000");
    await verifyDialog.getByRole("button", { name: "Verify" }).click();
    await expect(verifyDialog.getByText("The authentication code is invalid.", { exact: false })).toBeVisible();

    // A valid recovery code satisfies step-up; the overview is accessible after reload.
    await promptInput.fill(recoveryCodes[0]!);
    await verifyDialog.getByRole("button", { name: "Verify" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.reload({ waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible();
  });
});
