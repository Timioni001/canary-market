// Docs and litepaper, rendered at build time from the Markdown in /docs.
// Server only: the browser receives finished HTML and no Markdown code.

import fs from "node:fs";
import path from "node:path";
import { Marked, type Tokens } from "marked";

export interface Doc { slug: string; title: string; summary: string; order: number; html: string; toc: { id: string; text: string }[] }

const DIR = path.join(process.cwd(), "..", "docs");

const slugify = (s: string) => s.toLowerCase().replace(/<[^>]+>/g, "").replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");

function frontMatter(src: string): { meta: Record<string, string>; body: string } {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(src);
  if (!m) return { meta: {}, body: src };
  const meta: Record<string, string> = {};
  for (const line of m[1].split("\n")) {
    const i = line.indexOf(":");
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return { meta, body: src.slice(m[0].length) };
}

function render(body: string): { html: string; toc: Doc["toc"] } {
  const toc: Doc["toc"] = [];
  const md = new Marked({ gfm: true });
  md.use({
    renderer: {
      heading(this: { parser: { parseInline: (t: Tokens.Generic[]) => string } }, { tokens, depth }: Tokens.Heading) {
        const text = this.parser.parseInline(tokens);
        const id = slugify(text);
        if (depth === 2) toc.push({ id, text: text.replace(/<[^>]+>/g, "") });
        if (depth === 1) return `<h1>${text}</h1>`;
        return `<h${depth} id="${id}"><a href="#${id}" class="anchor" aria-hidden="true" tabindex="-1">#</a>${text}</h${depth}>`;
      },
      link({ href, title, tokens }: Tokens.Link) {
        const text = this.parser.parseInline(tokens);
        const ext = /^https?:\/\//.test(href);
        return `<a href="${href}"${title ? ` title="${title}"` : ""}${ext ? ' target="_blank" rel="noreferrer"' : ""}>${text}</a>`;
      },
      table(token: Tokens.Table) {
        // Wide tables scroll on their own instead of the page.
        const head = token.header.map((c) => `<th${c.align ? ` style="text-align:${c.align}"` : ""}>${this.parser.parseInline(c.tokens)}</th>`).join("");
        const rows = token.rows.map((r) => `<tr>${r.map((c) => `<td${c.align ? ` style="text-align:${c.align}"` : ""}>${this.parser.parseInline(c.tokens)}</td>`).join("")}</tr>`).join("");
        return `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
      },
    },
  });
  const html = md.parse(body, { async: false }) as string;
  return { html, toc };
}

function load(file: string): Doc {
  const src = fs.readFileSync(path.join(DIR, file), "utf8");
  const { meta, body } = frontMatter(src);
  const { html, toc } = render(body);
  return { slug: file.replace(/\.md$/, ""), title: meta.title ?? file, summary: meta.summary ?? "", order: Number(meta.order ?? 99), html, toc };
}

/** Every doc page except the litepaper, in reading order. */
export function allDocs(): Doc[] {
  return fs
    .readdirSync(DIR)
    .filter((f) => f.endsWith(".md") && f !== "litepaper.md")
    .map(load)
    .sort((a, b) => a.order - b.order);
}

export function getDoc(slug: string): Doc | null {
  const f = `${slug}.md`;
  return fs.existsSync(path.join(DIR, f)) ? load(f) : null;
}
