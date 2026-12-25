import type { Metadata } from "next";
import { ScanPage } from "../../../components/scan/scan-page";

export const metadata: Metadata = { title: "Website check | A11yForge" };

export default async function Page({ params }: { params: Promise<{ runId: string }> }): Promise<React.JSX.Element> {
  const { runId } = await params;
  return <ScanPage runId={runId} />;
}
