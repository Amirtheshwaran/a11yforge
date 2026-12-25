"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Problem } from "../../lib/problems";
import type { TourChapter, TourModel } from "../../lib/tour-model";
import type { TourMotion } from "./SpatialScene";
import { FixStatus } from "../scan/fix-status";
import { usePrefersReducedMotion } from "../scene/use-reduced-motion";
import { CaptureScene } from "./CaptureScene";
import { copyTransitionTiming } from "../../lib/tour-motion";

const Scene = dynamic(() => import("./SpatialScene").then((module) => module.SpatialScene), { ssr: false });

const NAMES: Record<TourChapter["kind"], string> = { overview: "Website", finding: "Problem", interaction: "Failure", source: "Code", repair: "Attempt 1", rejection: "Rejected", revision: "Attempt 2", verification: "Proof", summary: "All fixes" };

interface Props {
  model: TourModel;
  id?: string;
  /** Opens the fix for a problem without losing the place in the tour. */
  onShowFix?: (problem: Problem) => void;
  /** The list below the tour that has everything in it. */
  list?: { href: string; label: string };
}

/** What a problem is about is said on its stop. Its number is what ties it to the picture and the list. */
function StopButton({ item, current, onClick }: { item: TourChapter; current: boolean; onClick: () => void }): React.JSX.Element {
  const { problem } = item;
  return <button type="button" onClick={onClick} aria-current={current ? "step" : undefined} data-number={problem !== null} title={problem?.title} aria-label={problem === null ? undefined : `${problem.number}: ${problem.title}`}>{problem === null ? NAMES[item.kind] : problem.number}</button>;
}

