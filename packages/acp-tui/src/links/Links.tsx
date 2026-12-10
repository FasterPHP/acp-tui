// Opening links (mvp-rendering task 6.3; spec tui-rendering "Opening links").
// Mounted by app/run.tsx: `createLinks()` gives the mouse hook (ahead of the
// selection's, behind the policy check, so only `--mouse full` reports a
// click) and a component in the App's overlay slot.
//
// - A click on a link opens it: a primary press and its release on the same
//   cell, with no modifier held (Ctrl, Alt or Shift in the press's SGR report:
//   such a click is the terminal's; review C9) and no drag report leaving that
//   cell in between. In a terminal that detects URLs by itself (the capability
//   `detectsUrls`: the JetBrains terminals), a click whose cell lies in text
//   the terminal's URL patterns match on that row opens nothing here, since the
//   terminal opens that text (detect.ts); when the text is a label that differs
//   from the target (`https://bank.example` linking to `evil.example`), a
//   toast names the real target. A drag over a link
//   is the selection's (select.tsx) and opens nothing; the second press of a
//   double click selects a word and opens nothing. The press and the release
//   are always handed on. A link has no keyboard route (paseo-skill-and-feedback
//   design D10: the conversation takes no keyboard focus).
// - Opening is open.ts: the opener with the target as its one argument, or a
//   copy over SSH, or a refusal; a notice in the prompt box's top border names
//   the host either way. Before the opener starts, the compositor is asked for
//   an xdg-activation token (activation.ts, review C7; at most
//   `ACTIVATION_TIMEOUT_MS`), passed in `XDG_ACTIVATION_TOKEN`; without one the
//   opener starts all the same. Debug log: `link_open` (`action`: `open`,
//   `copy`, `refuse` or `defer` (the terminal opens it); `kind`,
//   `trigger`, and for `open` `activation`: `token`, `no-wayland`,
//   `no-activation`, `timeout` or `failed`; never the target or the token).
// - The session's working directory, which relative link targets resolve
//   against, is handed to the link rules here (`setLinkBase`) from the store.
import type { CliRenderer } from "@opentui/core";
import { useRenderer } from "@opentui/solid";
import { createEffect, onCleanup, type JSX } from "solid-js";
import { useApp } from "../app/context.ts";
import { linkBase, setLinkBase } from "../conversation/markdown/links.ts";
import type { LinkTarget } from "../conversation/markdown/types.ts";
import { useKeys } from "../keys/context.ts";
import type { MouseIntercept, MouseReport } from "../renderer/mouse.ts";
import { copyToast, createCopier, type ClipboardModeSource, type Copier, type CopierOptions } from "../selection/clipboard.ts";
import { conversationBoxFinder } from "../selection/cells.ts";
import { linkAt } from "./hit.ts";
import { activationToken, openerEnv, type Activation } from "./activation.ts";
import { detectedUrlOnScreen, opensTarget, type DetectedUrl } from "./detect.ts";
import { planOpen, spawnOpener, targetName, type Env } from "./open.ts";

/** A second press this soon on the same cell is a double click: it opens nothing. */
const DOUBLE_CLICK_MS = 400;

export interface LinksOptions {
  /** `--clipboard`, for the copy over SSH; default `auto`. */
  readonly clipboard?: ClipboardModeSource;
  /** The environment the opener and the SSH check read; default `process.env`. */
  readonly env?: Env;
  /** Replaces the clipboard (in-process tests). */
  readonly copier?: (options: CopierOptions) => Copier;
  /** Replaces starting the opener (in-process tests); `env` holds `XDG_ACTIVATION_TOKEN` when a
   *  token was had. */
  readonly spawn?: (argv: readonly string[], env: Record<string, string | undefined>) => void;
  /** Whether the terminal opens URL-like text itself on a plain click (the capability table's
   *  `detectsUrls`); default false. */
  readonly detectsUrls?: boolean;
  /** Replaces the compositor's token request (in-process tests); default activation.ts's. */
  readonly activation?: (env: Env) => Promise<Activation>;
}

export interface LinksMount {
  readonly intercept: MouseIntercept;
  readonly overlay: () => JSX.Element;
}

export function createLinks(options: LinksOptions = {}): LinksMount {
  let handler: MouseIntercept | null = null;
  return {
    intercept: (report, dispatch) => (handler ? handler(report, dispatch) : dispatch(report)),
    overlay: () => <LinkLayer bind={(h) => (handler = h)} options={options} />,
  };
}

