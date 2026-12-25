import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import { TargetRejectedError, validateTargetUrl } from "../explore/target.js";
import { isSourceFile, MAX_FILE_BYTES, textFrom, withinLimits, type SourceFiles } from "./files.js";

/**
 * Reads the source of a website from a public Git repository. The files are
 * read straight from what Git downloaded: they are never written to disk, and
 * nothing in the repository is run.
 */

const TIMEOUT_MS = 90_000;
const MAX_CLONE_BYTES = 300 * 1024 * 1024;

/** An error whose message can be shown to anyone. */
export class RepositoryError extends Error {}

export interface RepositoryAddress {
  name: string;
  cloneUrl: string;
  /** A page that shows this line. Null when the site is not known to have one. */
  lineUrl: (revision: string, file: string, line: number) => string | null;
}

/** Where sites show a file, after the name of the repository. */
const LINE_PAGES: Record<string, (revision: string, path: string, line: number) => string> = {
  "github.com": (revision, path, line) => `blob/${revision}/${path}#L${line}`,
  "gitlab.com": (revision, path, line) => `-/blob/${revision}/${path}#L${line}`,
  "bitbucket.org": (revision, path, line) => `src/${revision}/${path}#lines-${line}`,
  "codeberg.org": (revision, path, line) => `src/commit/${revision}/${path}#L${line}`,
};

/** Accepts an address the way people copy it: from the browser, from the "Clone" button, or typed. */
export function repositoryAt(address: string): RepositoryAddress {
  const text = address.trim().replace(/^(?:ssh:\/\/)?git@([^:/\s]+)[:/]/, "https://$1/");
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    throw notAnAddress();
  }
  if (url.username !== "" || url.password !== "") throw new RepositoryError("Leave the user name, password or token out of the address. Only public repositories can be read.");
  const host = url.host.toLowerCase().replace(/^www\./, "");
  const path = url.pathname.split("/-/")[0]?.split("/").filter((part) => part !== "") ?? [];
  const known = LINE_PAGES[host];
  const parts = known !== undefined && host !== "gitlab.com" ? path.slice(0, 2) : path;
  const name = parts.join("/").replace(/\.git$/, "");
  if (!/^https?:$/.test(url.protocol) || address.trim().startsWith("/") || parts.length < (known === undefined ? 1 : 2) || name === "") throw notAnAddress();
  return {
    name, cloneUrl: `https://${host}/${name}.git`,
    lineUrl: (revision, file, line) => (known === undefined ? null : `https://${host}/${name}/${known(revision, file.split("/").map(encodeURIComponent).join("/"), line)}`),
  };
}

const notAnAddress = (): RepositoryError => new RepositoryError("That does not look like the address of a Git repository. Open the repository in your browser, and copy the address from there.");

/** Git must go to one of these addresses, which were just checked, and not look the name up again. */
export function cloneArguments(cloneUrl: string, directory: string, addresses: string[]): string[] {
  const { hostname, port } = new URL(cloneUrl);
  const resolved = addresses.map((address) => (address.includes(":") ? `[${address}]` : address)).join(",");
  const config = {
    "protocol.allow": "never", "protocol.https.allow": "always", "http.followRedirects": "false", "core.hooksPath": devNull,
    ...(resolved === "" ? {} : { "http.curloptResolve": `${hostname}:${port === "" ? "443" : port}:${resolved}` }),
  };
  return [
    ...Object.entries(config).flatMap(([name, value]) => ["-c", `${name}=${value}`]),
    "clone", "--quiet", "--bare", "--depth=1", "--single-branch", "--no-tags", "--no-recurse-submodules", `--filter=blob:limit=${MAX_FILE_BYTES}`, "--", cloneUrl, directory,
  ];
}

export function plainGitError(text: string): string {
  if (/could not read Username|not found|Authentication failed|error: 40[134]/i.test(text)) return "There is no public repository at that address. Check the address, and that the repository is not private.";
  if (/redirect/i.test(text)) return "That repository has moved. Open it in your browser, and copy the new address from there.";
  if (/could not resolve|failed to connect|connection|timed out|SSL|certificate|unable to access/i.test(text)) return "That address could not be reached.";
  return "That repository could not be read.";
}

/** No sign-in, no settings from this machine, and English messages. The proxy of whoever runs this still applies. */
function gitEnvironment(): NodeJS.ProcessEnv {
  const kept = ["PATH", "SYSTEMROOT", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy", "GIT_SSL_CAINFO", "SSL_CERT_FILE", "CURL_CA_BUNDLE"];
  return {
    ...Object.fromEntries(kept.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]]))),
    HOME: tmpdir(), LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull,
  };
}

