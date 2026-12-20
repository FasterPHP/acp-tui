// What the screen tells the overlays about itself (spec tui-palette "Every entry shows a key or a
// hint"): the text of the status row's `config` module as drawn now, which the palette's hint for
// the configuration's problems names. Provided by <App>; absent where an overlay is built without
// one (tests), where no module is drawn.
import { createContext, useContext } from "solid-js";

export interface ChromeContextValue {
  /** The `config` module's text as drawn (`config 2`), or null while no bar draws it. */
  readonly configModule: () => string | null;
}

export const ChromeContext = createContext<ChromeContextValue>();

export function useChrome(): ChromeContextValue | undefined {
  return useContext(ChromeContext);
}
