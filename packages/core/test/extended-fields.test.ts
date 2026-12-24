import { describe, expect, it } from "vitest";
import {
  FormEngine,
  applyAuthoritativeInputs,
  createAuthoritativeSessionRecord,
  resolvePaymentFieldConfig,
  toPublicFormDefinition,
  type FormDefinition,
} from "../src";

function extendedForm(): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "extended",
    name: "extended",
    title: "Extended fields",
    sections: [
      {
        id: "main",
        title: "Main",
        fields: [
          { key: "email", type: "email", label: "Email", required: true },
          { key: "phone", type: "phone", label: "Phone" },
          { key: "website", type: "url", label: "Website" },
          { key: "secret", type: "password", label: "Password", required: true },
          { key: "score", type: "range", label: "Score", range: { min: 0, max: 10, step: 2, suffix: "points" } },
          { key: "satisfaction", type: "rating", label: "Satisfaction", required: true, rating: { min: 1, max: 5 } },
          { key: "priority", type: "ranking", label: "Priority", required: true, options: [{ label: "Bins", value: "bins" }, { label: "Roads", value: "roads" }, { label: "Parks", value: "parks" }] },
          {
            key: "quality",
            type: "matrix",
            label: "Quality",
            required: true,
            matrix: {
              rows: [{ label: "Speed", value: "speed" }, { label: "Clarity", value: "clarity" }],
              columns: [{ label: "Good", value: "good" }, { label: "Poor", value: "poor" }],
            },
          },
          { key: "address", type: "address", label: "Address", required: true },
          { key: "signature", type: "signature", label: "Signature", required: true },
          { key: "payment", type: "payment", label: "Fee", required: true, payment: { provider: "sandbox", amount: 25, currency: "GBP", description: "Application fee" } },
          { key: "photo", type: "image", label: "Photo", validation: { maxFiles: 1, accept: ["image/*"] } },
        ],
      },
    ],
  };
}

