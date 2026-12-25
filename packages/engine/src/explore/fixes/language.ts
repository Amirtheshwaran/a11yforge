/** Works out which language a text is written in, or says nothing when it cannot tell. */

/** Alphabets that point to one language. Checked in order: Japanese also uses Chinese characters. */
const SCRIPTS: [string, RegExp][] = [
  ["ja", /[\p{Script=Hiragana}\p{Script=Katakana}]/gu],
  ["ko", /\p{Script=Hangul}/gu],
  ["zh", /\p{Script=Han}/gu],
  ["uk", /[їєґ]/giu],
  ["ru", /\p{Script=Cyrillic}/gu],
  ["el", /\p{Script=Greek}/gu],
  ["he", /\p{Script=Hebrew}/gu],
  ["fa", /[پچژگ]/gu],
  ["ar", /\p{Script=Arabic}/gu],
  ["th", /\p{Script=Thai}/gu],
  ["hi", /\p{Script=Devanagari}/gu],
  ["bn", /\p{Script=Bengali}/gu],
  ["pa", /\p{Script=Gurmukhi}/gu],
  ["gu", /\p{Script=Gujarati}/gu],
  ["ta", /\p{Script=Tamil}/gu],
  ["te", /\p{Script=Telugu}/gu],
  ["kn", /\p{Script=Kannada}/gu],
  ["ml", /\p{Script=Malayalam}/gu],
];

/** Everyday words that nearly every sentence in the language uses. */
const COMMON_WORDS: Record<string, string> = {
  en: "the and of to in is you that for are with on your have this we our can from be",
  es: "el la los las de que y en un una por con para su es del se usted como más",
  fr: "le la les de des et est vous une dans pour avec votre sur nous que qui pas au",
  de: "der die das und ist nicht sie mit ein eine für auf den von zu wir im des bei sich",
  pt: "o a os as de que e em um uma para com não você é do da dos sua mais",
  it: "il la gli le di che e un una per con non sono del della dei si da potete questa",
  nl: "de het een en van is op met voor niet zijn u te dat ze deze in aan kunt wij",
  sv: "och att det som en är på för med av till den har inte ett om vi du från eller",
  da: "og at det som en er på for med af til den har ikke et om vi du fra eller jeg",
  no: "og å det som en er på for med av til den har ikke et om vi du fra eller jeg",
  pl: "i w na z do się nie jest to że o jak dla po od za przez są oraz twój",
  tr: "ve bir bu için ile da de çok olarak daha ne gibi en var olan sizin",
  id: "dan yang di ini untuk dengan dari pada adalah ke anda tidak akan atau kami",
  vi: "và của là có cho không được trong một các người với này bạn chúng",
  ro: "și de la în cu pe care nu să din pentru este un mai sau",
  cs: "a v na je se že s z do to pro jsou nebo které vaše",
  hu: "a az és hogy nem egy is van meg ez vagy csak mint",
  fi: "ja on ei että se oli mutta kun myös tai ovat jos sekä",
};
const WORDS = Object.entries(COMMON_WORDS).map(([language, words]) => [language, new Set(words.split(" "))] as const);

export function guessLanguage(text: string): string | null {
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  if (letters === 0) return null;
  for (const [language, script] of SCRIPTS) {
    const found = text.match(script)?.length ?? 0;
    // Single letters such as "ї" only ever appear now and then.
    const enough = language === "uk" || language === "fa" ? 0.01 : 0.2;
    if (found >= 5 && found / letters >= enough) return language;
  }
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  const scores = WORDS.map(([language, common]) => [language, words.filter((word) => common.has(word)).length] as const)
    .sort((a, b) => b[1] - a[1]);
  const [best, second] = scores;
  if (best === undefined || best[1] < 4 || best[1] < (second?.[1] ?? 0) * 1.3) return null;
  return best[0];
}
