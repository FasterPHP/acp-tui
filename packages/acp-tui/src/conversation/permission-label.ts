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
/** A request another Paseo client answered (spec tui-paseo "Permissions answered on another client"). */
export const ANSWERED_ELSEWHERE = "answered on another client";
/** Between the user's own answer and a lost race's note. */
export const CORRECTION_SEPARATOR = " · ";
/** After the user's own answer, when another client's answer won the race. */
export const ANSWERED_FIRST_ELSEWHERE = "answered first on another client";

/** The sanitised name of the record's option `optionId` (its kind's label when the name is empty),
 *  or null when the ID is null or not among the record's options. */
export function optionName(item: PermissionRecordItem, optionId: string | null): string | null {
  if (optionId === null) return null;
  const option = item.options.find((o) => o.optionId === optionId);
  if (option === undefined) return null;
  return approvalLine(option.name) || kindLabel(option.kind, option.name);
}

/** The kind of the record's option `optionId`, or null. */
export function optionKind(item: PermissionRecordItem, optionId: string | null): string | null {
  return optionId === null ? null : (item.options.find((o) => o.optionId === optionId)?.kind ?? null);
}

/** A record's outcome as its label: the option chosen here (`allow once`), `withdrawn by agent`,
 *  `answered on another client: <option name>` (or without the name when Paseo gave none), else
 *  the outcome's type (`pending`, `cancelled`). */
export function outcomeLabel(item: PermissionRecordItem): string {
  const outcome = item.outcome;
  switch (outcome.type) {
    case "answered":
      return answeredLabel(item) ?? KIND_LABELS[outcome.optionKind] ?? approvalLine(outcome.optionKind);
    case "withdrawn":
      return WITHDRAWN_LABEL;
    case "answered_elsewhere": {
      const name = optionName(item, outcome.optionId);
      return name === null ? ANSWERED_ELSEWHERE : `${ANSWERED_ELSEWHERE}: ${name}`;
    }
    default:
      return outcome.type;
  }
}

/** The lost race's note after the user's own answer, `answered first on another client: <option
 *  name>` (without the name when Paseo gave none), or null when the record has no correction. */
export function correctionLabel(item: PermissionRecordItem): string | null {
  const correction = item.correction;
  if (correction === undefined) return null;
  const name = optionName(item, correction.optionId);
  return name === null ? ANSWERED_FIRST_ELSEWHERE : `${ANSWERED_FIRST_ELSEWHERE}: ${name}`;
}
