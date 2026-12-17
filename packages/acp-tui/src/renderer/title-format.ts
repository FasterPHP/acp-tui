// The terminal title's format (day-one-feedback design D8; spec tui-config "Terminal title setting"):
// a template over seven placeholders. Pure and free of Solid and OpenTUI, since the configuration
// schema validates the setting with it (config/schema.ts).
import { parseTemplate, templateFields } from "../layout/template.ts";

/** What `title.format` may name. */
export const TITLE_PLACEHOLDERS = ["dir", "name", "label", "counter", "agent", "title", "attention"] as const;
export type TitlePlaceholder = (typeof TITLE_PLACEHOLDERS)[number];

/** The default: the session's label (its name, else the session directory's name), with the
 *  instance number after it from the second instance showing that label on (` 2`). */
export const DEFAULT_TITLE_FORMAT = "{label}{counter}";

/** The placeholders as the configuration's messages list them. */
export function titlePlaceholderList(): string {
  return TITLE_PLACEHOLDERS.map((p) => `{${p}}`).join(", ");
}

/** What is wrong with `format` as a title format (an unparsable template, a placeholder that is not
 *  one of the seven), or null. */
export function titleFormatIssue(format: string): string | null {
  let parts;
  try {
    parts = parseTemplate(format);
  } catch (error) {
    return `is not a valid format: ${(error as Error).message}`;
  }
  const unknown = [...new Set(parts.flatMap((p) => (p.kind === "field" && !(TITLE_PLACEHOLDERS as readonly string[]).includes(p.name) ? [p.name] : [])))];
  if (unknown.length === 0) return null;
  return `names ${unknown.map((f) => `{${f}}`).join(", ")}, which the title does not have; the placeholders are ${titlePlaceholderList()}`;
}

/** Whether `format` names the placeholder `name`. */
function titleFormatUses(format: string, name: TitlePlaceholder): boolean {
  try {
    return templateFields(format).includes(name);
  } catch {
    return false;
  }
}

/** Whether `format` shows the instance counter, so that the instance needs a slot. */
export function titleFormatUsesCounter(format: string): boolean {
  return titleFormatUses(format, "counter");
}

/** Whether `format` shows the session's name (`{name}` or `{label}`), so that the instance counter
 *  counts instances showing the same label, not the same directory. */
export function titleFormatUsesLabel(format: string): boolean {
  return titleFormatUses(format, "name") || titleFormatUses(format, "label");
}

/** Whether `format` places the attention marker itself (otherwise the marker leads the title). */
export function titleFormatUsesAttention(format: string): boolean {
  return titleFormatUses(format, "attention");
}

/** The values of the placeholders: `counter` is empty or a space and the instance number, the
 *  others one printable line, empty when there is nothing to show. */
export type TitleValues = Readonly<Record<TitlePlaceholder, string>>;

/**
 * `format` filled in: literal text directly before an empty placeholder is dropped with it (so
 * `{dir}{counter} · {title}` is just the directory while the agent has sent no title), runs of
 * white space become one space and the ends are trimmed. A placeholder `format` names that is not
 * one of the seven is empty. A format that cannot be parsed gives an empty string.
 */
export function expandTitleFormat(format: string, values: TitleValues): string {
  let parts;
  try {
    parts = parseTemplate(format);
  } catch {
    return "";
  }
  const out: { readonly text: string; readonly literal: boolean }[] = [];
  for (const part of parts) {
    if (part.kind === "text") {
      out.push({ text: part.text, literal: true });
      continue;
    }
    const value = (values as Readonly<Record<string, string>>)[part.name] ?? "";
    if (value === "") {
      if (out.at(-1)?.literal) out.pop();
      continue;
    }
    out.push({ text: value, literal: false });
  }
  return out.map((p) => p.text).join("").replace(/\s+/g, " ").trim();
}
