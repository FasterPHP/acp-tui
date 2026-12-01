// How a permission option is named, on the card and in the record (spec tui-layout "Options that
// share a kind"): by its kind, unless two options of the request share one (Auggie 1.x offers
// `Yes` and `No`, both `allow_once`), when every option is named by its own sanitised name.
import { sanitise, type PermissionRecordItem } from "acp-model";
import { expandTabs } from "./content.ts";

const KIND_LABELS: Readonly<Record<string, string>> = {
  allow_once: "allow once",
  allow_always: "allow always",
  reject_once: "reject once",
  reject_always: "reject always",
};

interface NamedOption {
  readonly optionId: string;
  readonly name: string;
  readonly kind: string;
}

/** One line of approval-sanitised text (no bidi controls or zero-width characters). */
export function approvalLine(text: string): string {
  return sanitise(text, "approval").replace(/[\r\n\t]+/g, " ").trim();
}

/**
 * The request's question as approval-sanitised lines: no bidi controls, zero-width or control
 * characters, its line breaks kept, tabs expanded, trailing white space dropped from each line,
 * every run of blank lines collapsed to one and none at either end; indentation kept. Joined
 * with `\n`; empty when nothing is left.
 */
export function approvalQuestion(text: string): string {
  const lines: string[] = [];
  for (const raw of sanitise(text, "approval").split("\n")) {
    const line = expandTabs(raw).trimEnd();
    if (line === "" && (lines.length === 0 || lines[lines.length - 1] === "")) continue;
    lines.push(line);
  }
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.join("\n");
}

/** The question's lines when it has more than one (what the expanded record shows), else none. */
export function questionLines(title: string): string[] {
  const question = approvalQuestion(title);
  return question.includes("\n") ? question.split("\n") : [];
}

/** The kind's label (`allow once`), else the sanitised name of an option of a kind we do not know. */
export function kindLabel(kind: string, name: string): string {
  return KIND_LABELS[kind] ?? approvalLine(name);
}

/** True when two of the options share a kind. */
export function sharesKind(options: readonly { readonly kind: string }[]): boolean {
  return new Set(options.map((o) => o.kind)).size < options.length;
}

/** The label of each option, in order. */
export function optionLabels(options: readonly NamedOption[]): string[] {
  const shared = sharesKind(options);
  return options.map((o) => (shared && approvalLine(o.name) !== "" ? approvalLine(o.name) : kindLabel(o.kind, o.name)));
}

/** The label of the option an answered record chose, or null when it is not answered or the
 *  option is not among the record's. */
export function answeredLabel(item: PermissionRecordItem): string | null {
  const outcome = item.outcome;
  if (outcome.type !== "answered") return null;
  const index = item.options.findIndex((o) => o.optionId === outcome.optionId);
  if (index < 0) return null;
  return optionLabels(item.options)[index] ?? null;
}

/** A request the agent withdrew (`$/cancel_request`; spec tui-agent-session "Permission withdrawal"). */
export const WITHDRAWN_LABEL = "withdrawn by agent";
/** Between the answer that won a race and the note after it. */
export const CORRECTION_SEPARATOR = " · ";
/** After the answer that won, when this client's own answer lost the race (Paseo). */
export const LATE_ANSWER = "your answer was too late";

/** The label of the record's option `optionId`, as if it had been chosen here (`reject once`, or
 *  the option's own name when two options share a kind), or null when the ID is null or not among
 *  the record's options. */
export function optionLabel(item: PermissionRecordItem, optionId: string | null): string | null {
  if (optionId === null) return null;
  const index = item.options.findIndex((o) => o.optionId === optionId);
  if (index < 0) return null;
  return optionLabels(item.options)[index] ?? null;
}

/** The kind of the record's option `optionId`, or null. */
export function optionKind(item: PermissionRecordItem, optionId: string | null): string | null {
  return optionId === null ? null : (item.options.find((o) => o.optionId === optionId)?.kind ?? null);
}

/** The kind of the option a record shows: the one chosen here, or, with Paseo, the answer that won
 *  on a different client (also after a lost race, when that answer is known); null for any other
 *  outcome or an unknown option. */
export function shownOptionKind(item: PermissionRecordItem): string | null {
  const outcome = item.outcome;
  const winner = item.correction === undefined ? null : optionKind(item, item.correction.optionId);
  if (winner !== null) return winner;
  if (outcome.type === "answered") return outcome.optionKind;
  if (outcome.type === "answered_elsewhere") return optionKind(item, outcome.optionId);
  return null;
}

/** A record's outcome as its label: the option chosen here (`allow once`), `withdrawn by agent`,
 *  else the outcome's type (`pending`, `cancelled`). A request a different Paseo client answered reads
 *  as if the user had chosen that option here (spec tui-paseo "Permissions answered on another
 *  client"); after a lost race the label is the answer that won, or the user's own answer when Paseo
 *  named no option the record has. A request answered elsewhere with no such option reads as
 *  withdrawn. */
export function outcomeLabel(item: PermissionRecordItem): string {
  const outcome = item.outcome;
  const winner = item.correction === undefined ? null : optionLabel(item, item.correction.optionId);
  if (winner !== null) return winner;
  switch (outcome.type) {
    case "answered":
      return answeredLabel(item) ?? KIND_LABELS[outcome.optionKind] ?? approvalLine(outcome.optionKind);
    case "withdrawn":
      return WITHDRAWN_LABEL;
    case "answered_elsewhere":
      return optionLabel(item, outcome.optionId) ?? WITHDRAWN_LABEL;
    default:
      return outcome.type;
  }
}

/** The lost race's note after the answer that won, `your answer was too late`, or null when the
 *  record has no correction. */
export function correctionLabel(item: PermissionRecordItem): string | null {
  return item.correction === undefined ? null : LATE_ANSWER;
}
