// The docked card block (mvp-chrome-and-keys tasks 5.1 and 5.6, promoted from S6,
// Phase 1a): the elicitation card while the agent is asking something,
// otherwise the permission card with its scrollable preview and Ctrl+O grow.
// Both sit in the same docked position (decisions 12 and 13,
// research/full-screen-synthesis.md). Mounted by app/run.tsx through
// `createCards`, with the elicitation host the session controller passes to
// the ACP client.
import { onCleanup, Show, type JSX } from "solid-js";
import { PermissionCard } from "../app/PermissionCard.tsx";
import type { BlockComponent, BlockProps } from "../layout/Screen.tsx";
import { useKeys } from "../keys/context.ts";
import { useApp } from "../app/context.ts";
import { createElicitationHost, ElicitationCard, type ElicitationHost, type UrlActionOptions } from "./elicitation.tsx";
import { IndexingCard, type IndexingHost } from "./indexing.tsx";
import { PaseoCard, type PaseoCardHost } from "./paseo.tsx";
import { SESSION_LIST_OVERLAY } from "../session/store.ts";

export function createChromeCard(host: ElicitationHost, urlActions: UrlActionOptions = {}, indexing?: IndexingHost, paseo?: PaseoCardHost): BlockComponent {
  return (props: BlockProps): JSX.Element => {
    const { controller } = useKeys();
    const { store } = useApp();
    // acp-tui's indexing question waits behind every other card, and for the turn to end (spec
    // tui-layout "Indexing question card": never during a turn).
    const asking = () =>
      indexing !== undefined &&
      indexing.current() !== null &&
      host.current() === null &&
      store.session.openPermissionId === null &&
      store.session.state === "idle";
    // Tab from the conversation reaches the elicitation and indexing cards as it does a permission card.
    // The "Paseo is not running" card comes before any session, so nothing else is open with it;
    // over the session list it is drawn by the overlay instead (src/card/paseo.tsx `PaseoCardOverList`).
    const paseoDocked = () => paseo !== undefined && paseo.current() !== null && store.ui.overlay !== SESSION_LIST_OVERLAY;
    controller.setCardProbe(() => paseoDocked() || host.current() !== null || asking());
    onCleanup(() => controller.setCardProbe(null));
    return (
      <Show when={!paseoDocked()} fallback={<PaseoCard {...props} host={paseo!} />}>
        <Show when={host.current() !== null} fallback={<Show when={asking()} fallback={<PermissionCard {...props} />}><IndexingCard {...props} host={indexing!} /></Show>}>
          <ElicitationCard {...props} host={host} urlActions={urlActions} />
        </Show>
      </Show>
    );
  };
}

export interface Cards {
  /** The docked card block (the layout's `card` region). */
  readonly block: BlockComponent;
  /** For the session controller: answers `elicitation/create` and `elicitation/complete`, and
   *  makes `initialize` advertise the capability. */
  readonly elicitation: ElicitationHost;
  /** The turn is being cancelled: open elicitation requests are answered `cancel`. */
  cancel(): void;
}

/** The docked cards: the permission card, the elicitation card and the indexing card in one block.
 *  `urlActions`: how the elicitation card opens and copies a URL (the clipboard mode, and test
 *  stubs); `indexing`: the run's indexing host (src/card/indexing.tsx). */
export function createCards(urlActions: UrlActionOptions = {}, indexing?: IndexingHost, paseo?: PaseoCardHost): Cards {
  const host = createElicitationHost();
  return { block: createChromeCard(host, urlActions, indexing, paseo), elicitation: host, cancel: () => host.cancelAll() };
}
