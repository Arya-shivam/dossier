import { NextResponse } from "next/server";

import {
  deleteUploadedBaseResumePdf,
  readUploadedBaseResumePdf,
  saveUploadedBaseResumePdf,
  validateBaseResumePdf,
} from "@/lib/base-resume-pdf";
import { RESUME_MAX_BYTES, RESUME_MESSAGES } from "@/lib/resume-text";
import { route } from "@/lib/route";

/**
 * Streams the user's uploaded Base Resume PDF inline for the embedded preview on `/resume`.
 */
export const GET = route(async () => {
  const uploaded = await readUploadedBaseResumePdf();
  if (!uploaded) {
    return NextResponse.json({ error: "No uploaded Base Resume PDF found." }, { status: 404 });
  }
  const encoded = encodeURIComponent(uploaded.fileName);
  return new NextResponse(Buffer.from(uploaded.pdf), {
    status: 200,
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="${uploaded.fileName.replace(/["\\]/g, "")}"; filename*=UTF-8''${encoded}`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
});

/**
 * Uploads a PDF file (up to 5 MB) as the user's Base Resume PDF.
 * Implemented as a route handler because Next.js Server Actions cap payloads at 1 MB.
 */
export const POST = route(async (request) => {
  if (Number(request.headers.get("content-length") ?? 0) > RESUME_MAX_BYTES + 65_536) {
    return NextResponse.json({ error: RESUME_MESSAGES.tooBig }, { status: 413 });
  }

  let bytes: Uint8Array;
  let fileName: string | null = null;
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("multipart/form-data")) {
    const form = await request.formData();
    const entry = form.get("file");
    if (!(entry instanceof File)) {
      return NextResponse.json({ error: "Choose a PDF file first." }, { status: 400 });
    }
    fileName = entry.name;
    bytes = new Uint8Array(await entry.arrayBuffer());
  } else {
    const rawHeaderName = request.headers.get("x-file-name");
    try {
      fileName = rawHeaderName ? decodeURIComponent(rawHeaderName) : null;
    } catch {
      fileName = rawHeaderName;
    }
    bytes = new Uint8Array(await request.arrayBuffer());
  }

  const check = validateBaseResumePdf(bytes);
  if (!check.ok) {
    return NextResponse.json({ error: check.error }, { status: 400 });
  }

  const saved = await saveUploadedBaseResumePdf(bytes, fileName);
  return NextResponse.json({ ok: true, ...saved });
});

/** Removes the uploaded Base Resume PDF and falls back to the profile-built resume. */
export const DELETE = route(async () => {
  await deleteUploadedBaseResumePdf();
  return NextResponse.json({ ok: true });
});