/** One persistent renderer and one scroll timeline for both recorded and live evidence. */
export function SpatialTour({ model, id = "spatial-tour", onShowFix, list }: Props): React.JSX.Element {
  const root = useRef<HTMLElement>(null);
  const sticky = useRef<HTMLDivElement>(null);
  const chapterNav = useRef<HTMLElement>(null);
  const panels = useRef<(HTMLElement | null)[]>([]);
  const rail = useRef<HTMLProgressElement>(null);
  const motion = useRef<TourMotion>({ target: 0, current: 0, reduced: false, wake: null, present: null });
  const systemReduced = usePrefersReducedMotion();
  const [userReduced, setUserReduced] = useState(false);
  const reduced = systemReduced || userReduced;
  const [active, setActive] = useState(0);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [lightweight, setLightweight] = useState(false);
  const [sceneAttempt, setSceneAttempt] = useState(0);
  const hasCapture = model.chapters.some((item) => item.imageUrl !== null);
  const useCaptureScene = hasCapture && (failed || lightweight);
  const presented = hasCapture && (ready || useCaptureScene);
  const lastActive = useRef(0);
  const seek = useRef<((progress: number) => void) | null>(null);
  const onReady = useCallback(() => setReady(true), []);
  const onFail = useCallback(() => setFailed(true), []);
  const count = model.chapters.length;
  const chapter = model.chapters[active] ?? model.chapters[0];
  const goTo = useCallback((index: number, instant = false) => {
    const element = root.current;
    if (element === null) return;
    const rect = element.getBoundingClientRect();
    const distance = Math.max(1, rect.height - (sticky.current?.offsetHeight ?? window.innerHeight - 58));
    const bounded = Math.max(0, Math.min(count - 1, index));
    window.scrollTo({ top: window.scrollY + rect.top - 58 + distance * bounded / Math.max(1, count - 1), behavior: reduced || instant ? "instant" : "smooth" });
  }, [count, reduced]);
  const selectProblem = useCallback((problemId: string) => {
    const index = model.chapters.findIndex((item) => item.problem?.id === problemId);
    if (index >= 0) goTo(index);
  }, [model, goTo]);

  useEffect(() => { motion.current.reduced = reduced; motion.current.wake?.(); }, [reduced]);
  useEffect(() => {
    let live = true;
    let timeline: ReturnType<typeof import("animejs")["createTimeline"]> | null = null;
    if (!reduced) void import("animejs").then(({ createTimeline }) => {
      if (!live) return;
      timeline = createTimeline({ autoplay: false });
      panels.current.forEach((panel, index) => {
        if (panel === null) return;
        const children = Array.from(panel.querySelectorAll<HTMLElement>("[data-tour-copy]"));
        children.forEach((child, order) => {
          const timing = copyTransitionTiming(index, order);
          if (index > 0) timeline?.add(child, { opacity: [0, 1], y: [12, 0], duration: timing.duration, ease: "outCubic" }, timing.enterAt);
          if (index < count - 1) timeline?.add(child, { opacity: [1, 0], y: [0, -10], duration: timing.duration, ease: "inOutQuad" }, timing.exitAt);
        });
      });
      seek.current = (progress) => timeline?.seek(progress * 1000);
      seek.current(motion.current.current);
    });
    const present = (progress: number): void => {
      seek.current?.(progress);
      root.current?.style.setProperty("--tour-inspection", String(Math.min(1, Math.max(0, progress))));
      if (rail.current !== null) rail.current.value = progress / Math.max(count - 1, 1);
      const index = Math.min(count - 1, Math.max(0, Math.round(progress)));
      if (index !== lastActive.current) { lastActive.current = index; setActive(index); }
    };
    motion.current.present = present;
    return () => { live = false; timeline?.revert(); seek.current = null; motion.current.present = null; };
  }, [model, count, reduced]);

  useEffect(() => {
    let raf = 0;
    const measure = (): void => {
      raf = 0;
      const rect = root.current?.getBoundingClientRect();
      if (rect === undefined) return;
      const distance = Math.max(1, rect.height - (sticky.current?.offsetHeight ?? window.innerHeight - 58));
      const progress = Math.max(0, Math.min(1, (58 - rect.top) / distance)) * Math.max(count - 1, 1);
      motion.current.target = progress;
      if (!presented) { motion.current.current = progress; motion.current.present?.(progress); }
      motion.current.wake?.();
    };
    const schedule = (): void => { if (raf === 0) raf = requestAnimationFrame(measure); };
    const resized = (): void => {
      const rect = root.current?.getBoundingClientRect();
      const height = sticky.current?.offsetHeight ?? window.innerHeight - 58;
      if (rect !== undefined && rect.top <= 58 && rect.bottom >= height + 58) {
        const distance = Math.max(1, rect.height - height);
        window.scrollTo({ top: window.scrollY + rect.top - 58 + distance * motion.current.target / Math.max(1, count - 1), behavior: "instant" });
      }
      schedule();
    };
    window.addEventListener("scroll", schedule, { passive: true }); window.addEventListener("resize", resized);
    const resize = new ResizeObserver(schedule); if (root.current !== null) resize.observe(root.current);
    measure();
    return () => { cancelAnimationFrame(raf); resize.disconnect(); window.removeEventListener("scroll", schedule); window.removeEventListener("resize", resized); };
  }, [count, presented]);

  useEffect(() => {
    const nav = chapterNav.current;
    const button = nav?.querySelector<HTMLButtonElement>('[aria-current="step"]');
    if (nav !== null && button != null) nav.scrollTo({ left: button.offsetLeft - nav.offsetLeft - nav.clientWidth / 2 + button.offsetWidth / 2, behavior: reduced ? "instant" : "smooth" });
    panels.current[active]?.scrollTo({ top: 0, behavior: "instant" });
  }, [active, reduced]);

  if (chapter === undefined) return <p>There is nothing to show for this scan.</p>;
  return <section ref={root} id={id} className="spatial-tour" aria-label={model.label} style={{ "--tour-chapters": count } as React.CSSProperties} data-ready={presented} data-renderer={useCaptureScene ? "css" : hasCapture ? "webgl" : "missing"} data-reduced={reduced}>
    <a className="skip-link" href={list?.href ?? `#${id}-end`}>{list === undefined ? "Skip the 3D view" : `Skip the 3D view: ${list.label.toLowerCase()}`}</a>
    <div ref={sticky} className="tour-sticky">
      <div className="tour-topline">
        <p><strong>{model.label}</strong> <span>{model.note}</span></p>
        <div className="tour-view-controls">
          {hasCapture && <button type="button" aria-pressed={useCaptureScene} onClick={() => { if (useCaptureScene) { setFailed(false); setReady(false); setLightweight(false); setSceneAttempt((value) => value + 1); } else setLightweight(true); }}>Simple view</button>}
          <button type="button" disabled={systemReduced} aria-pressed={reduced} onClick={() => setUserReduced((value) => !value)}>Less motion</button>
        </div>
      </div>
      <div className="tour-stage" role="group" aria-label="The checked page in 3D">
        {!presented && <div className="tour-capture-fallback">
          {chapter.imageUrl !== null ? <img src={chapter.imageUrl} alt="The page as the browser saw it" /> : <p>There is no picture of this page.</p>}
          {hasCapture ? <span role="status">Preparing the 3D view…</span> : <Link href="/#check-site">Check another website</Link>}
        </div>}
        {useCaptureScene && <CaptureScene model={model} motion={motion} />}
        {hasCapture && !failed && !lightweight && <div className="tour-webgl" aria-hidden="true"><Scene key={sceneAttempt} model={model} motion={motion} onReady={onReady} onFail={onFail} onSelect={selectProblem} /></div>}
      </div>
      <div className="tour-copy-scrim" aria-hidden="true" />
      {model.chapters.map((item, index) => {
        const { problem } = item;
        return <article key={item.id} ref={(element) => { panels.current[index] = element; }} className={`tour-copy tour-copy-${item.kind}`} data-active={active === index} aria-hidden={active !== index} inert={active !== index}>
          {item.eyebrow !== "" && <p data-tour-copy className="tour-eyebrow">{item.eyebrow}</p>}
          {index === 0 ? <h1 id={`${id}-title`} tabIndex={-1} data-tour-copy>{item.title}</h1> : <h2 data-tour-copy>{item.title}</h2>}
          <p data-tour-copy className="tour-description">{item.body}</p>
          {item.facts.length > 0 && <ul data-tour-copy className="tour-facts">{item.facts.map((fact, fi) => <li key={`${fi}:${fact}`}>{fact}</li>)}</ul>}
          {item.focusSteps.length > 0 && <ol data-tour-copy className="tour-focus-order" aria-label="Where focus went">{item.focusSteps.map((step, si) => <li key={si} data-failed={step.failed}><span>{si + 1}</span>{step.label}{step.failed && <strong>{problem?.kind === "keyboard-trap" ? "Stuck" : "Escaped"}</strong>}</li>)}</ol>}
          {problem !== null && <p data-tour-copy className="tour-status"><FixStatus problem={problem} /></p>}
          {problem !== null && onShowFix !== undefined && <div data-tour-copy className="tour-actions"><button type="button" className="solid-button" onClick={() => onShowFix(problem)}>How do I fix this?</button></div>}
          {(index === 0 || item.kind === "summary") && list !== undefined && <div data-tour-copy className="tour-actions">
            <a className="solid-button" href={list.href}>{list.label}</a>
            {index === 0 && count > 1 && <button type="button" className="quiet-button" onClick={() => goTo(1)}>Walk through them <span aria-hidden="true">↓</span></button>}
          </div>}
          {index === 0 && list === undefined && <div data-tour-copy className="tour-actions"><button type="button" className="solid-button" onClick={() => goTo(1)}>Follow the repair <span aria-hidden="true">↓</span></button></div>}
        </article>;
      })}
      {count > 1 && <div className="tour-bottom">
        <progress ref={rail} max={1} value={0} aria-label="How far through" />
        <button type="button" disabled={active === 0} onClick={() => goTo(active - 1)}><span aria-hidden="true">← </span>Previous</button>
        <span className="tour-position">{active + 1} of {count}</span>
        <nav ref={chapterNav} className="tour-chapter-nav" aria-label="Stops">{model.chapters.map((item, index) => <StopButton key={item.id} item={item} current={active === index} onClick={() => goTo(index)} />)}</nav>
        <button type="button" disabled={active === count - 1} onClick={() => goTo(active + 1)}>Next<span aria-hidden="true"> →</span></button>
      </div>}
    </div>
    <div id={`${id}-end`} className="tour-end" />
  </section>;
}
