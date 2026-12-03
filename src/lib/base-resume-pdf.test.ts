import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ env: { DOSSIER_DATA_DIR: "/tmp/dossier-test" } }));
vi.mock("@/lib/pdf/render", () => ({ renderPdf: vi.fn() }));
vi.mock("@/lib/settings-data", () => ({ loadSettings: vi.fn(), saveSettings: vi.fn() }));

import { isPdfBytes, sanitizePdfFileName, validateBaseResumePdf } from "./base-resume-pdf";

describe("base resume PDF helpers", () => {
  it("detects valid %PDF- magic headers", () => {
    expect(isPdfBytes(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]))).toBe(true);
    expect(isPdfBytes(new Uint8Array([0x50, 0x4b, 0x03, 0x04]))).toBe(false);
    expect(isPdfBytes(new Uint8Array([]))).toBe(false);
  });

  it("sanitizes filenames and preserves .pdf extension", () => {
    expect(sanitizePdfFileName("C:\\Users\\arya\\Arya_Resume_2026.pdf")).toBe("Arya_Resume_2026.pdf");
    expect(sanitizePdfFileName("../../evil/my resume")).toBe("my resume.pdf");
    expect(sanitizePdfFileName("   ")).toBe("base-resume.pdf");
  });

  it("validates empty, non-PDF, and oversized payloads", () => {
    expect(validateBaseResumePdf(new Uint8Array([]))).toMatchObject({ ok: false });
    expect(validateBaseResumePdf(new Uint8Array([1, 2, 3, 4, 5]))).toMatchObject({ ok: false });
    expect(validateBaseResumePdf(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]))).toEqual({ ok: true });
    const huge = new Uint8Array(5 * 1024 * 1024 + 10);
    huge.set([0x25, 0x50, 0x44, 0x46, 0x2d], 0);
    expect(validateBaseResumePdf(huge)).toMatchObject({ ok: false });
  });
});
