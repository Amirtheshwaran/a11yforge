"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Without HTTPS a browser has no clipboard API, but it still copies a selection.
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    (document.activeElement?.closest("dialog") ?? document.body).append(area);
    const before = document.activeElement;
    area.select();
    const copied = document.execCommand("copy");
    area.remove();
    if (before instanceof HTMLElement) before.focus();
    return copied;
  }
}

export function CopyButton({ text, label, className = "quiet-button" }: { text: string | (() => string); label: string; className?: string }): React.JSX.Element {
  const [result, setResult] = useState<"copied" | "failed" | null>(null);
  useEffect(() => {
    if (result === null) return;
    const timer = window.setTimeout(() => setResult(null), 2500);
    return () => window.clearTimeout(timer);
  }, [result]);
  const Icon = result === "copied" ? Check : Copy;
  return <>
    <button type="button" className={className} onClick={() => void copy(typeof text === "string" ? text : text()).then((copied) => setResult(copied ? "copied" : "failed"))}>
      <Icon aria-hidden="true" />{result === "copied" ? "Copied" : result === "failed" ? "Could not copy" : label}
    </button>
    <span className="sr-only" role="status">{result === "copied" ? "Copied." : result === "failed" ? "Could not copy." : ""}</span>
  </>;
}
