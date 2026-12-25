import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cloneArguments, namedIn, plainGitError, readCommit, readRepository, repositoryAt } from "./repository.js";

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

  it("may be the address of a branch", () => {
    const branch = (address: string): string => repositoryAt(address).branchPath;
    for (const [address, expected] of [
      ["https://github.com/owner/site", ""],
      ["https://github.com/owner/site/tree/new-design", "new-design"],
      ["https://github.com/owner/site/tree/fix/menu/src", "fix/menu/src"],
      ["https://github.com/owner/site/blob/main/index.html?plain=1#L3", "main/index.html"],
      ["https://github.com/owner/site/tree/caf%C3%A9", "caf\u00e9"],
      ["https://github.com/owner/site/issues/3", ""],
      ["https://github.com/owner/site/tree/HEAD/packages/web", ""],
      ["https://gitlab.com/group/team/site/-/tree/dev/src?ref_type=heads", "dev/src"],
      ["https://gitlab.com/group/team/site/-/issues", ""],
      ["https://bitbucket.org/owner/site/src/main/", "main"],
      ["https://codeberg.org/owner/site/src/branch/dev/src", "dev/src"],
      ["https://git.example.org/team/app", ""],
    ] as const) assert.equal(branch(address), expected, address);
  });

  it("leads back to the exact line, on sites that have pages for that", () => {
    const line = (address: string): string | null => repositoryAt(address).lineUrl("abc123", "src/a b.tsx", 7);
    assert.equal(line("github.com/owner/site"), "https://github.com/owner/site/blob/abc123/src/a%20b.tsx#L7");
    assert.equal(line("https://gitlab.com/group/team/site"), "https://gitlab.com/group/team/site/-/blob/abc123/src/a%20b.tsx#L7");
    assert.equal(line("https://git.example.org/team/app"), null);
    assert.equal(repositoryAt("github.com/owner/site").name, "owner/site");
  });

  it("is refused when it is something else, with a reason that anyone understands", () => {
    for (const address of ["", "my website", "https://github.com", "https://github.com/owner", "file:///etc/passwd", "ftp://github.com/owner/site", "/home/me/site", "https://github.com/../../etc", "owner/site", "./site", "../site"]) {
      assert.throws(() => repositoryAt(address), /does not look like the address of a Git repository/, address);
    }
    assert.throws(() => repositoryAt("https://me:secret@github.com/owner/site"), (error: Error) => /password/.test(error.message) && !error.message.includes("secret"));
  });
});

describe("the branch in an address", () => {
  const refs = ["a1\tHEAD", "a1\trefs/heads/main", "b2\trefs/heads/fix/menu", "c3\trefs/heads/fix/menu-2", "d4\trefs/tags/v1.0", "d5\trefs/tags/v1.0^{}", ""].join("\n");

  it("is found although its name and the folder after it are both separated by a slash", () => {
    assert.equal(namedIn(refs, "main"), "main");
    assert.equal(namedIn(refs, "main/src/pages"), "main");
    assert.equal(namedIn(refs, "fix/menu"), "fix/menu");
    assert.equal(namedIn(refs, "fix/menu/src"), "fix/menu");
    assert.equal(namedIn(refs, "fix/menu-2/src"), "fix/menu-2");
    assert.equal(namedIn(refs, "v1.0"), "v1.0");
  });

  it("is not replaced by another one when it does not exist", () => {
    assert.equal(namedIn(refs, "mainland"), null);
    assert.equal(namedIn(refs, "fix"), null);
    assert.equal(namedIn("", "main"), null);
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

  it("takes the branch that was asked for, whatever its name looks like", () => {
    const args = cloneArguments("https://github.com/owner/site.git", "/tmp/x", [], "--upload-pack=x");
    assert.ok(args.includes("--branch=--upload-pack=x"));
    assert.ok(args.indexOf("--branch=--upload-pack=x") < args.indexOf("--"));
    assert.ok(!cloneArguments("https://github.com/owner/site.git", "/tmp/x", []).some((arg) => arg.startsWith("--branch")));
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
