// Local demo backend for the authoritative forms service.
// Run after building workspace packages: pnpm build && node scripts/run-authority-demo.mjs
import http from "node:http";
import {
  FormAuthorityService,
  MemoryFormAuthorityStore,
  createFormAuthorityFetchHandler,
  createFormAuthorityNodeHandler,
} from "../packages/server/dist/index.js";

const port = Number(process.env.AUTHORITY_PORT ?? 3100);
const origin = process.env.AUTHORITY_ORIGIN ?? `http://127.0.0.1:${port}`;

const demoForm = {
  format: "crownforms/form",
  version: "1.0",
  id: "server-demo",
  name: "server-demo",
  title: "Server-authoritative demo",
  description: "Rules, calculations, flow and submission are evaluated by the new CrownForms backend.",
  sections: [
    {
      id: "details",
      title: "Your details",
      fields: [
        { key: "fullName", type: "text", label: "Full name", required: true, hint: "As shown on your ID" },
        { key: "email", type: "text", label: "Email address", required: true, hint: "We will only use this for this demo." },
        {
          key: "country",
          type: "select",
          label: "Country",
          lookup: { source: "countries", displayField: "label", valueField: "value" },
          required: true,
        },
        { key: "amount", type: "number", label: "Donation amount (£)", defaultValue: "50", validation: { min: 1 } },
        { key: "newsletter", type: "checkbox", label: "Add a £10 newsletter support pack" },
        {
          key: "deliveryNotes",
          type: "text",
          label: "Newsletter delivery notes",
          hint: "Shown and required only when the newsletter support pack is selected.",
          visibleWhen: "newsletter == true",
          requiredWhen: "newsletter == true",
        },
        {
          key: "total",
          type: "calculated",
          label: "Total to pay (£)",
          formula: "number(amount) + if(newsletter == true, 10, 0)",
        },
        { key: "caseRef", type: "calculated", label: "Case reference", formula: "token('caseRef')" },
        { key: "serverOnly", type: "hidden", label: "Server only", hidden: true, defaultValue: "never-sent-to-browser" },
      ],
    },
    {
      id: "confirm",
      title: "Confirm",
      fields: [
        { key: "confirmDetails", type: "static", label: "Please check your answers before submitting." },
        { key: "agree", type: "checkbox", label: "I confirm the details are correct", required: true },
      ],
    },
  ],
  flow: {
    start: "step-details",
    stages: [
      { id: "step-details", title: "Your details", type: "form", sectionId: "details", next: "step-confirm" },
      { id: "step-confirm", title: "Confirm", type: "form", sectionId: "confirm", next: "done" },
      {
        id: "done",
        title: "Done",
        type: "confirmation",
        actions: [
          { id: "demo-message", type: "message", title: "Server confirmation action", config: { message: "Server action acknowledged" } },
        ],
      },
    ],
  },
};

const service = new FormAuthorityService({
  store: new MemoryFormAuthorityStore(),
  context: (_session, principal) => ({
    tokens: { caseRef: "DEMO-CASE-1001", userId: principal.id },
  }),
  lookupAdapter: async ({ query }) => {
    const choices = [
      { label: "United Kingdom", value: "uk" },
      { label: "France", value: "fr" },
      { label: "Germany", value: "de" },
      { label: "Other", value: "other" },
    ];
    const filter = typeof query?.filter === "string" ? query.filter.trim().toLowerCase() : "";
    return filter ? choices.filter((choice) => choice.label.toLowerCase().includes(filter)) : choices;
  },
  onAction: async (action) => {
    console.log(`[authority] server action: ${action.type} — ${action.title ?? action.id ?? "untitled"}`);
  },
  onSubmit: async ({ payload, principal }) => {
    const reference = `DEMO-${Date.now().toString().slice(-6)}`;
    console.log(`[authority] submission from ${principal.id}: ${JSON.stringify(payload.values)}`);
    return {
      reference,
      message: "Submitted to the authoritative demo server. No external service was called.",
    };
  },
});

await service.publishForm(demoForm, { version: "demo-1" });

const handler = createFormAuthorityFetchHandler(service, {
  principal: (request) => {
    const user = request.headers.get("x-user");
    return user ? { id: user } : null;
  },
});

const server = http.createServer(createFormAuthorityNodeHandler(handler));
server.listen(port, "127.0.0.1", () => {
  console.log(`[authority] listening on ${origin}`);
  console.log(`[authority] demo form: server-demo (version demo-1)`);
  console.log(`[authority] send header x-user: demo-user from the browser demo client`);
});
