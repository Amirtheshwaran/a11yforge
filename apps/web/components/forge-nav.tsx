"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { STATIC_DEMO } from "../lib/site";

const LINKS = [
  ...(STATIC_DEMO ? [] : [{ href: "/#check-site", page: "/", label: "Check a site" }]),
  { href: "/explore/example", page: "/explore/example", label: "Example" },
  { href: "/console", page: "/console", label: "AI repair" },
];

export function ForgeNav(): React.JSX.Element {
  const pathname = usePathname().replace(/(.)\/$/, "$1");
  return <header className="forge-nav">
    <div className="forge-nav-inner">
      <Link href="/" className="forge-wordmark" aria-label="A11yForge home"><span className="forge-wordmark-mark" aria-hidden="true" />A11yForge</Link>
      <nav aria-label="Main" className="forge-nav-links">
        {LINKS.map(({ href, page, label }) => <Link key={href} href={href} aria-current={pathname === page ? "page" : undefined}>{label}</Link>)}
      </nav>
    </div>
  </header>;
}
