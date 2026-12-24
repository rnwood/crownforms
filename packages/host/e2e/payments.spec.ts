import http from "node:http";
import { expect, test, type APIRequestContext } from "@playwright/test";
import type { FormAction, FormDefinition } from "@crownforms/core";

function checkoutForm(
  id: string,
  options: {
    amount?: number;
    amountExpression?: string;
    description?: string;
    testMode?: boolean;
    actions?: FormAction[];
  } = {},
): FormDefinition {
  const definition: FormDefinition = {
    format: "crownforms/form",
    version: "1.0",
    id,
    name: id,
    title: "Payment checkout",
    sections: [
      {
        id: "details",
        title: "Payment details",
        fields: [
          { key: "quantity", type: "number", label: "Quantity", required: true },
          { key: "name", type: "text", label: "Your name", required: true },
          {
            key: "fee",
            type: "payment",
            label: "Licence fee",
            required: true,
            payment: {
              provider: "sandbox",
              ...(options.amountExpression !== undefined
                ? { amountExpression: options.amountExpression }
                : { amount: options.amount ?? 25 }),
              currency: "GBP",
              description: options.description ?? "Licence fee",
              ...(options.testMode !== undefined ? { testMode: options.testMode } : {}),
            },
          },
        ],
      },
    ],
    submission: { message: "Thank you. Your reference is {{0}}." },
  };
  if (options.actions && options.actions.length > 0) {
    definition.flow = {
      start: "details",
      stages: [
        { id: "details", title: "Details", type: "form", sectionId: "details", next: "done" },
        { id: "done", title: "Done", type: "confirmation", actions: options.actions },
      ],
    };
  }
  return definition;
}

async function ensureForm(request: APIRequestContext, definition: FormDefinition): Promise<void> {
  const login = await request.post("/admin/api/login", {
    data: { displayName: "Payment e2e", globalAdmin: true },
  });
  expect(login.ok()).toBeTruthy();
  const published = await request.post("/admin/api/forms/publish", {
    data: { definition, version: "v1" },
  });
  expect(published.ok()).toBeTruthy();
  const permissions = await request.get(`/admin/api/permissions?scopeType=form&scopeId=${definition.id}`);
  expect(permissions.ok()).toBeTruthy();
  const body = (await permissions.json()) as {
    grants?: Array<{ subjectType: string; subjectId: string; permission: string }>;
  };
  const exists = (body.grants ?? []).some(
    (grant) =>
      grant.subjectType === "team" && grant.subjectId === "anonymous" && grant.permission === "forms.complete",
  );
  if (!exists) {
    const grant = await request.post("/admin/api/permissions", {
      data: {
        scopeType: "form",
        scopeId: definition.id,
        subjectType: "team",
        subjectId: "anonymous",
        permission: "forms.complete",
      },
    });
    expect(grant.ok()).toBeTruthy();
  }
}

