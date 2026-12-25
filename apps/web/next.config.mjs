import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

/** The .env file in the root of the project is for all its parts. Only what the web app needs is read, so no key gets in here. */
function readSettings() {
  let file = {};
  try {
    file = parseEnv(readFileSync(new URL("../../.env", import.meta.url), "utf8"));
  } catch { /* There is none. */ }
  for (const name of ["NEXT_PUBLIC_API_URL", "A11YFORGE_API_PROXY_TARGET"]) {
    if (!process.env[name] && file[name]) process.env[name] = file[name];
  }
}
readSettings();

const apiProxyTarget = process.env["A11YFORGE_API_PROXY_TARGET"];

/**
 * Single-port hosting: with a proxy target set at build time, /backend/* reaches
 * the API on a private port. Compression would buffer the progress stream, and
 * the default 30-second proxy timeout would cut off a quiet one.
 */
const singlePortConfig = {
  compress: false,
  experimental: { proxyTimeout: 600_000 },
  async rewrites() {
    return [{ source: "/backend/:path*", destination: `${apiProxyTarget}/:path*` }];
  },
};

/** The GitHub Pages copy, built by deploy/static-demo.mjs. */
const staticDemoConfig = {
  output: "export",
  basePath: process.env["NEXT_PUBLIC_BASE_PATH"],
  trailingSlash: true,
};

/** @type {import('next').NextConfig} */
const nextConfig = process.env["NEXT_PUBLIC_STATIC_DEMO"] === "1"
  ? staticDemoConfig
  : apiProxyTarget ? singlePortConfig : {};

export default nextConfig;