function git(args: string[], { input = "", signal }: { input?: string; signal?: AbortSignal | undefined } = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // Its own process group, because a clone starts more programs that have to stop with it.
    const child = spawn("git", args, { env: gitEnvironment(), detached: process.platform !== "win32", windowsHide: true });
    const output: Buffer[] = [];
    let problems = "";
    const stop = (): void => {
      try {
        if (process.platform === "win32" || child.pid === undefined) child.kill("SIGKILL");
        else process.kill(-child.pid, "SIGKILL");
      } catch { /* It has ended already. */ }
    };
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted === true) stop();
    child.stdout.on("data", (chunk: Buffer) => output.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => { problems = (problems + chunk.toString()).slice(-4000); });
    child.stdin.on("error", () => undefined);
    child.stdin.end(input);
    child.on("error", () => reject(new RepositoryError("Git is not installed here, so repositories cannot be read.")));
    child.on("close", (code) => {
      signal?.removeEventListener("abort", stop);
      if (signal?.aborted === true) reject(signal.reason as Error);
      else if (code === 0) resolve(Buffer.concat(output));
      else reject(new RepositoryError(plainGitError(problems)));
    });
  });
}

export interface Commit extends SourceFiles { revision: string }

export async function readCommit(directory: string, signal?: AbortSignal): Promise<Commit> {
  const run = (args: string[], input = ""): Promise<Buffer> => git(["-C", directory, ...args], { input, signal });
  const revision = (await run(["rev-parse", "--verify", "HEAD"])).toString().trim();
  // Ordinary files only: no links, and no other repositories inside this one.
  const found = (await run(["ls-tree", "-r", "-z", "HEAD"])).toString().split("\0").flatMap((entry) => {
    const [, id, file] = /^100\d{3} blob ([\da-f]+)\t(.+)$/s.exec(entry) ?? [];
    return id !== undefined && file !== undefined && isSourceFile(file) ? [{ id, file }] : [];
  });
  const sizes = (await run(["cat-file", "--batch-check=%(objectsize)"], found.map(({ id }) => `${id}\n`).join(""))).toString().split("\n");
  // A file that was too big to be sent has no size.
  const present = found.flatMap((entry, index) => (/^\d+$/.test(sizes[index] ?? "") ? [{ ...entry, size: Number(sizes[index]) }] : []));
  const chosen = withinLimits(present);
  const content = await run(["cat-file", "--batch=%(objectsize)"], chosen.map(({ id }) => `${id}\n`).join(""));
  const files = new Map<string, string>();
  let at = 0;
  for (const { file, size } of chosen) {
    const start = content.indexOf("\n", at) + 1;
    const text = textFrom(content.subarray(start, start + size));
    if (text !== null) files.set(file, text);
    at = start + size + 1;
  }
  return { revision, files, complete: files.size === found.length };
}

async function bytesIn(directory: string): Promise<number> {
  const names = await readdir(directory, { recursive: true }).catch(() => []);
  const sizes = await Promise.all(names.map((name) => stat(join(directory, name)).then(({ size }) => size, () => 0)));
  return sizes.reduce((sum, size) => sum + size, 0);
}

export interface ReadRepositoryOptions { workDir?: string; allowPrivate?: boolean; resolveDns?: boolean; timeoutMs?: number }

export async function readRepository(address: string, { workDir = tmpdir(), allowPrivate, resolveDns, timeoutMs = TIMEOUT_MS }: ReadRepositoryOptions = {}): Promise<Commit & { repository: RepositoryAddress }> {
  const repository = repositoryAt(address);
  const { addresses } = await validateTargetUrl(repository.cloneUrl, { allowPrivate, resolveDns }).catch((error: unknown) => {
    throw new RepositoryError(error instanceof TargetRejectedError && error.code === "unresolvable-host" ? "That address could not be found." : "That address is not on the public internet, so it cannot be read from here.");
  });
  const directory = await mkdtemp(join(workDir, "a11yforge-repository-"));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new RepositoryError("Reading that repository took too long.")), timeoutMs);
  const watch = setInterval(() => void bytesIn(directory).then((bytes) => { if (bytes > MAX_CLONE_BYTES) controller.abort(new RepositoryError("That repository is too big to read here.")); }), 500);
  try {
    await git(cloneArguments(repository.cloneUrl, directory, addresses), { signal: controller.signal });
    // Without its origin, Git does not go back for the files that were too big.
    await git(["-C", directory, "remote", "remove", "origin"], { signal: controller.signal });
    return { ...(await readCommit(directory, controller.signal)), repository };
  } finally {
    clearTimeout(timer);
    clearInterval(watch);
    await rm(directory, { recursive: true, force: true });
  }
}
