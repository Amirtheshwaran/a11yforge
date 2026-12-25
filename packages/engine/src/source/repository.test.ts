import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cloneArguments, plainGitError, readCommit, readRepository, repositoryAt } from "./repository.js";

describe("the address of a repository", () => {
  const cloneUrl = (address: string): string => repositoryAt(address).cloneUrl;

  it("is understood however people copy it", () => {
    for (const address of [
      "https://github.com/owner/site", "https://github.com/owner/site/", "https://github.com/owner/site.git", " github.com/owner/site ", "www.github.com/owner/site",
      "git@github.com:owner/site.git", "ssh://git@github.com/owner/site.git", "http://github.com/owner/site",
      "https://github.com/owner/site/tree/main/src", "https://github.com/owner/site/blob/main/index.html?plain=1#L3",
    ]) assert.equal(cloneUrl(address), "https://github.com/owner/site.git", address);
    assert.equal(cloneUrl("https://gitlab.com/group/team/site/-/tree/main"), "https://gitlab.com/group/team/site.git");
    assert.equal(cloneUrl("https://bitbucket.org/owner/site/src/main/"), "https://bitbucket.org/owner/site.git");
    assert.equal(cloneUrl("https://git.example.org:8443/team/app"), "https://git.example.org:8443/team/app.git");
  });

  it("leads back to the exact line, on sites that have pages for that", () => {
    const line = (address: string): string | null => repositoryAt(address).lineUrl("abc123", "src/a b.tsx", 7);
    assert.equal(line("github.com/owner/site"), "https://github.com/owner/site/blob/abc123/src/a%20b.tsx#L7");
    assert.equal(line("https://gitlab.com/group/team/site"), "https://gitlab.com/group/team/site/-/blob/abc123/src/a%20b.tsx#L7");
    assert.equal(line("https://git.example.org/team/app"), null);
    assert.equal(repositoryAt("github.com/owner/site").name, "owner/site");
  });

  it("is refused when it is something else, with a reason that anyone understands", () => {
    for (const address of ["", "my website", "https://github.com", "https://github.com/owner", "file:///etc/passwd", "ftp://github.com/owner/site", "/home/me/site", "https://github.com/../../etc"]) {
      assert.throws(() => repositoryAt(address), /does not look like the address of a Git repository/, address);
    }
    assert.throws(() => repositoryAt("https://me:secret@github.com/owner/site"), (error: Error) => /password/.test(error.message) && !error.message.includes("secret"));
  });
});

describe("cloning", () => {
  it("refuses addresses that are not public before git runs", async () => {
    for (const host of ["localhost", "127.0.0.1", "10.0.0.1", "169.254.169.254", "100.64.0.1", "[fd00::1]", "[::1]"]) {
      await assert.rejects(() => readRepository(`https://${host}/owner/site`, { allowPrivate: false }), /not on the public internet|could not be found/, host);
    }
  });

  it("takes no detours, runs nothing, and goes to the address that was checked", () => {
    const text = cloneArguments("https://git.example.org:8443/team/app.git", "/tmp/x", ["93.184.215.14", "2606:4700::1"]).join(" ");
    for (const part of ["--depth=1", "--bare", "--no-recurse-submodules", "http.followRedirects=false", "protocol.allow=never", "protocol.https.allow=always", "core.hooksPath=/dev/null", "http.curloptResolve=git.example.org:8443:93.184.215.14,[2606:4700::1]"]) {
      assert.ok(text.includes(part), part);
    }
  });

  it("says in plain words what went wrong, and nothing about the server", () => {
    assert.match(plainGitError("fatal: could not read Username for 'https://github.com': terminal prompts disabled"), /no public repository/);
    assert.match(plainGitError("remote: Repository not found.\nfatal: repository 'https://github.com/a/b.git/' not found"), /no public repository/);
    assert.match(plainGitError("fatal: unable to access 'https://x.example/': Could not resolve host: x.example"), /could not be reached/);
    assert.match(plainGitError("fatal: unable to update url base from redirection"), /moved/);
    assert.doesNotMatch(plainGitError("fatal: could not create work tree dir '/srv/app/x': No space left"), /srv|app/);
  });
});

describe("reading a commit", () => {
  let root = "";
  const git = (...args: string[]): string => execFileSync("git", args, { cwd: root, stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } }).toString();
  const entries: Record<string, string> = {
    "index.html": "<h1>Gr\u00fc\u00dfe</h1>\n", "src/With space.tsx": "<p>\n", "src/app.css": "p {}", "node_modules/a.js": "<p>", "notes.txt": "x", "big.html": "x".repeat(600 * 1024), "empty.html": "",
  };

  before(async () => {
    root = await mkdtemp(join(tmpdir(), "a11yforge-repo-test-"));
    git("init", "-q");
    for (const [name, text] of Object.entries(entries)) {
      await mkdir(dirname(join(root, name)), { recursive: true });
      await writeFile(join(root, name), text);
    }
    await symlink("/etc/passwd", join(root, "secret.html"));
    git("add", "-A");
    git("-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-qm", "x");
  });
  after(async () => { await rm(root, { recursive: true, force: true }); });

  it("gives the text of the files that make up the pages, and says when some were too big", async () => {
    const { revision, files, complete } = await readCommit(root);
    assert.equal(revision, git("rev-parse", "HEAD").trim());
    assert.deepEqual(Object.fromEntries(files), { "empty.html": "", "index.html": entries["index.html"], "src/With space.tsx": "<p>\n", "src/app.css": "p {}" });
    assert.equal(complete, false);
  });

  it("leaves nothing behind when a clone fails", async () => {
    const work = await mkdtemp(join(tmpdir(), "a11yforge-work-"));
    try {
      await assert.rejects(() => readRepository("https://git.invalid/team/app", { workDir: work, allowPrivate: true, resolveDns: false, timeoutMs: 20_000 }));
      assert.deepEqual(await readdir(work), []);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });
});
