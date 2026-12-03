import "server-only";

import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { DocumentKind } from "@/generated/prisma/enums";
import { env } from "@/lib/env";
import { resolveFileName } from "@/lib/file-name";
import { renderPdf } from "@/lib/pdf/render";
import { RESUME_MAX_BYTES } from "@/lib/resume-text";
import { loadSettings, saveSettings } from "@/lib/settings-data";

const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d] as const; // %PDF-

export type BaseResumeMode = "profile" | "uploaded";

export type UploadedBaseResumeMeta = {
  fileName: string;
  uploadedAt: string;
  sizeBytes: number;
};

export const baseResumePdfPath = () => path.join(env.DOSSIER_DATA_DIR, "base-resume.pdf");

/** True when the byte buffer starts with the standard `%PDF-` header. */
export function isPdfBytes(bytes: Uint8Array): boolean {
  if (bytes.length < PDF_SIGNATURE.length) return false;
  return PDF_SIGNATURE.every((byte, index) => bytes[index] === byte);
}

/** Sanitizes an uploaded PDF filename for safe headers and UI display. */
export function sanitizePdfFileName(raw: string | null | undefined): string {
  const base = path
    .basename((raw ?? "").trim())
    .replace(/[\r\n"<>|:*?\\/]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!base) return "base-resume.pdf";
  const withExt = base.toLowerCase().endsWith(".pdf") ? base : `${base}.pdf`;
  return withExt.length > 140 ? `${withExt.slice(0, 136).trimEnd()}.pdf` : withExt;
}

/** Validates raw bytes before saving an uploaded Base Resume PDF. */
export function validateBaseResumePdf(bytes: Uint8Array): { ok: true } | { ok: false; error: string } {
  if (bytes.length === 0) return { ok: false, error: "Choose a PDF file first." };
  if (bytes.length > RESUME_MAX_BYTES) {
    return { ok: false, error: "That PDF is over 5 MB. Export a smaller copy without heavy embedded images." };
  }
  if (!isPdfBytes(bytes)) {
    return { ok: false, error: "That file doesn't look like a valid PDF. Choose a .pdf resume file." };
  }
  return { ok: true };
}

/** Reads metadata for the uploaded Base Resume PDF if it exists on disk. */
export async function loadUploadedBaseResumeMeta(): Promise<UploadedBaseResumeMeta | null> {
  const [settings, fileStat] = await Promise.all([
    loadSettings(),
    stat(baseResumePdfPath()).catch(() => null),
  ]);
  if (!fileStat || !fileStat.isFile() || fileStat.size === 0) return null;
  return {
    fileName: sanitizePdfFileName(settings.uploadedBaseResumeName),
    uploadedAt: settings.uploadedBaseResumeAt ?? fileStat.mtime.toISOString(),
    sizeBytes: fileStat.size,
  };
}

/** Reads the raw uploaded Base Resume PDF bytes from disk, or null if absent. */
export async function readUploadedBaseResumePdf(): Promise<{ pdf: Uint8Array; fileName: string } | null> {
  const [settings, bytes] = await Promise.all([
    loadSettings(),
    readFile(baseResumePdfPath()).catch(() => null),
  ]);
  if (!bytes || !isPdfBytes(bytes)) return null;
  return {
    pdf: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    fileName: sanitizePdfFileName(settings.uploadedBaseResumeName),
  };
}

/** Stores an uploaded PDF as the active Base Resume in DOSSIER_DATA_DIR and updates settings. */
export async function saveUploadedBaseResumePdf(
  bytes: Uint8Array,
  originalFileName?: string | null,
): Promise<UploadedBaseResumeMeta> {
  const check = validateBaseResumePdf(bytes);
  if (!check.ok) throw new Error(check.error);

  const fileName = sanitizePdfFileName(originalFileName);
  const uploadedAt = new Date().toISOString();
  await mkdir(env.DOSSIER_DATA_DIR, { recursive: true });
  await writeFile(baseResumePdfPath(), bytes);
  await saveSettings({
    baseResumeMode: "uploaded",
    uploadedBaseResumeName: fileName,
    uploadedBaseResumeAt: uploadedAt,
  });
  return { fileName, uploadedAt, sizeBytes: bytes.length };
}

/** Deletes the uploaded Base Resume PDF from disk and switches back to the profile-built resume. */
export async function deleteUploadedBaseResumePdf(): Promise<void> {
  await rm(baseResumePdfPath(), { force: true });
  await saveSettings({
    baseResumeMode: "profile",
    uploadedBaseResumeName: null,
    uploadedBaseResumeAt: null,
  });
}

/**
 * Resolves the active Base Resume PDF for downloads (`/api/pdf?doc=base`) and cold email attachments:
 * - When `baseResumeMode === "uploaded"` and the uploaded PDF exists on disk, returns it directly (instant, zero Playwright render).
 * - Otherwise renders `/print/base` from the user's profile and active theme.
 */
export async function resolveBaseResumePdf(context: {
  name: string;
  company?: string;
  role?: string;
  date?: Date;
}): Promise<{ pdf: Uint8Array; fileName: string; source: BaseResumeMode }> {
  const settings = await loadSettings();
  if (settings.baseResumeMode === "uploaded") {
    const uploaded = await readUploadedBaseResumePdf();
    if (uploaded) {
      return { pdf: uploaded.pdf, fileName: uploaded.fileName, source: "uploaded" };
    }
  }
  const fileName = resolveFileName(settings.fileNamePattern, {
    name: context.name,
    company: context.company,
    role: context.role,
    doc: DocumentKind.RESUME,
    date: context.date ?? new Date(),
  });
  return {
    pdf: await renderPdf("/print/base"),
    fileName,
    source: "profile",
  };
}
