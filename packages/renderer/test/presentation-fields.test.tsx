import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FormDefinition } from "@crownforms/core";
import { FormRenderer } from "../src";

const originalGeolocation = navigator.geolocation;

afterEach(() => {
  Object.defineProperty(navigator, "geolocation", { configurable: true, value: originalGeolocation });
});

function presentationForm(): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "presentation-fields",
    name: "presentation-fields",
    title: "Presentation fields",
    sections: [
      {
        id: "details",
        title: "Details",
        fields: [
          {
            key: "location",
            type: "map",
            label: "Location",
            map: { center: { lat: 53, lng: -2 }, zoom: 12, height: 300, step: 0.001, geocodeLabel: "Search for a postcode" },
          },
          {
            key: "comments",
            type: "richText",
            label: "Your comments",
            richText: { editor: "wysiwyg", toolbar: ["bold", "bulletList"], maxLength: 80 },
          },
          { key: "plain", type: "richText", label: "Plain comments" },
        ],
      },
    ],
  };
}

function mockRect(element: Element, width = 100, height = 100): void {
  Object.defineProperty(element, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ left: 0, top: 0, right: width, bottom: height, width, height, x: 0, y: 0, toJSON: () => ({}) }),
  });
}

describe("native accessible map and WYSIWYG rich-text fields", () => {
  it("supports keyboard, pointer, geolocation and geocoding fallbacks on the native map field", async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, "geolocation", { configurable: true, value: undefined });
    const geocode = vi.fn(async (query: string) =>
      query.toLowerCase().includes("sw1a") ? [{ lat: 52.1, lng: -1.2, label: "Sample place" }] : [],
    );
    const { rerender } = render(
      <FormRenderer form={presentationForm()} chrome={false} geocode={null} />,
    );
    const map = screen.getByRole("application", { name: /Interactive map for Location/i });
    const coordinates = screen.getByLabelText("Latitude, longitude") as HTMLInputElement;
    expect(coordinates.placeholder).toBe("latitude, longitude");
    expect(screen.getByText("Enter coordinates as latitude, longitude (for example 53.0, -2.0).")).toBeInTheDocument();
    expect(screen.getByText(/Click the map or use the arrow keys/i)).toBeInTheDocument();

    // Keyboard movement updates the coordinate value (and reflects in the readout).
    fireEvent.keyDown(map, { key: "ArrowUp" });
    expect(coordinates.value).toBe("53.001, -2");
    fireEvent.keyDown(map, { key: "ArrowRight" });
    expect(coordinates.value).toBe("53.001, -1.999");
    fireEvent.keyDown(map, { key: "ArrowUp", shiftKey: true });
    expect(coordinates.value).toBe("53.011, -1.999");

    // Pointer placement maps the clicked viewport position to coordinates.
    mockRect(map);
    fireEvent.pointerDown(map, { clientX: 50, clientY: 50 });
    expect(coordinates.value).toBe("53, -2");
    expect(screen.getByRole("status")).toHaveTextContent("Location set to 53, -2.");

    // Geolocation unavailable: accessible fallback message, coordinates remain editable.
    await user.click(screen.getByRole("button", { name: "Use my location" }));
    expect(screen.getByRole("status")).toHaveTextContent(
      "Location is unavailable in this browser. Enter coordinates or search for an address.",
    );
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition: (success: PositionCallback) =>
          success({ coords: { latitude: 51.5, longitude: -0.1 } } as GeolocationPosition),
      },
    });
    await user.click(screen.getByRole("button", { name: "Use my location" }));
    expect(coordinates.value).toBe("51.5, -0.1");
    expect(screen.getByRole("status")).toHaveTextContent("Location set to 51.5, -0.1.");

    // Missing geocode adapter falls back to manual coordinates.
    const search = screen.getByLabelText("Search for a postcode");
    await user.type(search, "SW1A 1AA");
    await user.click(screen.getByRole("button", { name: "Find location" }));
    expect(screen.getByRole("status")).toHaveTextContent(
      "Address search is unavailable. Enter coordinates or use the map.",
    );

    // Host geocode adapter resolves an address and updates the marker coordinates.
    rerender(<FormRenderer form={presentationForm()} chrome={false} geocode={geocode} />);
    await user.click(screen.getByRole("button", { name: "Find location" }));
    await waitFor(() => expect(coordinates.value).toBe("52.1, -1.2"));
    expect(geocode).toHaveBeenCalledWith("SW1A 1AA");
    expect(screen.getByRole("status")).toHaveTextContent("Location set from address search: Sample place.");

    // Rejected adapter and empty results both fall back gracefully.
    rerender(
      <FormRenderer
        form={presentationForm()}
        chrome={false}
        geocode={async () => {
          throw new Error("offline");
        }}
      />,
    );
    await user.clear(search);
    await user.type(search, "somewhere");
    await user.click(screen.getByRole("button", { name: "Find location" }));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "Address search is unavailable. Enter coordinates or use the map.",
      ),
    );
    // Manual coordinate entry remains available at all times.
    fireEvent.change(coordinates, { target: { value: "50.5, -3.5" } });
    expect(coordinates.value).toBe("50.5, -3.5");
  });

  it("renders a sanitised WYSIWYG rich-text editor with toolbar and preview while keeping plain textarea mode", async () => {
    const user = userEvent.setup();
    render(
      <FormRenderer
        form={presentationForm()}
        chrome={false}
        engineOptions={{ initialValues: { comments: "<p>Hello <strong>world</strong><script>window.evil=1</script></p>" } }}
      />,
    );
    const toolbar = screen.getByRole("toolbar", { name: "Rich text formatting" });
    expect(toolbar).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Bold" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Bullet list" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Italic" })).not.toBeInTheDocument();
    expect(screen.getByText("Maximum 80 characters.")).toBeInTheDocument();

    const editor = screen.getByRole("textbox", { name: "Your comments" });
    expect(editor.getAttribute("contenteditable")).toBe("true");
    expect(editor.innerHTML).toContain("<strong>world</strong>");
    expect(editor.innerHTML).not.toContain("script");
    const preview = screen.getByLabelText("Your comments preview");
    expect(preview.innerHTML).toContain("<strong>world</strong>");
    expect(preview.innerHTML).not.toContain("script");

    // Toolbar buttons do not throw when execCommand is unavailable and keep the editor usable.
    await user.click(screen.getByRole("button", { name: "Bold" }));
    expect(editor).toBeInTheDocument();

    // Input updates the sanitised value and preview; injected scripts/styles are stripped.
    editor.innerHTML = '<p>Changed <em>text</em><script>bad()</script><img src="x" onerror="evil()"></p>';
    fireEvent.input(editor);
    await waitFor(() => expect(preview.innerHTML).toContain("Changed"));
    expect(preview.innerHTML).toContain("<em>text</em>");
    expect(preview.innerHTML).not.toContain("script");
    expect(preview.innerHTML).not.toContain("onerror");

    // Max length blocks oversized input and marks the field as over the limit.
    editor.innerHTML = "<p>" + "x".repeat(100) + "</p>";
    fireEvent.focus(editor);
    fireEvent.input(editor);
    expect(screen.getByText(/You can enter up to 80 characters/)).toBeInTheDocument();

    // Plain rich-text mode remains a normal labelled textarea.
    const plain = screen.getByLabelText("Plain comments");
    expect(plain.tagName).toBe("TEXTAREA");
    await user.type(plain, "Plain notes");
    expect((plain as HTMLTextAreaElement).value).toBe("Plain notes");
  });

  it("renders read-only WYSIWYG fields without editable content or active toolbar buttons", () => {
    const form = presentationForm();
    form.sections[0]!.fields[1]!.readOnly = true;
    render(<FormRenderer form={form} chrome={false} engineOptions={{ initialValues: { comments: "<p>Read only</p>" } }} />);
    const editor = screen.getByRole("textbox", { name: "Your comments" });
    expect(editor.getAttribute("contenteditable")).toBe("false");
    expect(editor.getAttribute("aria-readonly")).toBe("true");
    expect(screen.getByRole("button", { name: "Bold" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Bullet list" })).toBeDisabled();
  });
});
