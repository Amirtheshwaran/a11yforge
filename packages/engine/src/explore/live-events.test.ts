import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ExplorationRun } from "@a11yforge/shared";
import type { RunExplorationOptions } from "./orchestrator.js";
import { openTestSite, pageOf, type TestSite } from "./test-support.js";

type LiveEvent = Parameters<NonNullable<RunExplorationOptions["emit"]>>[0];

const SHOP = pageOf(`
  <a href="/about">About us</a>
  <button id="open" onclick="document.getElementById('box').hidden = false; document.getElementById('box').querySelector('button').focus()">Sign up</button>
  <div id="box" role="dialog" aria-modal="true" aria-label="News" hidden><button onclick="document.getElementById('box').hidden = true">Close</button></div>
  <p style="color: #bbb">Hard to read</p>`);
const ABOUT = pageOf('<a href="/">Home</a><p>Made by two people.</p>');

describe("what a visitor can follow while a scan runs", () => {
  let site: TestSite;
  let run: ExplorationRun;
  const events: LiveEvent[] = [];
  const savedInTime: boolean[] = [];
  before(async () => {
    site = await openTestSite({ "/": SHOP, "/about": ABOUT });
    run = await site.scan("/", { maxPages: 2 }, (event) => {
      events.push(event);
      if (event.screenshot !== null) savedInTime.push(existsSync(join(site.runsDir, "root", event.screenshot)));
    });
  });
  after(() => site.close());

  const said = (pattern: RegExp): LiveEvent | undefined => events.find((event) => pattern.test(event.message));

  it("announces every picture once it can be opened", () => {
    assert.ok(savedInTime.length > 0 && savedInTime.every(Boolean));
    const announced = events.map((event) => event.screenshot);
    for (const name of run.screenshots) assert.equal(announced.filter((other) => other === name).length, 1, name);
    const fix = run.findings.find((finding) => finding.problem === "color-contrast")?.fix;
    assert.ok(fix?.images != null && announced.includes(fix.images.after));
  });

  it("tells what is pressed, what happens, and what is found", () => {
    assert.equal(said(/^Pressed Tab: focus moved to link "About us"\.$/)?.step, true);
    assert.equal(said(/^Pressed Enter on button "Sign up", and the "News" dialog opened\.$/)?.step, true);
    assert.equal(said(/^Keyboard focus can leave an open dialog\.$/)?.stage, "interacting");
    assert.equal(said(/^Works: Use a slightly darker text color\.$/)?.stage, "fixing");
    assert.equal(said(/^Works: Keep focus inside the dialog while it is open\.$/)?.stage, "fixing");
  });

  it("keeps small steps apart from the messages worth reading aloud", () => {
    const aloud = events.filter((event) => !event.step).map((event) => event.message);
    assert.ok(aloud.includes("Pressing Tab through the page to see where keyboard focus goes."));
    assert.ok(aloud.length < 30, aloud.join("\n"));
  });

  it("says which page each event is about, and when each stage of it has ended", () => {
    assert.deepEqual([...new Set(events.map((event) => event.page))], [0, 1, 2]);
    for (const page of [1, 2]) {
      for (const stage of ["scanning", "interacting"] as const) {
        const own = events.filter((event) => event.page === page && event.stage === stage);
        assert.equal(own[0]?.status, "running", `${stage} on page ${page}`);
        assert.equal(own.at(-1)?.status, "passed", `${stage} on page ${page}`);
        assert.equal(own.filter((event) => event.status === "passed").length, 1, `${stage} on page ${page}`);
      }
    }
    assert.deepEqual(events.filter((event) => event.stage === "fixing").map((event) => event.page).filter((page) => page !== 1), [], "the second page has nothing to fix");
  });
});
