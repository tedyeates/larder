"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

interface ToastOptions {
  readonly message: string;
  /** Shown as an Undo button when present. */
  readonly undo?: () => Promise<void> | void;
}

interface Toast extends ToastOptions {
  readonly id: number;
}

const ToastContext = createContext<{ showToast: (options: ToastOptions) => void } | null>(null);

export function useToast() {
  const context = useContext(ToastContext);
  if (context === null) throw new Error("useToast must be used inside ToastProvider");
  return context;
}

/**
 * One toast at a time, above the bottom nav. Stock adds use it to offer a
 * one-tap undo; other feedback stays inline where it belongs.
 */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toast, setToast] = useState<Toast | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const dismiss = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    setToast(null);
  }, []);

  const showToast = useCallback((options: ToastOptions) => {
    if (timer.current !== null) clearTimeout(timer.current);
    setToast({ ...options, id: Date.now() });
    timer.current = setTimeout(() => setToast(null), 6_000);
  }, []);

  useEffect(() => {
    return () => {
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, []);

  const value = useMemo(() => ({ showToast }), [showToast]);

  async function undo() {
    const action = toast?.undo;
    if (action === undefined) return;
    try {
      await action();
    } finally {
      dismiss();
    }
  }

  return (
    <ToastContext.Provider value={value}>
      {children}
      {toast !== null && (
        <div
          className="fixed inset-x-0 bottom-20 z-[60] flex justify-center px-4"
          role="status"
          aria-live="polite"
        >
          <div className="flex max-w-md items-center gap-3 rounded-xl bg-neutral-900 px-4 py-3 text-sm text-white shadow-lg dark:bg-white dark:text-neutral-900">
            <span className="min-w-0 flex-1">{toast.message}</span>
            {toast.undo !== undefined && (
              <button
                type="button"
                onClick={undo}
                className="shrink-0 font-medium underline underline-offset-4"
              >
                Undo
              </button>
            )}
          </div>
        </div>
      )}
    </ToastContext.Provider>
  );
}
