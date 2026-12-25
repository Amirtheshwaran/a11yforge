import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

/** Which files of a project make up its pages, and how many of them are read. */

export const MARKUP = /\.(?:html?|xhtml|[cm]?[jt]sx?|mdx?|vue|svelte|astro|php|phtml|erb|ejs|hbs|handlebars|mustache|njk|nunjucks|twig|liquid|jinja2?|j2|cshtml|razor|aspx|jsp|tmpl|gohtml|tpl|marko)$/i;
export const STYLES = /\.(?:css|scss|sass|less|pcss|postcss|styl)$/i;
/** Generated files and notes repeat what the source says. */
const REPEATS = /(?:^|\/)__snapshots__\/|\.(?:min|bundle|d)\.\w+$|(?:^|\/)(?:readme|changelog|contributing|security|license)[^/]*$/i;
/** Tests and samples of components. Pages are seldom made from these. */
export const isAside = (file: string): boolean => /(?:^|\/)(?:__tests__|__mocks__|tests?|spec|e2e|cypress)\/|\.(?:test|spec|stories|story|cy)\.\w+$/i.test(file);
/** Installed or built. A folder whose name starts with a dot belongs to a tool, except for this one. */
const NOT_WRITTEN_HERE = /(?:^|\/)(?:node_modules|bower_components|jspm_packages|vendor|venv|site-packages|dist|build|out|target|coverage|_site|tmp|logs?|\.(?!vitepress\/)[^/]+)\//i;

/** Names with a line break in them could change what a patch means. */
export const isSourceFile = (file: string): boolean => (MARKUP.test(file) || STYLES.test(file)) && !REPEATS.test(file) && !NOT_WRITTEN_HERE.test(file) && !/\p{Cc}/u.test(file);

export interface SourceFiles {
  /** The text of each file, by its path from the top of the project. */
  files: Map<string, string>;
  /** False when some files were left out because there are too many, or because they are too big or not plain text. */
  complete: boolean;
}

export interface ReadLimits { files?: number; fileBytes?: number; totalBytes?: number }
export const MAX_FILE_BYTES = 512 * 1024;
const MAX_FILES = 20_000;
const MAX_TOTAL_BYTES = 24 * 1024 * 1024;

export function withinLimits<T extends { file: string; size: number }>(found: T[], { files = MAX_FILES, fileBytes = MAX_FILE_BYTES, totalBytes = MAX_TOTAL_BYTES }: ReadLimits = {}): T[] {
  let total = 0;
  return found
    .sort((a, b) => (a.file < b.file ? -1 : 1))
    .filter(({ size }) => size <= fileBytes && (total += size) <= totalBytes)
    .slice(0, files);
}

/** Null for text in another encoding, because a patch for it could not be applied. */
export function textFrom(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Reads a project where it is, without following any link. */
export async function readSourceFiles(root: string, limits: ReadLimits = {}): Promise<SourceFiles> {
  const found: { file: string; size: number }[] = [];
  const folders = [""];
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    for (const entry of await readdir(join(root, folder), { withFileTypes: true })) {
      const path = `${folder}${entry.name}`;
      if (entry.isDirectory() && !NOT_WRITTEN_HERE.test(`${path}/`)) folders.push(`${path}/`);
      else if (entry.isFile() && isSourceFile(path)) found.push({ file: path, size: (await stat(join(root, path))).size });
    }
  }
  const files = new Map<string, string>();
  for (const { file } of withinLimits(found, limits)) {
    const text = textFrom(await readFile(join(root, file)));
    if (text !== null) files.set(file, text);
  }
  return { files, complete: files.size === found.length };
}
