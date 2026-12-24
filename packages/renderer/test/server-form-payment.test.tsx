import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFormAuthorityClient, type FormDefinition } from "@crownforms/core";
import {
  FormAuthorityService,
  MemoryFormAuthorityStore,
  createFormAuthorityFetchHandler,
} from "@crownforms/server";
import {
  ServerFormRenderer,
  type FormPaymentsAdapter,
  type PaymentCheckoutRequest,
  type PaymentIntentView,
} from "../src";

const paymentDefinition: FormDefinition = {
  format: "crownforms/form",
  version: "1.0",
  id: "payment-form",
  name: "payment-form",
  title: "Payment form",
  submission: { message: "Paid and submitted." },
  flow: {
    start: "step-details",
    stages: [
      { id: "step-details", title: "Payment details", type: "form", sectionId: "details", next: "done" },
      { id: "done", title: "Done", type: "confirmation" },
    ],
  },
  sections: [
    {
      id: "details",
      title: "Payment details",
      fields: [
        { key: "name", type: "text", label: "Your name", required: true },
        {
          key: "fee",
          type: "payment",
          label: "Application fee",
          hint: "Pay the fee before continuing",
          required: true,
          payment: {
            provider: "sandbox",
            amount: 25,
            currency: "GBP",
            description: "Licence fee",
          },
        },
      ],
    },
  ],
};

function createTestStack() {
  const service = new FormAuthorityService({
    store: new MemoryFormAuthorityStore(),
    now: () => new Date("2026-12-24T12:00:00.000Z"),
  });
  const handler = createFormAuthorityFetchHandler(service, {
    principal: (request) => ({ id: request.headers.get("x-user") ?? "alice" }),
  });
  const fetchImpl: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("x-user", "alice");
    return handler.fetch(
      new Request(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url, {
        method: init?.method,
        headers,
        ...(init?.body !== undefined ? { body: init.body } : {}),
      }),
    );
  };
  const client = createFormAuthorityClient({ baseUrl: "https://api.test", fetch: fetchImpl });
  return { service, client };
}

function intent(overrides: Partial<PaymentIntentView> = {}): PaymentIntentView {
  return {
    id: "pay_1",
    provider: "sandbox",
    amount: 2500,
    currency: "GBP",
    status: "paid",
    reference: "PAY-1",
    ...overrides,
  };
}

afterEach(() => {
  window.localStorage.clear();
});