describe("extended common field types", () => {
  it("validates typed text, password, range, rating, ranking, matrix, address, signature and payment", () => {
    const engine = new FormEngine(extendedForm());
    const emptyErrors = engine.validate();
    expect(emptyErrors.map((error) => error.fieldKey)).toEqual(
      expect.arrayContaining(["email", "secret", "satisfaction", "priority", "quality", "address", "signature", "payment"]),
    );
    engine.setValues({
      email: "not-an-email",
      phone: "abc",
      website: "not a url",
      secret: "hunter2",
      score: "3",
      satisfaction: "9",
      priority: ["bins"],
      quality: { speed: "good" },
      address: { line1: "1 High Street", postcode: "" },
      signature: "data:image/png;base64,AAAA",
      payment: "sandbox:test:25:GBP",
    });
    const errors = engine.validate();
    const messages = errors.map((error) => `${error.fieldKey}: ${error.message}`);
    expect(messages).toEqual(
      expect.arrayContaining([
        expect.stringContaining("email: Enter an email address"),
        expect.stringContaining("phone: Enter a telephone number"),
        expect.stringContaining("website: Enter a web address"),
        expect.stringContaining("score: Enter a value in steps of 2"),
        expect.stringContaining("satisfaction: Choose a rating between 1 and 5"),
        expect.stringContaining("quality: Choose an answer for \"Clarity\""),
        expect.stringContaining("address: Enter town or city"),
      ]),
    );

    engine.setValues({
      email: "ada@example.gov.uk",
      phone: "+44 (0)20 7946 0958",
      website: "https://example.gov.uk/form",
      secret: "correct horse battery staple",
      score: "4",
      satisfaction: "5",
      priority: ["roads", "bins", "parks"],
      quality: { speed: "good", clarity: "good" },
      address: { line1: "1 High Street", town: "London", postcode: "SW1A 1AA" },
      signature: "data:image/png;base64,AAAA",
      payment: "sandbox:test:25:GBP",
      photo: [{ id: "upload-1", name: "photo.png", size: 100, type: "image/png" }],
    });
    expect(engine.validate()).toEqual([]);

    const summary = engine.getSummary();
    expect(summary.find((row) => row.key === "secret")?.value).toBe("••••••••");
    expect(summary.find((row) => row.key === "score")?.value).toBe("4");
    expect(summary.find((row) => row.key === "satisfaction")?.value).toBe("5 / 5");
    expect(summary.find((row) => row.key === "priority")?.value).toBe("Roads, Bins, Parks");
    expect(summary.find((row) => row.key === "quality")?.value).toBe("Speed: Good; Clarity: Good");
    expect(summary.find((row) => row.key === "address")?.value).toBe("1 High Street, London, SW1A 1AA");
    expect(summary.find((row) => row.key === "signature")?.value).toBe("Signed");
    expect(summary.find((row) => row.key === "payment")?.value).toBe("GBP 25 paid");
    expect(summary.find((row) => row.key === "photo")?.value).toBe("photo.png");

    const payload = engine.buildPayload();
    expect(payload.values).toMatchObject({
      email: "ada@example.gov.uk",
      secret: "correct horse battery staple",
      score: "4",
      satisfaction: "5",
      quality: { speed: "good", clarity: "good" },
      address: { line1: "1 High Street", town: "London", postcode: "SW1A 1AA" },
    });
  });

  it("authority accepts structured address/matrix inputs and public views expose safe field configs", () => {
    const definition = extendedForm();
    const record = createAuthoritativeSessionRecord({
      id: "session-1",
      definition,
      formVersion: "v1",
      definitionHash: "hash",
      ownerId: "user-1",
      now: "2026-12-24T12:00:00.000Z",
    });
    const applied = applyAuthoritativeInputs(
      record.session,
      definition,
      {
        email: "ada@example.gov.uk",
        secret: "secret-value",
        score: "6",
        satisfaction: "4",
        priority: ["roads", "parks", "bins"],
        quality: { speed: "good", clarity: "poor" },
        address: { line1: "1 High Street", town: "London", postcode: "SW1A 1AA" },
        signature: "data:image/png;base64,AAAA",
        payment: "sandbox:test:25:GBP",
      },
      {},
      "2026-12-24T12:01:00.000Z",
    );
    expect(applied.ok).toBe(true);
    const section = applied.view.sections[0]!;
    const byKey = new Map(section.fields.map((field) => [field.key, field]));
    expect(byKey.get("score")?.range).toMatchObject({ min: 0, max: 10, step: 2, suffix: "points" });
    expect(byKey.get("satisfaction")?.rating).toMatchObject({ min: 1, max: 5 });
    expect(byKey.get("priority")?.options).toHaveLength(3);
    expect(byKey.get("quality")?.matrix?.rows.map((row) => row.label)).toEqual(["Speed", "Clarity"]);
    expect(byKey.get("address")?.address?.fields.some((field) => field.key === "postcode")).toBe(true);
    expect(byKey.get("payment")?.payment).toMatchObject({ amount: 25, currency: "GBP" });
    expect(byKey.get("quality")?.value).toEqual({ speed: "good", clarity: "poor" });

    const publicDefinition = toPublicFormDefinition(definition);
    const publicFields = publicDefinition.sections[0]!.fields;
    expect(publicFields.find((field) => field.key === "score")?.range).toMatchObject({ min: 0, max: 10 });
    expect(publicFields.find((field) => field.key === "payment")?.payment?.amountExpression).toBeUndefined();
    expect(publicFields.find((field) => field.key === "secret")?.type).toBe("password");
  });

  it("resolves payment amount expressions server-side in views and summaries without exposing them", () => {
    const definition: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "payment-expression",
      name: "payment-expression",
      title: "Payment expression",
      sections: [
        {
          id: "main",
          title: "Main",
          fields: [
            { key: "quantity", type: "number", label: "Quantity" },
            {
              key: "fee",
              type: "payment",
              label: "Licence fee",
              required: true,
              payment: {
                provider: "sandbox",
                amountExpression: "quantity * 10",
                currency: "gbp",
                description: "Licence fee",
              },
            },
          ],
        },
      ],
    };
    const record = createAuthoritativeSessionRecord({
      id: "session-payment",
      definition,
      formVersion: "v1",
      definitionHash: "hash",
      ownerId: "user-1",
      now: "2026-12-24T12:00:00.000Z",
    });
    const unpriced = applyAuthoritativeInputs(record.session, definition, { quantity: "3" }, {}, "2026-12-24T12:01:00.000Z");
    expect(unpriced.ok).toBe(true);
    const fee = unpriced.view.sections[0]!.fields.find((field) => field.key === "fee");
    expect(fee?.payment).toMatchObject({ provider: "sandbox", amount: 30, currency: "GBP", description: "Licence fee" });
    expect((fee?.payment as Record<string, unknown>).amountExpression).toBeUndefined();

    const paid = applyAuthoritativeInputs(
      unpriced.session,
      definition,
      { fee: "sandbox:paid:30:GBP" },
      {},
      "2026-12-24T12:02:00.000Z",
    );
    expect(paid.ok).toBe(true);
    const engine = new FormEngine(definition);
    engine.restoreSnapshot(paid.session.engineState);
    expect(engine.getSummary().find((row) => row.key === "fee")?.value).toBe("GBP 30 paid");

    const publicDefinition = toPublicFormDefinition(definition);
    const publicFee = publicDefinition.sections[0]!.fields.find((field) => field.key === "fee");
    expect(publicFee?.payment?.amountExpression).toBeUndefined();
    expect(publicFee?.payment?.amount).toBeUndefined();
    expect(publicFee?.payment?.currency).toBe("gbp");

    expect(resolvePaymentFieldConfig(undefined)).toMatchObject({ currency: "GBP" });
    expect(resolvePaymentFieldConfig({ amount: "12.50", currency: "usd" })).toMatchObject({ amount: "12.50", currency: "USD" });
    expect(
      resolvePaymentFieldConfig({ amountExpression: "bad()" }, () => {
        throw new Error("not available");
      }).amount,
    ).toBeUndefined();
  });
});
