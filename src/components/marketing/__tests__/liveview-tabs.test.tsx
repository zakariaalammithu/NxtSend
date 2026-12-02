// @vitest-environment jsdom

/**
 * LiveView tabs keyboard support (UI-10, ARIA tabs pattern).
 *
 *  - Roving tabindex: only the active tab is in the tab order.
 *  - Left/Right arrows move focus (wrapping) and select the tab
 *    (auto-activation); Home/End jump to the first/last tab.
 *  - Each tab has aria-controls pointing at the tabpanel, and the
 *    tabpanel is labelled by the active tab.
 */

import * as React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { LiveView } from "../LiveView";

(globalThis as { React?: typeof React }).React = React;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(cleanup);

function tabs(): HTMLElement[] {
  return screen.getAllByRole("tab");
}

describe("LiveView tabs keyboard support (UI-10)", () => {
  it("starts with roving tabindex: only the active tab is tabbable", () => {
    render(<LiveView />);
    const [inbox, leads, analytics] = tabs();
    expect(inbox.getAttribute("aria-selected")).toBe("true");
    expect(inbox.tabIndex).toBe(0);
    expect(leads.tabIndex).toBe(-1);
    expect(analytics.tabIndex).toBe(-1);
    expect(inbox.getAttribute("aria-controls")).toBe("liveview-panel");
    expect(screen.getByRole("tabpanel").getAttribute("id")).toBe("liveview-panel");
  });

  it("ArrowRight moves focus to the next tab and selects it (auto-activation)", () => {
    render(<LiveView />);
    const [inbox, leads] = tabs();
    inbox.focus();
    fireEvent.keyDown(inbox, { key: "ArrowRight" });
    expect(document.activeElement).toBe(leads);
    expect(leads.getAttribute("aria-selected")).toBe("true");
    expect(leads.tabIndex).toBe(0);
    expect(inbox.tabIndex).toBe(-1);
    // The panel follows the tab.
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(
      "liveview-tab-leads"
    );
    expect(
      screen.getByText("Every lead, organised and ready to work")
    ).toBeTruthy();
  });

  it("ArrowLeft wraps from the first tab to the last; Home/End jump", () => {
    render(<LiveView />);
    const [inbox, , analytics] = tabs();
    inbox.focus();
    fireEvent.keyDown(inbox, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(analytics);
    expect(analytics.getAttribute("aria-selected")).toBe("true");

    fireEvent.keyDown(analytics, { key: "Home" });
    expect(document.activeElement).toBe(inbox);
    expect(inbox.getAttribute("aria-selected")).toBe("true");

    fireEvent.keyDown(inbox, { key: "End" });
    expect(document.activeElement).toBe(analytics);
  });

  it("clicking a tab still selects it and updates the roving tabindex", () => {
    render(<LiveView />);
    const [, leads, analytics] = tabs();
    fireEvent.click(analytics);
    expect(analytics.getAttribute("aria-selected")).toBe("true");
    expect(analytics.tabIndex).toBe(0);
    expect(leads.tabIndex).toBe(-1);
  });
});