test.describe("payment field checkout UI", () => {
  test("pays a required computed payment through the host sandbox route and records the linked intent", async ({
    page,
    request,
  }) => {
    const formId = "payment-checkout-e2e";
    await ensureForm(request, checkoutForm(formId, { amountExpression: "quantity * 10", description: "Licence fee" }));
    await page.goto(`/forms/${formId}`, { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1, name: "Payment details" })).toBeVisible();
    await page.getByLabel("Quantity").fill("3");
    await page.getByLabel("Your name").fill("Ada Lovelace");
    await expect(page.getByText("Amount due: GBP 30")).toBeVisible({ timeout: 15_000 });
    const sessionId = await page.locator("[data-server-form-id]").first().getAttribute("data-server-form-id");
    expect(sessionId).toBeTruthy();

    // Required payment is enforced by the server before the intent is created.
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText("Enter Licence fee").first()).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: "Payment details" })).toBeVisible();

    await page.getByRole("button", { name: "Pay GBP 30" }).click();
    await expect(page.getByText("Payment recorded (sandbox:paid:30:GBP).")).toBeVisible({ timeout: 15_000 });
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Check your answers" })).toBeVisible();
    await expect(page.getByText("GBP 30 paid")).toBeVisible();
    await page.getByRole("button", { name: "Submit" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Application complete" })).toBeVisible();

    const payments = await request.get("/admin/api/payments?limit=50");
    expect(payments.ok()).toBeTruthy();
    const ledger = (await payments.json()) as {
      items: Array<{
        id: string;
        provider: string;
        formId?: string;
        sessionId?: string;
        fieldKey?: string;
        amount: number;
        currency: string;
        status: string;
      }>;
    };
    const intent = ledger.items.find((item) => item.formId === formId && item.sessionId === sessionId);
    expect(intent).toMatchObject({
      provider: "sandbox",
      formId,
      sessionId,
      fieldKey: "fee",
      amount: 3000,
      currency: "GBP",
      status: "paid",
    });
  });

  test("redirects to a hosted checkout and recovers the paid status when returning to the form", async ({
    page,
    request,
  }) => {
    const formId = "payment-hosted-e2e";
    await ensureForm(request, checkoutForm(formId, { amount: 25 }));
    let createCalls = 0;
    let submittedBody: Record<string, unknown> | null = null;
    await page.route("**/v1/sessions/*/payment-intents", async (route) => {
      createCalls += 1;
      submittedBody = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({
          intent: {
            id: "pi_e2e_hosted",
            provider: "stripe",
            amount: 2500,
            currency: "GBP",
            status: "pending",
            reference: "PAY-HOSTED",
            redirectUrl: "https://checkout.example.test/pay/pi_e2e_hosted",
          },
        }),
      });
    });
    await page.route("**/v1/payments/pi_e2e_hosted", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          intent: {
            id: "pi_e2e_hosted",
            provider: "stripe",
            amount: 2500,
            currency: "GBP",
            status: "paid",
            reference: "PAY-HOSTED",
          },
        }),
      });
    });
    await page.route("https://checkout.example.test/**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "text/html",
        body: "<html><body><main><h1>Hosted checkout</h1><p>Complete your payment with the provider.</p></main></body></html>",
      });
    });

    await page.goto(`/forms/${formId}`, { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1, name: "Payment details" })).toBeVisible();
    await page.getByLabel("Quantity").fill("1");
    await page.getByLabel("Your name").fill("Grace Hopper");
    await page.getByRole("button", { name: "Pay GBP 25" }).click();
    await page.waitForURL("https://checkout.example.test/pay/pi_e2e_hosted");
    await expect(page.getByRole("heading", { level: 1, name: "Hosted checkout" })).toBeVisible();
    expect(createCalls).toBe(1);
    expect(submittedBody).toMatchObject({ fieldKey: "fee" });
    expect(typeof submittedBody?.returnUrl).toBe("string");
    expect(typeof submittedBody?.idempotencyKey).toBe("string");

    // Returning to the form restores the draft session and pending intent, then records the paid status.
    await page.goto(`/forms/${formId}`, { waitUntil: "networkidle" });
    await expect(page.getByText("Payment recorded (stripe:paid:25:GBP).")).toBeVisible({ timeout: 15_000 });
    expect(createCalls).toBe(1);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Check your answers" })).toBeVisible();
    await expect(page.getByText("GBP 25 paid")).toBeVisible();
  });

  test("runs a payment.paid flow action through the outbox after a sandbox webhook", async ({ page, request }) => {
    const received: Array<{ url: string; body: Record<string, unknown> }> = [];
    const hookServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let body: Record<string, unknown> = {};
        try {
          body = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          body = { raw };
        }
        received.push({ url: req.url ?? "", body });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    await new Promise<void>((resolve) => hookServer.listen(0, "127.0.0.1", resolve));
    const address = hookServer.address();
    if (!address || typeof address === "string") throw new Error("Payment hook server did not bind a port.");
    const formId = "payment-action-e2e";
    try {
      const login = await request.post("/admin/api/login", {
        data: { displayName: "Payment action e2e", globalAdmin: true },
      });
      expect(login.ok()).toBeTruthy();
      const connector = await request.put("/admin/api/connectors/payment-hook-e2e", {
        data: {
          name: "Payment hook",
          type: "http",
          enabled: true,
          config: { baseUrl: `http://127.0.0.1:${address.port}`, allowPrivate: true },
        },
      });
      expect(connector.ok()).toBeTruthy();
      await ensureForm(
        request,
        checkoutForm(formId, {
          amount: 30,
          testMode: false,
          actions: [
            {
              id: "paid-webhook",
              type: "webhook",
              title: "Notify payment paid",
              trigger: "payment.paid",
              connector: "payment-hook-e2e",
              config: {
                path: "/paid",
                payloadFields: {
                  status: "payment.status",
                  amount: "payment.amountMajor",
                  reference: "payment.reference",
                },
              },
              valueModes: {
                "payloadFields.status": "expression",
                "payloadFields.amount": "expression",
                "payloadFields.reference": "expression",
              },
            },
          ],
        }),
      );

      await page.goto(`/forms/${formId}`, { waitUntil: "networkidle" });
      await expect(page.getByRole("heading", { level: 1, name: "Payment details" })).toBeVisible();
      await page.getByLabel("Quantity").fill("1");
      await page.getByLabel("Your name").fill("Katherine Johnson");
      await page.getByRole("button", { name: "Pay GBP 30" }).click();
      await expect(page.getByText(/Payment is pending/)).toBeVisible({ timeout: 15_000 });

      const payments = await request.get("/admin/api/payments?limit=50");
      expect(payments.ok()).toBeTruthy();
      const ledger = (await payments.json()) as {
        items: Array<{ id: string; formId?: string; status: string; reference: string }>;
      };
      const intent = ledger.items.find((item) => item.formId === formId && item.status === "pending");
      expect(intent).toBeTruthy();
      const webhook = await request.post("/v1/payments/webhooks/sandbox", {
        data: {
          id: "evt_e2e_paid_1",
          type: "payment.succeeded",
          status: "paid",
          intentId: intent!.id,
          reference: intent!.reference,
        },
      });
      expect(webhook.ok()).toBeTruthy();
      expect(await webhook.json()).toMatchObject({ ok: true, duplicate: false, event: { status: "paid", intentId: intent!.id } });

      // Outbox worker or the admin process endpoint delivers the webhook-driven flow action.
      await expect
        .poll(async () => {
          await request.post("/admin/api/outbox/process");
          return received.length;
        }, { timeout: 15_000 })
        .toBeGreaterThanOrEqual(1);
      expect(received[0]).toEqual({
        url: "/paid",
        body: { status: "paid", amount: 30, reference: intent!.reference },
      });
      const outbox = await request.get("/admin/api/outbox?limit=50");
      expect(outbox.ok()).toBeTruthy();
      const events = (await outbox.json()) as {
        items: Array<{ type: string; status: string; action?: { id?: string; trigger?: string } }>;
      };
      expect(events.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: "payment.action",
            status: "delivered",
            action: expect.objectContaining({ id: "paid-webhook", trigger: "payment.paid" }),
          }),
        ]),
      );
      const pageLogin = await page.request.post("/admin/api/login", {
        data: { displayName: "Outbox e2e", globalAdmin: true },
      });
      expect(pageLogin.ok()).toBeTruthy();
      await page.goto("/admin/outbox", { waitUntil: "networkidle" });
      await expect(page.getByRole("heading", { level: 1, name: "Outbox" })).toBeVisible();
      await expect(page.getByText("Trigger: payment.paid")).toBeVisible();
    } finally {
      await new Promise<void>((resolve) => hookServer.close(() => resolve()));
    }
  });

  test("handles failed, cancelled, pending embedded and locally cancelled payment outcomes with retry", async ({
    page,
    request,
  }) => {
    const formId = "payment-outcomes-e2e";
    await ensureForm(request, checkoutForm(formId, { amount: 12 }));
    const intents = [
      { id: "pi_failed", provider: "sandbox", amount: 1200, currency: "GBP", status: "failed" },
      { id: "pi_cancelled", provider: "sandbox", amount: 1200, currency: "GBP", status: "cancelled" },
      { id: "pi_pending_a", provider: "sandbox", amount: 1200, currency: "GBP", status: "pending" },
      { id: "pi_pending_b", provider: "sandbox", amount: 1200, currency: "GBP", status: "pending" },
    ];
    let createCalls = 0;
    await page.route("**/v1/sessions/*/payment-intents", async (route) => {
      const next = intents[Math.min(createCalls, intents.length - 1)];
      createCalls += 1;
      await route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({ intent: next }),
      });
    });
    let statusCalls = 0;
    await page.route("**/v1/payments/pi_pending_b", async (route) => {
      statusCalls += 1;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          intent: { id: "pi_pending_b", provider: "sandbox", amount: 1200, currency: "GBP", status: "paid" },
        }),
      });
    });

    await page.goto(`/forms/${formId}`, { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1, name: "Payment details" })).toBeVisible();
    await page.getByLabel("Quantity").fill("1");
    await page.getByLabel("Your name").fill("Alan Turing");

    await page.getByRole("button", { name: "Pay GBP 12" }).click();
    await expect(page.getByRole("alert")).toContainText("Payment failed. No payment was taken.");
    await page.getByRole("button", { name: "Try paying GBP 12 again" }).click();
    await expect(page.getByRole("alert")).toContainText("Payment cancelled. No payment was taken.");

    // Pending embedded flow offers status checks and local cancellation.
    await page.getByRole("button", { name: "Try paying GBP 12 again" }).click();
    await expect(page.getByText("Payment is pending. Complete the payment, then check the status below.")).toBeVisible();
    await page.getByRole("button", { name: "Cancel payment" }).click();
    await expect(page.getByRole("alert")).toContainText("Payment cancelled. No payment was taken.");

    await page.getByRole("button", { name: "Try paying GBP 12 again" }).click();
    await expect(page.getByRole("button", { name: "Check payment status" })).toBeVisible();
    await page.getByRole("button", { name: "Check payment status" }).click();
    await expect(page.getByText("Payment recorded (sandbox:paid:12:GBP).")).toBeVisible();
    expect(createCalls).toBe(4);
    expect(statusCalls).toBeGreaterThanOrEqual(1);
  });
});
