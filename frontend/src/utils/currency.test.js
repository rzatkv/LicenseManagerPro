import {normalizeCurrency, formatAmount, formatPrice, formatFileSize} from "./currency";

const t = (key) => ({"currency.toman": "تومان", "currency.rial": "ریال"})[key] || key;

describe("system currency helpers", () => {
    it("normalizes unknown currencies to toman", () => {
        expect(normalizeCurrency("rial")).toBe("rial");
        expect(normalizeCurrency("toman")).toBe("toman");
        expect(normalizeCurrency("usd")).toBe("toman");
        expect(normalizeCurrency(undefined)).toBe("toman");
    });

    it("formats amounts with grouping, never converting", () => {
        expect(formatAmount(50000, "en")).toBe("50,000");
        expect(formatPrice(50000, "toman", "fa", t)).toContain("تومان");
        expect(formatPrice(50000, "rial", "fa", t)).toContain("ریال");
        // Same stored amount, only the label changes.
        expect(formatPrice(50000, "toman", "en", (k) => k)).toContain("50,000");
        expect(formatPrice(50000, "rial", "en", (k) => k)).toContain("50,000");
    });

    it("formats file sizes", () => {
        expect(formatFileSize(512, "en")).toBe("512 B");
        expect(formatFileSize(2048, "en")).toBe("2 KB");
        expect(formatFileSize(5 * 1024 * 1024, "en")).toBe("5 MB");
    });
});