function LinkLayer(props: { bind: (handler: MouseIntercept | null) => void; options: LinksOptions }): JSX.Element {
  const renderer = useRenderer() as CliRenderer;
  const { store, logger } = useApp();
  const { controller } = useKeys();
  const env = props.options.env ?? process.env;
  const copier = (props.options.copier ?? createCopier)({ renderer, logger, mode: props.options.clipboard ?? "auto", env });
  const conversationBox = conversationBoxFinder(renderer);

  // The session's directory for the link rules (a switch may open a session elsewhere).
  createEffect(() => setLinkBase(store.session.cwd ?? null));
  onCleanup(() => setLinkBase(null));

  // -- Opening --------------------------------------------------------------------------------

  function open(link: LinkTarget, trigger: "click" | "key"): void {
    const plan = planOpen(link, linkBase(), env);
    // Logged once the token request is over when the opener is started (with `activation`).
    if (plan.action !== "open") logger?.log({ event: "link_open", action: plan.action, kind: link.kind, trigger });
    if (plan.action === "refuse") {
      controller.notify(plan.toast, "warning");
      return;
    }
    if (plan.action === "copy") {
      void copier.copy(plan.text, "link").then((outcome) => {
        const how = copyToast(Array.from(plan.text).length, outcome, copier.display);
        controller.notify(
          how.ok ? `SSH session: copied the link to ${plan.toast} instead of opening it (${how.text})` : `SSH session: the link to ${plan.toast} was not opened, and ${how.text}`,
          how.ok ? "muted" : "warning",
        );
      });
      return;
    }
    // An activation token first (a short wait at most), so the browser may come forward (C7).
    void (props.options.activation ?? activationToken)(env).then((activation) => {
      logger?.log({ event: "link_open", action: plan.action, kind: link.kind, trigger, activation: activation.token === null ? activation.reason : "token" });
      const openerEnvironment = openerEnv(env, activation.token);
      try {
        if (props.options.spawn) props.options.spawn(plan.argv, openerEnvironment);
        else spawnOpener(plan.argv, openerEnvironment);
        controller.notify(plan.toast, "muted");
      } catch (error) {
        controller.notify(`could not open ${plan.toast.replace(/^opening /, "")}: ${plan.argv[0]} did not start (${(error as Error).message})`, "warning");
      }
    });
  }

  // -- Mouse: a click without a drag ----------------------------------------------------------

  /** A click the terminal opens itself: nothing is opened here; a label that is not the target
   *  gets a toast naming the real one. */
  function deferToTerminal(link: LinkTarget, detected: DetectedUrl): void {
    logger?.log({ event: "link_open", action: "defer", kind: link.kind, trigger: "click" });
    if (!opensTarget(detected.text, link)) controller.notify(`the terminal opens the text it shows; this link goes to ${targetName(link)}`, "warning");
  }

  let press: { x: number; y: number; moved: boolean; second: boolean; modified: boolean } | null = null;
  let lastClick: { x: number; y: number; at: number } | null = null;
  const onMouse: MouseIntercept = (report: MouseReport, dispatch) => {
    if (report.type === "down" && report.button === 0) {
      const now = Date.now();
      const second = lastClick !== null && lastClick.x === report.x && lastClick.y === report.y && now - lastClick.at < DOUBLE_CLICK_MS;
      const m = report.modifiers;
      press = { x: report.x, y: report.y, moved: false, second, modified: m.ctrl || m.alt || m.shift };
      lastClick = { x: report.x, y: report.y, at: now };
    } else if (report.type === "drag" && press && (report.x !== press.x || report.y !== press.y)) {
      press.moved = true;
    } else if (report.type === "up" && report.button === 0 && press) {
      const click = !press.moved && !press.second && !press.modified && report.x === press.x && report.y === press.y;
      press = null;
      const box = click ? conversationBox() : null;
      const link = box ? linkAt(box, report.x, report.y) : null;
      const detected = link && props.options.detectsUrls ? detectedUrlOnScreen(renderer, report.x, report.y) : null;
      if (link && detected) deferToTerminal(link, detected);
      else if (link) open(link, "click");
    }
    return dispatch(report);
  };
  props.bind(onMouse);

  onCleanup(() => {
    props.bind(null);
    void copier.dispose();
  });
  return null;
}
