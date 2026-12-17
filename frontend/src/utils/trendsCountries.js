// Google Trends country list.
//
// The selector must offer every geo the backend accepts, not just
// the 193 countries that have province/city data in locations.js
// (that dataset is for the weather picker). The embedded code set
// below is exactly the backend's valid set: the 249 ISO 3166-1
// alpha-2 codes in backend/services/geoip.py COUNTRIES plus XK
// (Kosovo, which Google Trends also accepts) = 250 codes. The
// empty-string Worldwide option is added by the selector itself,
// so the full selector has 250 countries + Worldwide.
//
// Names: locations.js fa/en names win where that dataset has the
// country (its established Persian names); every other code is
// localized with Intl.DisplayNames in fa and en. Both languages
// are always returned (nameEn/nameFa) so the searchable selector
// matches a country typed in either language, whichever UI
// language is active.

import {getCountries} from "./locations";

export const TRENDS_COUNTRY_CODES = Object.freeze((
    "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ " +
    "BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS " +
    "BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN " +
    "CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE " +
    "EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF " +
    "GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM " +
    "HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM " +
    "JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC " +
    "LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK " +
    "ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA " +
    "NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG " +
    "PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW " +
    "SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS " +
    "ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO " +
    "TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI " +
    "VN VU WF WS XK YE YT ZA ZM ZW"
).split(" "));

// XK is not an ISO code; pin its names so they never depend on
// the runtime's Intl data (older engines return the raw code).
const NAME_OVERRIDES = {
    XK: {en: "Kosovo", fa: "کوزوو"},
};

function intlName(code, lang) {
    try {
        const name = new Intl.DisplayNames([lang], {type: "region"})
            .of(code);
        return name && name !== code ? name : "";
    } catch (e) {
        return "";
    }
}

/**
 * All 250 Trends countries as {code, name, nameEn, nameFa},
 * `name` in the requested UI language, sorted by that name.
 */
export function getTrendsCountries(lang) {
    const uiLang = lang === "fa" ? "fa" : "en";
    const enByCode = Object.fromEntries(
        getCountries("en").map((c) => [c.code, c.name]));
    const faByCode = Object.fromEntries(
        getCountries("fa").map((c) => [c.code, c.name]));
    const collator = new Intl.Collator(uiLang);
    return TRENDS_COUNTRY_CODES.map((code) => {
        const override = NAME_OVERRIDES[code] || {};
        const nameEn = override.en || enByCode[code]
            || intlName(code, "en") || code;
        const nameFa = override.fa || faByCode[code]
            || intlName(code, "fa") || nameEn;
        return {code, nameEn, nameFa,
            name: uiLang === "fa" ? nameFa : nameEn};
    }).sort((a, b) => collator.compare(a.name, b.name)
        || a.code.localeCompare(b.code));
}
