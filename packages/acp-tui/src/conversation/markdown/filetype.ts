// Which grammar highlights a fence (spec tui-rendering "Syntax highlighting"): the info string's
// first word through OpenTUI's own mapping (`ts` to `typescript`, `sh` to `bash`, `py` to
// `python`, `yml` to `yaml`), then the aliases acp-tui registers with its bundled grammars
// (grammars.ts), down to a filetype with a grammar: JavaScript, TypeScript and TSX (OpenTUI's
// own) and the six bundled ones. Anything else (`cobol`, `mermaid`, `text`, no language) has none and
// is drawn in `code.default`; `diff` and `patch` are coloured by line role instead (code.ts).
import { infoStringToFiletype } from "@opentui/core";
import { BUNDLED_GRAMMARS } from "../grammars.ts";

/** OpenTUI's bundled code grammars, with the aliases it registers for them. Since OpenTUI 0.6,
 *  `typescriptreact` (a `tsx` fence) has a grammar of its own, OpenTUI's TSX grammar, which parses
 *  JSX; `javascriptreact` stays on `javascript`, whose grammar parses JSX already (opentui-0-6
 *  design D6). */
const OPENTUI_GRAMMARS: Readonly<Record<string, string>> = {
  javascript: "javascript",
  javascriptreact: "javascript",
  typescript: "typescript",
  typescriptreact: "typescriptreact",
};

/** Filetype (or alias) to the filetype whose grammar highlights it. */
const GRAMMAR_OF: ReadonlyMap<string, string> = new Map([
  ...Object.entries(OPENTUI_GRAMMARS),
  ...BUNDLED_GRAMMARS.flatMap(({ filetype, aliases = [] }) => [[filetype, filetype] as const, ...aliases.map((a) => [a, filetype] as const)]),
]);

/** The filetype of the grammar that highlights a fence of `lang`, or null when none does. */
export function codeFiletype(lang: string | undefined): string | null {
  const word = (lang ?? "").trim().split(/\s+/)[0] ?? "";
  if (word === "") return null;
  const mapped = infoStringToFiletype(word) ?? word.toLowerCase();
  return GRAMMAR_OF.get(mapped) ?? GRAMMAR_OF.get(word.toLowerCase()) ?? null;
}

/** A file extension (lower case) to the filetype of the grammar that highlights the file
 *  (spec tui-rendering "File language from the tool call's path"). Markdown, text and anything
 *  else have none. */
const EXTENSIONS: ReadonlyMap<string, string> = new Map(
  (
    [
      ["javascript", ["js", "mjs", "cjs", "jsx"]],
      ["typescript", ["ts", "mts", "cts"]],
      ["typescriptreact", ["tsx"]],
      ["php", ["php", "phtml", "inc"]],
      ["json", ["json", "jsonc", "json5"]],
      ["bash", ["sh", "bash", "zsh", "ksh"]],
      ["sql", ["sql"]],
      ["python", ["py", "pyi", "pyw"]],
      ["yaml", ["yaml", "yml"]],
      ["java", ["java"]],
      ["kotlin", ["kt", "kts"]],
      ["xml", ["xml", "xsd", "svg", "pom", "xsl", "xslt", "plist", "csproj"]],
    ] as const
  ).flatMap(([filetype, extensions]) => extensions.map((ext) => [ext, filetype] as const)),
);

/** The filetype of the grammar that highlights the file at `path` (its extension, any case), or
 *  null: no extension (`Makefile`, `.bashrc`), or one with no grammar (`README.md`, `notes.txt`). */
export function filetypeForPath(path: string): string | null {
  const name = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  return EXTENSIONS.get(name.slice(dot + 1).toLowerCase()) ?? null;
}
