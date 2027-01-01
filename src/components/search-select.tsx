"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface SearchSelectOption {
  readonly id: string;
  readonly label: string;
  readonly meta?: string;
  readonly keywords?: readonly string[];
}

type MenuAnchor = {
  left: number;
  top: number;
  width: number;
  above: boolean;
};

function anchorFor(element: HTMLElement): MenuAnchor {
  const rect = element.getBoundingClientRect();
  const viewport = window.visualViewport;
  const viewportLeft = viewport?.offsetLeft ?? 0;
  const viewportTop = viewport?.offsetTop ?? 0;
  const viewportWidth = viewport?.width ?? window.innerWidth;
  const viewportHeight = viewport?.height ?? window.innerHeight;
  const margin = 8;

  const width = Math.min(rect.width, viewportWidth - margin * 2);
  const spaceBelow = viewportTop + viewportHeight - rect.bottom - margin;
  const spaceAbove = rect.top - viewportTop - margin;
  const above = spaceBelow < 220 && spaceAbove > spaceBelow;
  const left = Math.min(
    Math.max(rect.left, viewportLeft + margin),
    viewportLeft + viewportWidth - width - margin,
  );

  return {
    left: left + window.scrollX,
    top: (above ? rect.top - margin : rect.bottom + margin) + window.scrollY,
    width,
    above,
  };
}

function sameAnchor(a: MenuAnchor, b: MenuAnchor): boolean {
  return (
    a.above === b.above &&
    Math.abs(a.left - b.left) < 0.5 &&
    Math.abs(a.top - b.top) < 0.5 &&
    Math.abs(a.width - b.width) < 0.5
  );
}

/**
 * Searchable select for a fixed list of options. The menu is portalled to the
 * body so a scrolling sheet cannot clip it. An optional clear option gives the
 * caller a way back to "no choice" without an extra control.
 */
export function SearchSelect({
  options,
  value,
  onChange,
  placeholder = "Search",
  clearLabel,
  disabled,
  ariaLabel,
}: {
  options: readonly SearchSelectOption[];
  value: string;
  onChange: (id: string) => void;
  placeholder?: string;
  clearLabel?: string;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  const selected = options.find((option) => option.id === value);
  const selectedLabel = selected?.label ?? "";
  const [query, setQuery] = useState(selectedLabel);
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const anchorRef = useRef<MenuAnchor | null>(null);

  useEffect(() => {
    if (!open) setQuery(selectedLabel);
  }, [open, selectedLabel]);

  function show() {
    const element = inputRef.current;
    if (element) {
      const next = anchorFor(element);
      anchorRef.current = next;
      setAnchor(next);
    }
    setOpen(true);
  }

  function close() {
    setOpen(false);
    setQuery(selectedLabel);
  }

  useEffect(() => {
    if (!open) return;

    function onPointerDown(event: PointerEvent) {
      const node = event.target as Node | null;
      if (!node) return;
      if (containerRef.current?.contains(node)) return;
      if (panelRef.current?.contains(node)) return;
      setOpen(false);
      setQuery(selectedLabel);
    }

    function onResize() {
      setOpen(false);
      setQuery(selectedLabel);
    }

    let frame = 0;
    let previous = anchorRef.current;
    function track() {
      const element = inputRef.current;
      if (element) {
        const next = anchorFor(element);
        if (previous === null || !sameAnchor(previous, next)) {
          previous = next;
          anchorRef.current = next;
          setAnchor(next);
        }
      }
      frame = requestAnimationFrame(track);
    }
    frame = requestAnimationFrame(track);

    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("resize", onResize);
    };
  }, [open, selectedLabel]);

  const needle = query.trim().toLowerCase();
  const matches =
    needle === ""
      ? options
      : options.filter(
          (option) =>
            option.label.toLowerCase().includes(needle) ||
            (option.keywords ?? []).some((keyword) => keyword.toLowerCase().includes(needle)),
        );
  const showClear =
    clearLabel !== undefined && (needle === "" || clearLabel.toLowerCase().includes(needle));

  function choose(id: string) {
    onChange(id);
    setOpen(false);
    setQuery(options.find((option) => option.id === id)?.label ?? "");
  }

  return (
    <div ref={containerRef} className="relative">
      <input
        ref={inputRef}
        value={query}
        disabled={disabled}
        onChange={(event) => {
          setQuery(event.target.value);
          if (!open) show();
        }}
        onFocus={(event) => {
          show();
          event.currentTarget.select();
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && open) {
            event.preventDefault();
            if (needle !== "" && matches[0]) choose(matches[0].id);
          }
          if (event.key === "Escape") close();
        }}
        placeholder={placeholder}
        aria-label={ariaLabel ?? placeholder}
        role="combobox"
        aria-expanded={open}
        autoComplete="off"
        className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-900"
      />

      {open &&
        anchor !== null &&
        createPortal(
          <div
            ref={panelRef}
            data-floating-menu=""
            style={{
              position: "absolute",
              left: anchor.left,
              top: anchor.top,
              width: anchor.width,
              zIndex: 60,
              ...(anchor.above ? { transform: "translateY(-100%)" } : null),
            }}
            className="overflow-hidden rounded-lg border border-neutral-200 bg-white shadow-xl dark:border-neutral-700 dark:bg-neutral-950"
          >
            <ul className="max-h-56 overflow-y-auto">
              {showClear && clearLabel !== undefined && (
                <li>
                  <button
                    type="button"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => choose("")}
                    className={`block w-full border-b border-neutral-200 px-3 py-2 text-left text-sm text-neutral-500 hover:bg-neutral-100 dark:border-neutral-800 dark:hover:bg-neutral-900 ${
                      value === "" ? "font-medium" : ""
                    }`}
                  >
                    {clearLabel}
                  </button>
                </li>
              )}
              {matches.map((option) => (
                <li key={option.id}>
                  <button
                    type="button"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => choose(option.id)}
                    className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-neutral-100 dark:hover:bg-neutral-900 ${
                      option.id === value ? "font-medium" : ""
                    }`}
                  >
                    <span className="truncate">{option.label}</span>
                    {option.meta !== undefined && (
                      <span className="shrink-0 text-xs text-neutral-400">{option.meta}</span>
                    )}
                  </button>
                </li>
              ))}
            </ul>

            {matches.length === 0 && !showClear && (
              <p className="px-3 py-2 text-sm text-neutral-500">No match.</p>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
