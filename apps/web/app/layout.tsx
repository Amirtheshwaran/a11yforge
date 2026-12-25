import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { ForgeNav } from "@/components/forge-nav";
import { STATIC_DEMO } from "@/lib/site";
import "./globals.css";
import "./spatial.css";
import "./tour.css";
import "./scan.css";
import "./home.css";

export const metadata: Metadata = {
  title: "A11yForge: find accessibility problems, and fixes that work",
  description: "A11yForge checks your website in a real browser, shows where people get stuck, and tests a fix for each problem on the page itself.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover" };

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <html lang="en">
      <body>
        <a className="skip-link" href="#main-content">
          Skip to main content
        </a>
        <ForgeNav />
        <div id="main-content">{children}</div>
        <footer className="forge-foot">
          <div className="forge-foot-inner">
            <span>Find. Fix. Prove.</span>
            <span className="forge-foot-links">
              <Link href="/explore/example">A finished check</Link>
              <Link href="/console">Recorded AI repair</Link>
              {!STATIC_DEMO && <Link href="/connect">Find a problem in your code</Link>}
              <a href="https://github.com/Amirtheshwaran/a11yforge">GitHub</a>
            </span>
          </div>
        </footer>
      </body>
    </html>
  );
}
