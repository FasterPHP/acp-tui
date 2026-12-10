// The user card's rows (spec tui-conversation "Sent messages wrapped as agent text"): the card is
// drawn from acp-tui's own wrap (user-card.ts) with no wrap of OpenTUI's, so the real card,
// mounted as `ItemView` draws it, must show exactly the shared wrap's rows, its Yoga height must
// equal `estimateHeight`, and a drag across its rows must copy the message's text. Over sample
// prompts (Japanese, Korean, full-width text, tabs, emoji, URLs, punctuation) and random texts
// rich in punctuation, at widths from 13 to 100. Needs the root bunfig `[test] preload`.
import { afterEach, describe, expect, test } from "bun:test";
import { testRender, useRenderer } from "@opentui/solid";
import { SyntaxStyle, type Renderable } from "@opentui/core";
import type { UserMessageItem } from "acp-model";
import { DEFAULT_GLYPHS } from "../../../src/conversation/glyphs.ts";
import { createSpinner, ItemView, type ItemContext } from "../../../src/conversation/items.tsx";
import { cardPadding } from "../../../src/conversation/markdown/context.ts";
import { drawnRows } from "../../../src/conversation/markdown/draw.ts";
import { setUrlElision } from "../../../src/conversation/markdown/elide.ts";
import { rowText } from "../../../src/conversation/markdown/types.ts";
import { linkInRow } from "../../../src/links/hit.ts";
import { userCardRows, userCardWidth } from "../../../src/conversation/user-card.ts";
import { estimateHeight } from "../../../src/conversation/window/heights.ts";
import { displayWidth } from "../../../src/layout/segments.ts";
import { projectItem } from "../../../src/selection/projection.ts";
import { hitRows, itemRows, textNodes } from "../../../src/selection/rows.ts";
import { createSessionStore, type SessionStore } from "../../../src/session/store.ts";
import { DEFAULT_THEME, markdownStyles, resolveTheme } from "../../../src/theme/index.ts";

const SAMPLES = [
  "Can you look at how src/Http/Router.php handles this and tell me what you find?",
  "The tests around tests/Unit/QueryBuilderTest.php are flaky. What is going on?",
  "a-very-long-hyphenated-word-that-keeps-going and some more words after it here",
  "path/with/slashes/that/is/longer/than/the/width/of/the/pane/for/sure ok",
  "日本語のテキスト and 中文字符 mixed with English words in one line here",
  "multiple   spaces   between   words   that   need   wrapping   somewhere   now",
  "emoji 😀 🚀 👍 ✅ and more words to wrap around the edge of it",
  "comma,separated,values,without,spaces,that,go,on,and,on,and,on",
  "two lines\nthe second one is a little longer than the first one is",
  "ends with spaces   ",
  "日本語の文章は単語の間に空白を入れないので、行の途中で折り返されます。",
  "한국어 문장은 단어 사이에 공백을 넣어서 씁니다 그리고 계속됩니다",
  "full-width ＡＢＣ１２３ and mixed English 混合 text in one line",
  "call foo(), then bar(x), ok?",
  "open https://example.com/docs/page today, then https://example.com/a/very/long/path/that/never/fits/in/a/row, ok",
  "tab\tseparated\tcolumns\tand a\tlonger\ttail of words",
  "a quote: \"read-only\" and 'and/or' (see the notes [1]) or « this »",
  "no break spaces keep 10 MB together",
  "first\n\n  indented after a blank line",
  "",
];

function randomTexts(n: number): string[] {
  const parts = ["word", "a", "longerword", "x", " ", "  ", "-", "/", ",", ".", "(", ")", "[", "]", "{", "}", "!", "?", ":", ";", '"', "'", "\\", "_", "=", "+", "@", "#", "😀", "é", "日本", "\n", "https://example.com/p"];
  let seed = 0x5eed_77;
  const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
  return Array.from({ length: n }, () => {
    let text = "";
    const length = 3 + (next() % 40);
    for (let k = 0; k < length; k++) text += parts[next() % parts.length];
    return text;
  });
}

const user = (id: string, text: string): UserMessageItem => ({ id, kind: "user_message", status: "final", origin: "self", text });

type Setup = Awaited<ReturnType<typeof testRender>>;
let setup: Setup | undefined;
let store: SessionStore | undefined;
afterEach(async () => {
  setUrlElision(false);
  await setup?.dispose();
  store?.dispose();
  setup = undefined;
  store = undefined;
});

