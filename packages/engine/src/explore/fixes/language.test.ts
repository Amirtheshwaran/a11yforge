import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { guessLanguage } from "./language.js";

describe("guessLanguage", () => {
  const samples: Record<string, string> = {
    en: "The people of this town have been growing vegetables for years, and you can visit them with your family.",
    es: "Los vecinos de este pueblo cultivan verduras desde hace años y usted puede visitarlos con su familia para una comida.",
    fr: "Les habitants de cette ville cultivent des légumes depuis des années et vous pouvez les visiter avec votre famille.",
    de: "Die Menschen in dieser Stadt bauen seit Jahren Gemüse an, und Sie können sie mit der Familie besuchen.",
    pt: "Os moradores desta cidade cultivam legumes há anos e você pode visitá-los com a sua família para uma refeição.",
    it: "Gli abitanti di questa città coltivano verdure da anni e potete visitarli con la vostra famiglia per un pranzo.",
    nl: "De mensen in deze stad verbouwen al jaren groenten en u kunt ze met het hele gezin bezoeken voor een maaltijd.",
    ru: "Жители этого города много лет выращивают овощи, и вы можете навестить их всей семьёй.",
    ja: "この町の人々は長年野菜を育てています。ご家族で訪れることができます。",
    zh: "这个镇上的人们多年来一直种植蔬菜，您可以和家人一起参观。",
    ar: "يزرع سكان هذه المدينة الخضروات منذ سنوات ويمكنك زيارتهم مع عائلتك.",
    ko: "이 마을 사람들은 오랫동안 채소를 재배해 왔으며 가족과 함께 방문할 수 있습니다.",
    hi: "इस शहर के लोग वर्षों से सब्जियां उगा रहे हैं और आप अपने परिवार के साथ उनसे मिल सकते हैं।",
    ta: "இந்த நகர மக்கள் பல ஆண்டுகளாக காய்கறிகளை வளர்த்து வருகின்றனர்.",
  };
  for (const [language, text] of Object.entries(samples)) {
    it(`recognizes ${language}`, () => assert.equal(guessLanguage(text), language));
  }

  it("says nothing when the text is too short to tell", () => {
    assert.equal(guessLanguage("Home About Contact"), null);
    assert.equal(guessLanguage(""), null);
  });
});
