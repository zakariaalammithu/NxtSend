/**
 * Global toast system (UI-26).
 *
 * <ToastProvider> wraps the app in the root layout; any client
 * component calls useToast().toast(message, kind) for success/error
 * feedback on mutations (save / delete / checkout / invite). The
 * module-level toast() is the same dispatcher for code without a
 * component (route handlers' client callers still prefer the hook).
 * Toasts render in a fixed stack with role="status" + aria-live so
 * screen readers announce them, and auto-dismiss after 5s (with a
 * manual dismiss button).
 */
"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

export type ToastKind = "success" | "error" | "info";

export interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

interface ToastContextValue {
  toast: (message: string, kind?: ToastKind) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

/** Module-level dispatcher, wired by the provider (for non-component callers). */
let externalToast: ToastContextValue["toast"] | null = null;

export function toast(message: string, kind: ToastKind = "info"): void {
  externalToast?.(message, kind);
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used inside <ToastProvider>");
  return ctx;
}

const KIND_STYLES: Record<ToastKind, string> = {
  success: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
  error: "border-rose-500/40 bg-rose-500/15 text-rose-300",
  info: "border-white/15 bg-black-800 text-white",
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const idRef = useRef(0);

  const showToast = useCallback((message: string, kind: ToastKind = "info") => {
    const id = ++idRef.current;
    setToasts((prev) => [...prev, { id, kind, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5000);
  }, []);

  useEffect(() => {
    externalToast = showToast;
    return () => {
      externalToast = null;
    };
  }, [showToast]);

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  return (
    <ToastContext.Provider value={{ toast: showToast }}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2"
      >
        {toasts.map((t) => (
          <div
            key={t.id}
            role="status"
            className={`pointer-events-auto flex items-start justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-13 shadow-2xl ${KIND_STYLES[t.kind]}`}
          >
            <span className="leading-relaxed">{t.message}</span>
            <button
              type="button"
              onClick={() => dismiss(t.id)}
              aria-label="Dismiss notification"
              className="shrink-0 rounded px-1 text-16 leading-none opacity-70 hover:opacity-100"
            >
              ×
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
