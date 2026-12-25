import type { Page } from "playwright";
import type { Announcement, FixEdit } from "@a11yforge/shared";

/** Reads what screen readers are told, from the browser's own accessibility tree. */

export type Announcements = ReadonlyMap<number, Announcement>;

export async function announcementsOf(page: Page, ids: number[]): Promise<Announcements> {
  const heard = new Map<number, Announcement>();
  if (ids.length === 0) return heard;
  const session = await page.context().newCDPSession(page);
  try {
    await session.send("Accessibility.enable");
    for (const id of ids) {
      const { result } = await session.send("Runtime.evaluate", { expression: `window.__a11yforge.byId(${id})` });
      if (result.objectId === undefined) continue;
      const { nodes: [node] } = await session.send("Accessibility.getPartialAXTree", { objectId: result.objectId, fetchRelatives: false });
      if (node === undefined) continue;
      heard.set(id, node.ignored ? { role: "", name: "" } : { role: String(node.role?.value ?? ""), name: String(node.name?.value ?? "").trim() });
    }
  } finally {
    await session.detach().catch(() => undefined);
  }
  return heard;
}

/** Adds the difference to the edit that carries the new words. */
export function withAnnouncement(edits: Omit<FixEdit, "heard">[], before: Announcement | undefined, after: Announcement | undefined): FixEdit[] {
  const differs = before !== undefined && after !== undefined && (before.name !== after.name || before.role !== after.role);
  return edits.map((edit) => ({ ...edit, heard: differs && edit.words !== null ? { before, after } : null }));
}
