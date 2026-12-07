import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithI18n } from "../test/i18n";
import { DateOnlyPicker } from "./date-only-picker";

describe("debug time-frozen", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 5, 12));
  });
  afterEach(() => vi.useRealTimers());

  it("selects a calendar day after loading and closes the picker", async () => {
    const onChange = vi.fn();
    renderWithI18n(<DateOnlyPicker value="2026-11-05" onChange={onChange} icon={<span />} placeholder="Start date" emptyLabel="No date" defaultOpen />);
    await act(() => vi.dynamicImportSettled());
    await screen.findByRole("grid");
    const target = new Date(2026, 10, 6);
    const btn = document.querySelector(`button[data-day="${target.toLocaleDateString()}"]`);
    console.log("FOUND", !!btn);
    if (btn) fireEvent.click(btn);
    await waitFor(() => expect(onChange).toHaveBeenCalledWith("2026-11-06"));
  });
});
