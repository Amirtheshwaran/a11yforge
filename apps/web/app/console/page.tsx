import type { Metadata } from "next";
import { Suspense } from "react";
import { RepairPage } from "../../components/repair/repair-page";

export const metadata: Metadata = {
  title: "AI repair | A11yForge",
  description: "The record of an AI model repairing a shop that is broken on purpose: what the browser saw, what the model answered, and what the checks said.",
};

export default function Page(): React.JSX.Element {
  return <Suspense fallback={<main className="notice"><h1>AI repair</h1><p>Loading the record…</p></main>}><RepairPage /></Suspense>;
}