/** The user cards of `items`, mounted as the conversation draws them in a `width`-column pane. */
async function mount(items: readonly UserMessageItem[], width: number, height = 40): Promise<Setup> {
  store = createSessionStore({ home: "/w" });
  const vm = store.conversation;
  const theme = resolveTheme(DEFAULT_THEME);
  const context = (style: SyntaxStyle): ItemContext => ({
    theme,
    glyphs: DEFAULT_GLYPHS,
    style,
    items: Object.fromEntries(items.map((item) => [item.id, item])),
    vm,
    spinner: createSpinner(),
    width: () => width,
    register() {},
    mouse: { pressItem() {}, pressHeader() {}, releaseHeader() {} },
  });
  setup = await testRender(
    () => {
      const ctx = context(SyntaxStyle.fromStyles(markdownStyles(theme), useRenderer().nativeScene));
      return (
        <box flexDirection="column" width={width}>
          {items.map((item) => (
            <ItemView id={item.id} margin={0} ctx={ctx} />
          ))}
        </box>
      );
    },
    { width, height, screenMode: "alternate-screen" },
  );
  await setup.flush();
  await setup.renderOnce();
  await setup.renderOnce();
  return setup;
}

const node = (s: Setup, id: string) => s.renderer.root.findDescendantById(`item:${id}`) as Renderable;
/** The card's text renderable (right of the bar and the padding). */
const cardText = (item: Renderable) => textNodes(item).find((t) => t.x - item.x >= 2 && t.plainText !== " ")!;

describe("the user card draws the shared wrap's rows, and its estimate is its height", () => {
  const texts = [...SAMPLES, ...randomTexts(200)];
  const items = texts.map((text, i) => user(`u${i}`, text));
  for (const width of [13, 23, 38, 40, 61, 63, 98, 100]) {
    test(`${width} columns`, async () => {
      const s = await mount(items, width);
      const wrap = userCardWidth(width, cardPadding().columns);
      const wrong: string[] = [];
      for (const item of items) {
        const n = node(s, item.id);
        const rows = userCardRows(item.text, wrap).map(rowText);
        const text = cardText(n);
        const drawn = text.plainText.split("\n");
        const real = n.getLayout().height;
        const estimate = estimateHeight(item, width, false);
        if (JSON.stringify(drawn) !== JSON.stringify(rows)) wrong.push(`${JSON.stringify(item.text)}: drawn ${JSON.stringify(drawn)}, wrap ${JSON.stringify(rows)}`);
        if (real !== estimate) wrong.push(`${JSON.stringify(item.text)}: height ${real}, estimate ${estimate}`);
        if (text.lineInfo.lineSources.length !== rows.length) wrong.push(`${JSON.stringify(item.text)}: ${text.lineInfo.lineSources.length} lines laid out, ${rows.length} rows`);
        if (rows.some((r) => displayWidth(r) > wrap)) wrong.push(`${JSON.stringify(item.text)}: a row wider than ${wrap}`);
      }
      expect(wrong).toEqual([]);
    });
  }

  test("the frame shows the rows, cell for cell", async () => {
    const width = 40;
    const sample = [user("a", SAMPLES[14]!), user("b", SAMPLES[0]!)];
    const s = await mount(sample, width);
    const frame = s.captureCharFrame().split("\n");
    const wrap = userCardWidth(width, cardPadding().columns);
    for (const item of sample) {
      const text = cardText(node(s, item.id));
      userCardRows(item.text, wrap).forEach((row, r) => {
        expect(frame[text.y + r]!.slice(text.x, text.x + displayWidth(rowText(row)))).toBe(rowText(row));
      });
    }
  });
});

describe("Sent messages wrapped as agent text", () => {
  test("Comma kept with its word: no row of the card starts with a comma at 23 columns", async () => {
    const item = user("u", "call foo(), then bar(x), ok?");
    const s = await mount([item], 23);
    const drawn = cardText(node(s, "u")).plainText.split("\n");
    expect(drawn.length).toBeGreaterThan(1);
    for (const row of drawn) expect(row.startsWith(",")).toBe(false);
  });

  test("Sent message URL: a URL that fits a row is shown whole", async () => {
    const url = "https://example.com/docs/page";
    const item = user("u", `open ${url} today`);
    // 30 columns of text: the URL (29) fits a row, but not after `open `.
    const width = 35;
    const s = await mount([item], width);
    const drawn = cardText(node(s, "u")).plainText.split("\n");
    expect(drawn).toContain(url);
    expect(drawn.join(" ")).toBe(item.text);
  });

  test("Selection over the new rows: a drag across three wrapped rows copies that text exactly", async () => {
    const item = user("u", "the quick brown fox jumps over the lazy dog, then (again) runs back over the hill to see https://example.com/x, ok?");
    const width = 30;
    const s = await mount([item], width);
    const n = node(s, "u");
    const projection = projectItem(item);
    const rows = itemRows(item, projection, n, { glyphs: DEFAULT_GLYPHS, expanded: false });
    const text = cardText(n);
    const drawn = text.plainText.split("\n");
    expect(drawn.length).toBeGreaterThanOrEqual(4);
    // From the second cell of the first row to the last cell of the third.
    const y0 = text.y - n.y;
    const start = hitRows(rows, text.x - n.x + 1, y0, projection.text.length);
    const end = hitRows(rows, text.x - n.x + displayWidth(drawn[2]!) - 1, y0 + 2, projection.text.length);
    const copied = projection.text.slice(start.from, end.to);
    expect(copied).toBe(`${drawn[0]!.slice(1)} ${drawn[1]} ${drawn[2]}`);
    expect(item.text.includes(copied)).toBe(true);
    // Every drawn cell maps onto the character drawn there.
    rows.spans.forEach((span, r) => {
      const row = drawn[r]!;
      for (let k = 0; k < span.from.length; k++) expect(projection.text.slice(span.from[k]!, span.to[k]!)).toBe(row[k]!);
    });
  });
});

