import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { AchieveField, AchieveForm, AchieveSection, FormTree } from "@crownforms/core";
import { AchieveForm as AchieveFormComponent } from "../src";

function field(type: string, dataName: string, props: Record<string, unknown> = {}): AchieveField {
  return { type, props: { dataName, label: dataName, ...props } } as AchieveField;
}

function section(name: string, fields: AchieveField[]): AchieveSection {
  return { name, props: {}, fields };
}

function tree(sections: AchieveSection[]): FormTree {
  const root: AchieveForm = {
    formName: "Select other",
    props: { id: "AF-Form-select-other" },
    sections,
  };
  return { root, subforms: {} };
}

describe("Achieve renderer select allowOther and disabled choices", () => {
  it("renders Other for a select and reveals a companion text input with accessible attributes", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn((_context: { values: Record<string, unknown> }) => ({ reference: "SEL-1" }));
    const formTree = tree([
      section("One", [
        field("select", "title", {
          label: "Title",
          allowOther: true,
          listOfValues: [
            { label: "Mr", value: "mr" },
            { label: "Dr", value: "dr", disabled: true },
          ],
        }),
        field("radio", "source", {
          label: "Source",
          listOfValues: [
            { label: "Search", value: "search" },
            { label: "Legacy", value: "legacy", disabled: true },
          ],
        }),
      ]),
    ]);
    render(<AchieveFormComponent tree={formTree} onSubmit={onSubmit} chrome={false} wizard={false} />);
    const select = await screen.findByLabelText("Title");
    expect(select).toHaveAttribute("aria-expanded", "false");
    expect(within(select).getByRole("option", { name: "Dr" })).toBeDisabled();
    expect(within(select).getByRole("option", { name: "Other" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Legacy" })).toBeDisabled();

    await user.selectOptions(select, "Other");
    const other = await screen.findByLabelText("Enter other details");
    expect(select).toHaveAttribute("aria-expanded", "true");
    const controls = select.getAttribute("aria-controls");
    expect(controls).toBeTruthy();
    expect(document.getElementById(controls!)).toContainElement(other);
    await user.type(other, "Mx");

    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const context = onSubmit.mock.calls[0]![0];
    expect(context.values.title).toBe("Other");
    expect(context.values.title__other).toBe("Mx");
  });
});