describe("ServerFormRenderer payment checkout", () => {
  it("shows an accessible unavailable hint when payments are disabled and renders the configured amount", async () => {
    const user = userEvent.setup();
    const { service, client } = createTestStack();
    await service.publishForm(paymentDefinition, { version: "v1" });
    const created = await client.createSession("payment-form");
    render(<ServerFormRenderer client={client} sessionId={created.view.sessionId} chrome={false} />);
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Payment details" })).toBeInTheDocument());
    expect(screen.getByText("Amount due: GBP 25")).toBeInTheDocument();
    expect(screen.getByText("Licence fee")).toBeInTheDocument();
    expect(screen.getByText("Online payment is not available in this service")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Pay GBP 25" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Clear payment" })).not.toBeInTheDocument();

    // The server still enforces the required payment when the user tries to continue.
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.getAllByText("Enter Application fee").length).toBeGreaterThanOrEqual(1));
  });

  it("creates an intent for a paid sandbox payment, records it through the authoritative session and submits", async () => {
    const user = userEvent.setup();
    const { service, client } = createTestStack();
    await service.publishForm(paymentDefinition, { version: "v1" });
    const created = await client.createSession("payment-form");
    const sessionId = created.view.sessionId;
    const createIntent = vi.fn(async (_request: PaymentCheckoutRequest) => intent());
    const payments: FormPaymentsAdapter = {
      pollIntervalMs: 0,
      createIntent,
      getIntent: vi.fn(async () => intent()),
    };
    render(<ServerFormRenderer client={client} sessionId={sessionId} payments={payments} chrome={false} />);
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Payment details" })).toBeInTheDocument());
    await user.type(screen.getByLabelText("Your name"), "Ada Lovelace");
    const payButton = screen.getByRole("button", { name: "Pay GBP 25" });
    expect(payButton).toBeEnabled();
    await user.click(payButton);

    await waitFor(() => expect(screen.getByText("Payment recorded (sandbox:paid:25:GBP).")).toBeInTheDocument());
    expect(createIntent).toHaveBeenCalledTimes(1);
    expect(createIntent).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId,
        fieldKey: "fee",
        provider: "sandbox",
        amount: 25,
        currency: "GBP",
        description: "Licence fee",
      }),
    );
    expect(createIntent.mock.calls[0]![0]?.returnUrl).toEqual(expect.any(String));
    expect(createIntent.mock.calls[0]![0]?.idempotencyKey).toMatch(/^field:/);

    await waitFor(async () => {
      const latest = await client.getSession(sessionId);
      expect(latest.view.values.fee).toBe("sandbox:paid:25:GBP");
    });

    await user.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Check your answers" })).toBeInTheDocument());
    expect(screen.getByText("GBP 25 paid")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Application complete" })).toBeInTheDocument());
  });

  it("redirects to a hosted checkout and recovers the pending intent on return", async () => {
    const user = userEvent.setup();
    const { service, client } = createTestStack();
    await service.publishForm(paymentDefinition, { version: "v1" });
    const created = await client.createSession("payment-form");
    const sessionId = created.view.sessionId;
    const redirect = vi.fn();
    const getIntent = vi.fn(async () =>
      intent({ id: "pi_host", provider: "stripe", amount: 5000, currency: "GBP", status: "paid" }),
    );
    const payments: FormPaymentsAdapter = {
      pollIntervalMs: 0,
      redirect,
      createIntent: vi.fn(async () =>
        intent({
          id: "pi_host",
          provider: "stripe",
          amount: 5000,
          currency: "GBP",
          status: "pending",
          redirectUrl: "https://checkout.example.test/pay/pi_host",
        }),
      ),
      getIntent,
    };
    const first = render(<ServerFormRenderer client={client} sessionId={sessionId} payments={payments} chrome={false} />);
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Payment details" })).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Pay GBP 25" }));
    await waitFor(() => expect(redirect).toHaveBeenCalledWith("https://checkout.example.test/pay/pi_host"));
    expect(screen.getByRole("button", { name: "Continue to payment" })).toBeInTheDocument();
    expect(window.localStorage.getItem(`crownforms:payment:${sessionId}:form-fee`)).toBe("pi_host");
    first.unmount();

    // Returning to the form recovers the pending intent, checks its paid status and records the value.
    render(<ServerFormRenderer client={client} sessionId={sessionId} payments={payments} chrome={false} />);
    await waitFor(() => expect(getIntent).toHaveBeenCalledWith("pi_host"));
    await waitFor(() => expect(screen.getByText("Payment recorded (stripe:paid:50:GBP).")).toBeInTheDocument());
    expect(window.localStorage.getItem(`crownforms:payment:${sessionId}:form-fee`)).toBeNull();
    await waitFor(async () => {
      const latest = await client.getSession(sessionId);
      expect(latest.view.values.fee).toBe("stripe:paid:50:GBP");
    });
  });

  it("handles embedded pending status checks, local cancellation, failed/cancelled provider outcomes and retry", async () => {
    const user = userEvent.setup();
    const { service, client } = createTestStack();
    await service.publishForm(paymentDefinition, { version: "v1" });
    const created = await client.createSession("payment-form");
    const sessionId = created.view.sessionId;
    const pending = intent({ id: "pi_embed", provider: "sandbox", status: "pending" });
    const failed = intent({ id: "pi_fail", provider: "sandbox", status: "failed" });
    const cancelled = intent({ id: "pi_cancel", provider: "sandbox", status: "cancelled" });
    const createIntent = vi
      .fn()
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(cancelled)
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(pending);
    const getIntent = vi
      .fn()
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(intent({ id: "pi_embed", provider: "sandbox", status: "paid" }));
    const payments: FormPaymentsAdapter = { pollIntervalMs: 0, createIntent, getIntent };
    render(<ServerFormRenderer client={client} sessionId={sessionId} payments={payments} chrome={false} />);
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Payment details" })).toBeInTheDocument());

    // Failed outcome offers a retry.
    await user.click(screen.getByRole("button", { name: "Pay GBP 25" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Payment failed. No payment was taken."));
    expect(screen.getByText("Amount due: GBP 25")).toBeInTheDocument();

    // Provider-cancelled outcome also offers a retry.
    await user.click(screen.getByRole("button", { name: "Try paying GBP 25 again" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Payment cancelled. No payment was taken."));

    // Embedded pending flow: pending panel, manual status check, local cancel, then paid confirmation.
    await user.click(screen.getByRole("button", { name: "Try paying GBP 25 again" }));
    await waitFor(() => expect(screen.getByText(/Payment is pending/)).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Check payment status" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Check payment status" }));
    await waitFor(() => expect(getIntent).toHaveBeenCalledTimes(1));
    expect(screen.getByText(/Payment is pending/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel payment" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Payment cancelled. No payment was taken."));
    expect(screen.getByRole("button", { name: "Try paying GBP 25 again" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Try paying GBP 25 again" }));
    await waitFor(() => expect(screen.getByText(/Payment is pending/)).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Check payment status" }));
    await waitFor(() => expect(screen.getByText("Payment recorded (sandbox:paid:25:GBP).")).toBeInTheDocument());
    expect(getIntent).toHaveBeenCalledTimes(2);
    await waitFor(async () => {
      const latest = await client.getSession(sessionId);
      expect(latest.view.values.fee).toBe("sandbox:paid:25:GBP");
    });
  });
});
