import {jibitDisplayValue, jibitFaDigits} from "./jibitDisplay";

describe("jibitDisplayValue (Reza 2026-12-15)", () => {
    test("birth date slashes + Persian digits in fa", () => {
        expect(jibitDisplayValue("birthDate", "13600331", "fa"))
            .toBe("۱۳۶۰/۰۳/۳۱");
        expect(jibitDisplayValue("birthDate", 14050924, "fa"))
            .toBe("۱۴۰۵/۰۹/۲۴");
        expect(jibitDisplayValue("registerDate", "13900101", "fa"))
            .toBe("۱۳۹۰/۰۱/۰۱");
    });
    test("all returned numbers Persian digits in fa", () => {
        expect(jibitDisplayValue("nationalCode", "0012345678", "fa"))
            .toBe("۰۰۱۲۳۴۵۶۷۸");
        expect(jibitDisplayValue("mobileNumber", "09123456789", "fa"))
            .toBe("۰۹۱۲۳۴۵۶۷۸۹");
        expect(jibitDisplayValue("address", "پلاک 12 طبقه 3", "fa"))
            .toBe("پلاک ۱۲ طبقه ۳");
    });
    test("English UI keeps Latin digits, dates still slashed", () => {
        expect(jibitDisplayValue("birthDate", "13600331", "en"))
            .toBe("1360/03/31");
        expect(jibitDisplayValue("nationalCode", "0012345678", "en"))
            .toBe("0012345678");
        expect(jibitFaDigits("123", "en")).toBe("123");
    });
    test("empty stays dash", () => {
        expect(jibitDisplayValue("birthDate", "", "fa")).toBe("—");
        expect(jibitDisplayValue("x", null, "fa")).toBe("—");
    });
});
