import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { NeutralForm, NeutralFormApi, NeutralFormApiEventMap } from "@crownforms/core";
import { NeutralFormRenderer, getNeutralFormApi, type NeutralFormElement } from "../src";

const form: NeutralForm = {
  format: "crownforms/neutral",
  version: "1.0",
  id: "api-render-form",
  name: "api-render-form",
  title: "API render form",
  sections: [
    {
      id: "one",
      title: "One",
      fields: [
        { key: "name", type: "text", label: "Your name", required: true },
        { key: "showMore", type: "checkbox", label: "Show more" },
        { key: "details", type: "text", label: "Details", visibleWhen: "showMore == true" },
        { key: "computed", type: "calculated", label: "Computed", formula: "upper(name)" },
        { key: "run", type: "button", label: "Run action" },
      ],
    },
    {
      id: "two",
      title: "Two",
      fields: [{ key: "extra", type: "text", label: "Extra" }],
    },
  ],
  flow: {
    start: "first",
    stages: [
      { id: "first", title: "One", type: "form", sectionId: "one", next: "second" },
      { id: "second", title: "Two", type: "form", sectionId: "two" },
    ],
  },
};

describe("NeutralFormRenderer JavaScript API binding", () => {
  it("binds the API to props, DOM and events, and drives validation, actions and flow", async () => {
    const user = userEvent.setup();
    let api: NeutralFormApi | undefined;
    const apiRef: { current: NeutralFormApi | null } = { current: null };
    const onSubmit = vi.fn(async () => ({ reference: "API-REF", message: "Saved by test" }));
    const events: Array<{ event: string; payload: unknown }> = [];
    const record = <K extends keyof NeutralFormApiEventMap>(event: K) => (payload: NeutralFormApiEventMap[K]): void => {
      events.push({ event, payload });
    };

    const rendered = render(
      <NeutralFormRenderer
        form={form}
        apiRef={apiRef}
        onReady={(bound) => {
          api = bound;
          bound.on("change", record("change"));
          bound.on("fieldChange", record("fieldChange"));
          bound.on("stageChange", record("stageChange"));
          bound.on("phaseChange", record("phaseChange"));
          bound.on("validation", record("validation"));
          bound.on("submit", record("submit"));
          bound.on("submitted", record("submitted"));
          bound.on("action", record("action"));
        }}
        onSubmit={onSubmit}
        engineOptions={{ functions: { shout: (args) => `${String(args[0]).toUpperCase()}!` } }}
      />,
    );

    expect(api).toBeDefined();
    expect(apiRef.current).toBe(api);
    const root = document.querySelector('[data-neutral-form-id="api-render-form"]') as NeutralFormElement;
    expect(root).not.toBeNull();
    expect(root.neutralFormApi).toBe(api);
    expect(getNeutralFormApi()).toBe(api);
    expect(getNeutralFormApi(root)).toBe(api);
    expect(getNeutralFormApi(document)).toBe(api);
    expect(getNeutralFormApi('[data-neutral-form-id="api-render-form"]')).toBe(api);
    expect(api!.phase).toBe("form");
    expect(api!.currentStageId).toBe("first");
    expect(api!.getStage()?.title).toBe("One");
    expect(api!.evaluateExpression("shout('hello')")).toBe("HELLO!");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("One");
    expect(screen.getByText("Step 1 of 2")).toBeInTheDocument();
    await waitFor(() => expect(events.some((entry) => entry.event === "stageChange")).toBe(true));

    // API writes update controlled inputs and emit change/fieldChange.
    act(() => {
      expect(api!.setFieldValue("name", "Ada")).toBe(true);
    });
    expect(screen.getByLabelText("Your name")).toHaveValue("Ada");
    expect(screen.getByLabelText("Computed")).toHaveValue("ADA");
    expect(events.some((entry) => entry.event === "change" && (entry.payload as { changed: string[] }).changed.includes("name"))).toBe(true);
    expect(events.some((entry) => entry.event === "fieldChange" && (entry.payload as { fieldKey: string }).fieldKey === "name")).toBe(true);

    // User input through the renderer also feeds API listeners and values.
    fireEvent.click(screen.getByLabelText("Show more"));
    expect(api!.getFieldValue("showMore")).toBe(true);
    expect(screen.getByLabelText("Details")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Details"), { target: { value: "More info" } });
    expect(api!.getFieldValue("details")).toBe("More info");
    expect(api!.isFieldVisible("details")).toBe(true);

    // State overrides update rendering (visibility and hints).
    act(() => {
      api!.hideField("details");
    });
    expect(screen.queryByLabelText("Details")).toBeNull();
    act(() => {
      api!.showField("details");
      api!.setFieldHint("name", "As shown on your ID");
    });
    expect(screen.getByLabelText("Details")).toBeInTheDocument();
    expect(screen.getByText("As shown on your ID")).toHaveClass("govuk-hint");
    act(() => {
      api!.setFieldRequired("name", false);
      api!.setFieldValue("name", "");
    });
    expect(api!.isFieldRequired("name")).toBe(false);
    act(() => {
      api!.setFieldRequired("name", true);
      api!.setFieldHint("name", undefined);
      api!.setFieldVisible("name", undefined);
      api!.setFieldRequired("name", undefined);
    });
    expect(api!.isFieldRequired("name")).toBe(true);
    expect(screen.queryByText("As shown on your ID")).toBeNull();

    // Script errors appear immediately and clear when removed.
    act(() => {
      expect(api!.setError("name", "Script says no", "custom")).toBe(true);
    });
    expect(screen.getAllByText("Script says no").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByLabelText("Your name")).toHaveClass("govuk-input--error");
    expect(screen.getByLabelText("Your name")).toHaveAttribute("aria-invalid", "true");
    expect(events.some((entry) => entry.event === "validation")).toBe(true);
    act(() => {
      api!.clearError("name", "custom");
    });
    expect(screen.queryByText("Script says no")).toBeNull();

    // Navigation through the API runs renderer validation and stage changes.
    act(() => {
      api!.next();
    });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("One");
    await waitFor(() => expect(screen.getAllByText("Enter Your name").length).toBeGreaterThanOrEqual(1));
    act(() => {
      api!.setFieldValue("name", "Ada");
      api!.clearErrors();
    });
    expect(screen.queryByRole("alert")).toBeNull();
    act(() => {
      api!.next();
    });
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Two"));
    expect(api!.currentStageId).toBe("second");
    expect(screen.getByText("Step 2 of 2")).toBeInTheDocument();
    expect(events.some((entry) => entry.event === "stageChange" && (entry.payload as { stageId: string }).stageId === "second")).toBe(true);

    expect(api!.goToStage("missing")).toBe(false);
    act(() => {
      expect(api!.goToStage("first")).toBe(true);
    });
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("One"));
    act(() => {
      api!.next();
    });
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Two"));
    act(() => {
      api!.previous();
    });
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("One"));

    // Button fields emit action events.
    await user.click(screen.getByRole("button", { name: "Run action" }));
    expect(events.some((entry) => entry.event === "action" && (entry.payload as { field: { key: string } }).field.key === "run")).toBe(true);

    // Submission runs through the host, updates phase/result and emits lifecycle events.
    await act(async () => {
      await api!.submit();
    });
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Application complete"));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(api!.phase).toBe("success");
    expect(api!.getResult()).toEqual({ reference: "API-REF", message: "Saved by test" });
    expect(events.some((entry) => entry.event === "phaseChange" && (entry.payload as { phase: string }).phase === "success")).toBe(true);
    expect(events.some((entry) => entry.event === "submit")).toBe(true);
    const submitted = events.find((entry) => entry.event === "submitted");
    expect(submitted).toBeDefined();
    expect((submitted!.payload as { payload: { values: Record<string, unknown> } }).payload.values).toMatchObject({ name: "Ada", details: "More info" });

    rendered.unmount();
    expect(apiRef.current).toBeNull();
    expect(getNeutralFormApi()).toBeUndefined();
  });

  it("supports the hidable chrome and a scripted next/previous on simple forms", async () => {
    const simple: NeutralForm = {
      format: "crownforms/neutral",
      version: "1.0",
      id: "simple-api",
      name: "simple-api",
      sections: [
        { id: "a", title: "First", fields: [{ key: "one", type: "text", label: "One" }] },
        { id: "b", title: "Second", fields: [{ key: "two", type: "text", label: "Two" }] },
      ],
    };
    const apiRef: { current: NeutralFormApi | null } = { current: null };
    const { unmount } = render(<NeutralFormRenderer form={simple} chrome={false} apiRef={apiRef} />);
    const api = apiRef.current!;
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("First");
    act(() => {
      api.next();
    });
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Second"));
    act(() => {
      api.previous();
    });
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("First"));
    unmount();
  });
});
