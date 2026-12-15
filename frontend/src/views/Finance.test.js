/**
 * Demo invoice PDF (audit fix): the static demo has no backend PDF
 * endpoint, so downloadPdf generates a valid PDF client-side via
 * buildDemoInvoicePdf instead of fetch()-ing a dead API URL.
 */
import {buildDemoInvoicePdf} from "./Finance";

async function blobText(blob) {
    if (typeof blob.text === "function") return blob.text();
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsText(blob);
    });
}

test("buildDemoInvoicePdf returns a valid PDF blob", async () => {
    const blob = buildDemoInvoicePdf({
        serial: "OFF-7", kind: "official", status: "unpaid",
        customer_name: "Ali (Test) \\ Co", total: 110000, currency: "toman",
    });
    expect(blob.type).toBe("application/pdf");
    const text = await blobText(blob);
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    expect(text).toContain("Invoice OFF-7");
    expect(text).toContain("Total: 110000 toman");
    // PDF string escaping: parens/backslash cannot break the stream.
    expect(text).toContain("Ali \\(Test\\) \\\\ Co");
    expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
    // xref offsets point at the objects they claim.
    const xrefStart = Number(text.match(/startxref\n(\d+)/)[1]);
    expect(text.slice(xrefStart, xrefStart + 4)).toBe("xref");
});

test("buildDemoInvoicePdf tolerates a sparse invoice row", async () => {
    const blob = buildDemoInvoicePdf({});
    const text = await blobText(blob);
    expect(text.startsWith("%PDF-")).toBe(true);
    expect(text).toContain("Demo invoice");
});
