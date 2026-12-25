import type { CDPSession, Page } from "playwright";

/** Finds which of the page's own style rules sets something, through the browser's developer tools. */

export interface StyleSource {
  /** The part of the rule's selector that matches this element. */
  selector: string;
  /** The declaration as written, for example "color: var(--muted)". */
  declaration: string;
  important: boolean;
  /** For example "site.css, line 12". */
  where: string;
  /** Screen sizes or settings the rule is limited to. */
  media: string;
  /** 0 when the rule is for the element itself, 1 for the one around it, and so on. */
  level: number;
}

interface CssProperty { name: string; value: string; text?: string; important?: boolean; disabled?: boolean; parsedOk?: boolean }
interface CssStyle { cssProperties: CssProperty[]; range?: { startLine: number; startColumn: number } }
interface RuleMatch {
  rule: { origin: string; styleSheetId?: string; selectorList: { selectors: { text: string }[] }; style: CssStyle; media?: { text: string; source: string }[] };
  matchingSelectors: number[];
}
interface MatchedStyles { inlineStyle?: CssStyle; matchedCSSRules?: RuleMatch[]; inherited?: { inlineStyle?: CssStyle; matchedCSSRules: RuleMatch[] }[] }
interface SheetHeader { styleSheetId: string; sourceURL: string; isInline: boolean; startLine: number }

export class StyleReader {
  private readonly sheets = new Map<string, SheetHeader>();

  private constructor(private readonly session: CDPSession) {}

  static async open(page: Page): Promise<StyleReader> {
    const session = await page.context().newCDPSession(page);
    const reader = new StyleReader(session);
    session.on("CSS.styleSheetAdded", ({ header }: { header: SheetHeader }) => reader.sheets.set(header.styleSheetId, header));
    await session.send("DOM.enable");
    await session.send("CSS.enable");
    await session.send("DOM.getDocument", { depth: 0 });
    return reader;
  }

  async close(): Promise<void> {
    await this.session.detach().catch(() => undefined);
  }

  /**
   * The rule that decides one of these properties for an element, or null when
   * none of the page's rules does. `inherit` also looks at the elements around it.
   */
  async find(id: number, properties: string[], options: { inherit?: boolean; focused?: boolean } = {}): Promise<StyleSource | null> {
    const { result } = await this.session.send("Runtime.evaluate", { expression: `window.__a11yforge.byId(${id})` });
    if (result.objectId === undefined) return null;
    const { nodeId } = await this.session.send("DOM.requestNode", { objectId: result.objectId });
    if (nodeId === 0) return null;
    if (options.focused === true) await this.session.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["focus", "focus-visible"] });
    const styles = (await this.session.send("CSS.getMatchedStylesForNode", { nodeId })) as unknown as MatchedStyles;
    if (options.focused === true) await this.session.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [] });
    const levels = [styles, ...(options.inherit === true ? styles.inherited ?? [] : [])];
    for (const [level, { inlineStyle, matchedCSSRules }] of levels.entries()) {
      const found = this.winner(matchedCSSRules ?? [], properties);
      const isInline = inlineStyle !== undefined && this.declared(inlineStyle, properties) !== null;
      if (isInline && found?.important !== true) return null;
      if (found !== null) return { ...found, level };
    }
    return null;
  }

  private declared(style: CssStyle, properties: string[]): CssProperty | null {
    return style.cssProperties.filter((property) => properties.includes(property.name) && property.text !== undefined && property.disabled !== true && property.parsedOk !== false).at(-1) ?? null;
  }

  private winner(matches: RuleMatch[], properties: string[]): Omit<StyleSource, "level"> | null {
    // The browser lists rules from weakest to strongest; !important beats all others.
    const candidates = matches.filter(({ rule }) => rule.origin === "regular")
      .flatMap((match) => {
        const property = this.declared(match.rule.style, properties);
        return property === null ? [] : [{ match, property }];
      }).reverse();
    const best = candidates.find(({ property }) => property.important === true) ?? candidates[0];
    if (best === undefined) return null;
    const { rule, matchingSelectors } = best.match;
    const selector = matchingSelectors.map((index) => rule.selectorList.selectors[index]?.text ?? "").filter(Boolean).join(", ");
    if (selector === "") return null;
    return {
      selector,
      declaration: `${best.property.name}: ${best.property.value}`,
      important: best.property.important === true,
      where: this.whereIs(rule),
      media: (rule.media ?? []).filter((entry) => entry.source === "mediaRule").map((entry) => entry.text).join(" and "),
    };
  }

  private whereIs(rule: RuleMatch["rule"]): string {
    const header = rule.styleSheetId === undefined ? undefined : this.sheets.get(rule.styleSheetId);
    if (header === undefined) return "the page's styles";
    if (header.isInline || header.sourceURL === "") return "a style block in the page";
    const file = header.sourceURL.split(/[?#]/)[0]?.split("/").at(-1) || header.sourceURL;
    const { range } = rule.style;
    // In a compressed file everything is on one line, so a line number says nothing.
    return range === undefined || range.startColumn > 300 ? file : `${file}, line ${range.startLine + 1}`;
  }
}
