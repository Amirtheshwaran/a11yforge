import Link from "next/link";
import { ExampleFix } from "../components/example-fix";
import { ExampleScans } from "../components/example-scans";
import { SiteCheckForm } from "../components/site-check";
import { RUN_LOCALLY_URL, STATIC_DEMO } from "../lib/site";

const STEPS = [
  ["It opens your site in a real browser.", "Up to three pages, the way a visitor sees them."],
  ["It finds what gets in people’s way.", "It runs automated rules, goes through the page with the Tab key, and opens dialogs and menus."],
  ["It tries a fix on the page.", "Only in our own browser. Nothing on your real site changes."],
  ["It keeps only what works.", "The check that found the problem runs again. You get the change to copy, with the proof."],
] as const;

export default function Home(): React.JSX.Element {
  return <main className="home">
    <section className="home-intro" aria-labelledby="home-title">
      <div>
        <h1 id="home-title">See where your website is hard to use. Then fix it.</h1>
        <p className="home-lead">A11yForge uses your site with a keyboard and checks what a screen reader is told. Then it tests fixes right on the page.</p>
        <div id="check-site" className="home-start">
          {STATIC_DEMO
            ? <><Link className="solid-button" href="/explore/example">See a finished check</Link><p>This copy has no server, so it cannot check your site. <a href={RUN_LOCALLY_URL}>Start your own</a> to do that. You do not have to install anything.</p></>
            : <SiteCheckForm label="Your website’s address" />}
        </div>
        <p className="home-links">{!STATIC_DEMO && <Link href="/explore/example">See a finished check</Link>}<Link href="/console">Watch a recorded AI repair</Link></p>
      </div>
      <ol className="home-steps" aria-label="How it works">
        {STEPS.map(([title, text], index) => <li key={title}><span aria-hidden="true">{index + 1}</span><div><h2>{title}</h2><p>{text}</p></div></li>)}
      </ol>
    </section>
    <ExampleFix />
    <ExampleScans />
  </main>;
}
