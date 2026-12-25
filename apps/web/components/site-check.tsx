"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { fetchHealth, startExploration } from "../lib/api";
import { RUN_LOCALLY_URL, STATIC_DEMO } from "../lib/site";
import { normalizeWebsiteUrl } from "../lib/website-url";

/** The address box, with everything that starting a check needs. */
export function SiteCheckForm({ initialUrl = "", label }: { initialUrl?: string; label: string }): React.JSX.Element {
  const router = useRouter();
  const [url, setUrl] = useState(initialUrl);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [available, setAvailable] = useState(true);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { let live = true; void fetchHealth().then((health) => { if (live) setAvailable(health !== null); }); return () => { live = false; }; }, []);

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (starting) return;
    setError(null);
    try {
      const target = normalizeWebsiteUrl(url);
      setUrl(target);
      setStarting(true);
      router.push(`/explore/${encodeURIComponent(await startExploration(target))}`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The check could not start.");
      setStarting(false);
      field.current?.focus();
    }
  }

  return <form className="site-form" onSubmit={(event) => void submit(event)} noValidate aria-busy={starting}>
    <label htmlFor="site-url">{label}</label>
    <div className="site-field">
      <input ref={field} id="site-url" type="url" inputMode="url" autoComplete="url" autoCapitalize="none" spellCheck={false} required value={url} onChange={(event) => { setUrl(event.target.value); setError(null); }} aria-invalid={error !== null} aria-describedby={error !== null ? "site-error" : undefined} />
      <button type="submit" aria-disabled={starting}>{starting ? "Opening…" : "Check my website"}</button>
    </div>
    {error !== null && <p id="site-error" className="site-problem" role="alert">{error}</p>}
    {!available && <p className="site-problem" role="status">The check service does not answer right now. You can still <Link href="/console">watch the recorded repair</Link>.</p>}
  </form>;
}

/** The box where a visitor starts. The copy without a server says how to get one. */
export function SiteCheck({ title, text }: { title: string; text: string }): React.JSX.Element {
  return <section id="check-site" className="site-check-section" aria-labelledby="check-site-title">
    <h2 id="check-site-title">{title}</h2>
    <p>{STATIC_DEMO ? "Checking a site needs a real browser on a server, which this copy does not have. It takes a few minutes to start your own, and you do not have to install anything." : text}</p>
    {STATIC_DEMO ? <p><a href={RUN_LOCALLY_URL}>How to start it</a></p> : <SiteCheckForm label="Your website's address" />}
  </section>;
}
