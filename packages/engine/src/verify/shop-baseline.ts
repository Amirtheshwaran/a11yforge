const expectedRules = ["button-name", "color-contrast", "image-alt", "label"];

export function checkShopBaseline(ruleIds: readonly string[]) {
  const actual = new Set(ruleIds);
  const missing = expectedRules.filter((id) => !actual.has(id));
  const unexpected = [...actual].filter((id) => !expectedRules.includes(id)).sort();
  const countMatches = ruleIds.length === expectedRules.length;
  return {
    expectedCount: expectedRules.length,
    missing,
    unexpected,
    matched: countMatches && missing.length === 0 && unexpected.length === 0,
  };
}
