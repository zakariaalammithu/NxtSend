// @vitest-environment jsdom

/**
 * Toast system tests (UI-26).
 *
 * A component inside <ToastProvider> fires a toast via useToast()
 * and it renders with role="status"; the module-level toast() works
 * too; the dismiss button removes it.
 */

import * as React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ToastProvider, toast, useToast } from "../Toast";

(globalThis as { React?: typeof React }).React = React;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(cleanup);

function FireButton({ message, kind }: { message: string; kind?: "success" | "error" | "info" }) {
  const { toast: showToast } = useToast();
  return (
    <button type="button" onClick={() => showToast(message, kind)}>
      Fire
    </button>
  );
}

describe("Toast system (UI-26)", () => {
  it("renders a toast fired through useToast with role=status", () => {
    render(
      <ToastProvider>
        <FireButton message="Campaign saved." kind="success" />
      </ToastProvider>
    );
    fireEvent.click(screen.getByText("Fire"));
    const toastEl = screen.getByRole("status");
    expect(toastEl.textContent).toContain("Campaign saved.");
    expect(screen.getByText("Campaign saved.")).toBeTruthy();
  });

  it("renders an error toast fired through the module-level toast()", () => {
    function ImperativeFire() {
      return (
        <button type="button" onClick={() => toast("Something went wrong.", "error")}>
          Fire
        </button>
      );
    }
    render(
      <ToastProvider>
        <ImperativeFire />
      </ToastProvider>
    );
    fireEvent.click(screen.getByText("Fire"));
    expect(screen.getByRole("status").textContent).toContain("Something went wrong.");
  });

  it("dismisses a toast via its dismiss button", () => {
    render(
      <ToastProvider>
        <FireButton message="Invite sent." kind="success" />
      </ToastProvider>
    );
    fireEvent.click(screen.getByText("Fire"));
    expect(screen.getByRole("status")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Dismiss notification"));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("useToast outside a provider throws a clear error", () => {
    function NoProvider() {
      useToast();
      return null;
    }
    expect(() => render(<NoProvider />)).toThrow(/inside <ToastProvider>/);
  });
});