describe("URLs in a sent message are links, as in agent text", () => {
  const LONG = "https://example.com/a/very/long/path/that/never/fits/in/a/row/of/the/card?query=string";

  test("a URL is a link span in markdown.link with the whole URL as its target, on every row it wraps over", async () => {
    const item = user("u", `see ${LONG} now`);
    const width = 40;
    const s = await mount([item], width);
    const text = cardText(node(s, "u"));
    const rows = drawnRows(text)!;
    expect(rows).toBeDefined();
    const linked = rows.flatMap((r) => r.spans.filter((sp) => sp.link));
    expect(linked.length).toBeGreaterThan(1);
    for (const sp of linked) {
      expect(sp.token).toBe("markdown.link");
      expect(sp.link!.href).toBe(LONG);
    }
    // The second row of the URL is a link to the whole URL too.
    const second = rows.findIndex((r, i) => i > 0 && r.spans.some((sp) => sp.link));
    expect(linkInRow(rows[second]!, 0)?.open).toBe(LONG);
    expect(linkInRow(rows[0]!, 0)).toBeNull();
  });

  test("a www. address links to http://www., a mailto: address is a mail link, and a ftp:// URL is plain text", async () => {
    const item = user("u", "www.example.com mailto:me@example.com ftp://example.com/f");
    const s = await mount([item], 100);
    const rows = drawnRows(cardText(node(s, "u")))!;
    const links = rows.flatMap((r) => r.spans.filter((sp) => sp.link).map((sp) => [sp.text, sp.link!.kind, sp.link!.open]));
    expect(links).toEqual([
      ["www.example.com", "web", "http://www.example.com/"],
      ["mailto:me@example.com", "mail", "mailto:me@example.com"],
    ]);
  });

  test("where the terminal detects URLs (elision on), a long URL is drawn elided on one row, the estimate stays the height, and a drag copies the full URL", async () => {
    setUrlElision(true);
    const item = user("u", `see ${LONG} now`);
    const width = 40;
    const s = await mount([item], width);
    const n = node(s, "u");
    const text = cardText(n);
    const drawn = text.plainText.split("\n");
    const urlRow = drawn.findIndex((r) => r.includes("…"));
    expect(urlRow).toBeGreaterThanOrEqual(0);
    expect(drawn[urlRow]).toStartWith("example.com/");
    expect(drawn.join(" ")).not.toContain("https://");
    expect(drawn.filter((r) => r.includes("example.com"))).toHaveLength(1);
    expect(n.getLayout().height).toBe(estimateHeight(item, width, false));
    expect(drawn).toEqual(userCardRows(item.text, userCardWidth(width, cardPadding().columns)).map(rowText));
    // The elided span projects the full URL: copying the card gives the message as sent.
    const projection = projectItem(item);
    const rows = itemRows(item, projection, n, { glyphs: DEFAULT_GLYPHS, expanded: false });
    const y0 = text.y - n.y;
    const start = hitRows(rows, text.x - n.x, y0, projection.text.length);
    const last = drawn.length - 1;
    const end = hitRows(rows, text.x - n.x + displayWidth(drawn[last]!) - 1, y0 + last, projection.text.length);
    expect(projection.text.slice(start.from, end.to)).toBe(item.text);
    // And the whole URL row is a link to the full URL.
    expect(linkInRow(drawnRows(text)![urlRow]!, 3)?.open).toBe(LONG);
  });

  test("with elision on, every sample's estimate is still its height", async () => {
    setUrlElision(true);
    const texts = [...SAMPLES, ...randomTexts(100), `x ${LONG}`, `${LONG}, ${LONG}`];
    const items = texts.map((text, i) => user(`e${i}`, text));
    for (const width of [13, 23, 40, 63]) {
      const s = await mount(items, width);
      const wrap = userCardWidth(width, cardPadding().columns);
      const wrong: string[] = [];
      for (const item of items) {
        const n = node(s, item.id);
        const rows = userCardRows(item.text, wrap).map(rowText);
        const drawn = cardText(n).plainText.split("\n");
        if (JSON.stringify(drawn) !== JSON.stringify(rows)) wrong.push(`${width} ${JSON.stringify(item.text)}: drawn ${JSON.stringify(drawn)}, wrap ${JSON.stringify(rows)}`);
        if (n.getLayout().height !== estimateHeight(item, width, false)) wrong.push(`${width} ${JSON.stringify(item.text)}: height`);
      }
      expect(wrong).toEqual([]);
      await setup?.dispose();
      store?.dispose();
      setup = undefined;
      store = undefined;
    }
  });
});
