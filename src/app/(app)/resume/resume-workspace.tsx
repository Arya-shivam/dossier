"use client";

import { FileText, Sparkles, Trash2, Upload, X } from "lucide-react";
import Link from "next/link";
import { Dialog } from "radix-ui";
import { useEffect, useId, useRef, useState } from "react";

import { DocumentPreview } from "@/components/documents/document-preview";
import { DownloadPdfButton } from "@/components/documents/download-pdf-button";
import { ResumeDocument } from "@/components/documents/resume-document";
import { PageHeader } from "@/components/page-header";
import { toast, toastResult } from "@/components/toast";
import { Button, buttonClassName } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { PaperSize } from "@/generated/prisma/enums";
import type { BaseResumeMode, UploadedBaseResumeMeta } from "@/lib/base-resume-pdf";
import { cn } from "@/lib/cn";
import type { ProfileData } from "@/lib/profile";
import { saveFile } from "@/lib/save-file";
import { pagesInWords } from "@/lib/settings";
import { parseThemeFile, themeFile, themeFileName } from "@/lib/theme-file";
import { PAPER_SIZES, type ThemeData } from "@/lib/themes";

import { deleteTheme, duplicateTheme, importTheme, saveTheme, setBaseResumeMode, setBaseTheme } from "./actions";
import { draftFrom, ThemeBuilder, type ThemeDraft } from "./theme-builder";
import { ThemePicker } from "./theme-picker";

export type ResumeWorkspaceProps = {
  profile: ProfileData;
  themes: ThemeData[];
  /** How many applications' documents use each theme, by id (E5-7). */
  usage: Record<string, number>;
  baseThemeId: string;
  paper: PaperSize;
  includeReferences: boolean;
  /** Settings → "Resume length" (SET-9): the most pages a tailored resume may have, or null for no limit. */
  maxPages: number | null;
  /** Settings → "Base resume language", for its headings and dates; null for English. */
  language: string | null;
  /** Metadata for an uploaded Base Resume PDF stored on disk, if present. */
  uploadedPdf?: UploadedBaseResumeMeta | null;
  /** Which Base Resume source is currently active for downloads & cold email attachments. */
  baseResumeMode?: BaseResumeMode;
  /** Whether an AI provider is configured for extracting PDF content into Profile. */
  aiReady?: boolean;
};

type Panel = "themes" | "customize";
type PdfImportAction = "direct" | "extract";

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * The Base resume screen: either a live preview of the profile in the chosen
 * theme, or a directly imported PDF resume (with optional AI profile extraction).
 */
export function ResumeWorkspace({
  profile,
  themes: initialThemes,
  usage,
  baseThemeId,
  paper,
  includeReferences,
  maxPages,
  language,
  uploadedPdf: initialUploadedPdf = null,
  baseResumeMode: initialMode = "profile",
  aiReady = false,
}: ResumeWorkspaceProps) {
  const [themes, setThemes] = useState(initialThemes);
  const [baseId, setBaseId] = useState(baseThemeId);
  const [panel, setPanel] = useState<Panel>("themes");
  const [draft, setDraft] = useState<ThemeDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<ThemeData | null>(null);
  const [uploadedPdf, setUploadedPdf] = useState<UploadedBaseResumeMeta | null>(initialUploadedPdf);
  const [mode, setMode] = useState<BaseResumeMode>(initialUploadedPdf ? initialMode : "profile");
  const [pdfVersion, setPdfVersion] = useState(1);
  const [importOpen, setImportOpen] = useState(false);
  const [importFileChoice, setImportFileChoice] = useState<File | null>(null);
  const [importAction, setImportAction] = useState<PdfImportAction>("direct");
  const [alsoExtractProfile, setAlsoExtractProfile] = useState(false);
  const [importingPdf, setImportingPdf] = useState(false);
  const [removingPdf, setRemovingPdf] = useState(false);
  const [confirmRemovePdf, setConfirmRemovePdf] = useState(false);
  const pdfInputId = useId();

  // The last base theme the server confirmed, to go back to if a save fails,
  // and the last one picked, so an older failure doesn't undo a newer pick.
  const savedId = useRef(baseThemeId);
  const pickedId = useRef(baseThemeId);

  const base = themes.find((entry) => entry.id === baseId) ?? themes[0];
  const theme: ThemeData = draft ? { ...draft, id: draft.id ?? "draft", builtIn: false } : base;
  const empty =
    !profile.basics.name.trim() &&
    profile.experience.length === 0 &&
    profile.projects.length === 0 &&
    profile.education.length === 0 &&
    profile.skills.length === 0;

  // E11-3: opening or leaving the builder replaces the panel's controls, so
  // focus follows: to the theme's name, or back to the theme in use.
  const panelArea = useRef<HTMLElement>(null);
  const movedPanel = useRef(false);
  useEffect(() => {
    if (!movedPanel.current) return;
    movedPanel.current = false;
    // A frame later: the tab's content mounts after this render.
    const frame = requestAnimationFrame(() =>
      panelArea.current?.querySelector<HTMLElement>(panel === "customize" ? "input" : "[data-in-use]")?.focus(),
    );
    return () => cancelAnimationFrame(frame);
  }, [panel]);

  /** Switches panels; `moveFocus` when the control used goes away with the old panel. */
  const openPanel = (next: Panel, moveFocus = false) => {
    movedPanel.current = moveFocus;
    // Customize starts from the theme in use; leaving it discards the draft.
    setDraft(next === "customize" ? (draft ?? draftFrom(base)) : null);
    setPanel(next);
  };

  const selectTheme = async (id: string) => {
    if (id === baseId) return;
    setBaseId(id);
    pickedId.current = id;
    const result = toastResult(await setBaseTheme({ id }));
    if (result.ok) savedId.current = id;
    else if (pickedId.current === id) setBaseId(savedId.current);
  };

  /** A new custom theme, now the base theme: from a copy or an imported file. */
  const addTheme = (added: ThemeData) => {
    setThemes((current) => [...current, added]);
    setBaseId(added.id);
    savedId.current = pickedId.current = added.id;
  };

  // E5-7: what can be done with the theme in use.
  const duplicate = async () => {
    const result = toastResult(await duplicateTheme({ id: base.id }));
    if (result.ok) addTheme(result.data);
  };

  const exportFile = () =>
    saveFile(new Blob([JSON.stringify(themeFile(base), null, 2)], { type: "application/json" }), themeFileName(base));

  const importFile = async (file: File) => {
    if (file.size > 100_000) return toast("That file is too big to be a Dossier theme.");
    let json: unknown;
    try {
      json = JSON.parse(await file.text());
    } catch {
      return toast("That file isn't a Dossier theme.");
    }
    // Checked here for a quick answer, and again on the server.
    const read = parseThemeFile(json);
    if (!read.ok) return toast(read.error);
    const result = toastResult(await importTheme({ file: json }));
    if (result.ok) addTheme(result.data);
  };

  const remove = async (theme: ThemeData) => {
    const result = toastResult(await deleteTheme({ id: theme.id }));
    if (!result.ok) return;
    setThemes((current) => current.filter((entry) => entry.id !== theme.id));
    setBaseId(result.data.baseThemeId);
    savedId.current = pickedId.current = result.data.baseThemeId;
    // Its Delete button is gone with it: focus goes to the theme in use now.
    requestAnimationFrame(() => panelArea.current?.querySelector<HTMLElement>("[data-in-use]")?.focus());
  };

  const saveDraft = async () => {
    if (!draft) return;
    setSaving(true);
    const result = toastResult(await saveTheme(draft));
    setSaving(false);
    if (!result.ok) return;
    const saved = result.data;
    setThemes((current) =>
      current.some((entry) => entry.id === saved.id)
        ? current.map((entry) => (entry.id === saved.id ? saved : entry))
        : [...current, saved],
    );
    setBaseId(saved.id);
    savedId.current = pickedId.current = saved.id;
    openPanel("themes", true);
  };

  const switchMode = async (next: BaseResumeMode) => {
    if (next === mode) return;
    const previous = mode;
    setMode(next);
    const result = toastResult(await setBaseResumeMode({ mode: next }));
    if (!result.ok) setMode(previous);
  };

  const startProfileExtraction = async (file: File): Promise<boolean> => {
    const response = await fetch("/api/profile/import", {
      method: "POST",
      body: file,
      headers: { "content-type": file.type || "application/pdf" },
    });
    const body = (await response.json().catch(() => null)) as { jobId?: string; error?: string } | null;
    if (!response.ok || !body?.jobId) {
      toast(body?.error ?? "Couldn't read that PDF resume.");
      return false;
    }
    window.location.assign(`/profile/import?job=${encodeURIComponent(body.jobId)}`);
    return true;
  };

  const submitPdfImport = async () => {
    if (!importFileChoice) return toast("Choose a PDF file first.");
    setImportingPdf(true);
    try {
      if (importAction === "extract") {
        await startProfileExtraction(importFileChoice);
        return;
      }

      const response = await fetch("/api/resume/pdf", {
        method: "POST",
        body: importFileChoice,
        headers: {
          "content-type": "application/pdf",
          "x-file-name": encodeURIComponent(importFileChoice.name),
        },
      });
      const body = (await response.json().catch(() => null)) as
        | { ok?: boolean; fileName?: string; uploadedAt?: string; sizeBytes?: number; error?: string }
        | null;
      if (!response.ok || !body?.ok || !body.fileName || !body.uploadedAt || typeof body.sizeBytes !== "number") {
        toast(body?.error ?? "Couldn't save that PDF resume.");
        return;
      }

      setUploadedPdf({ fileName: body.fileName, uploadedAt: body.uploadedAt, sizeBytes: body.sizeBytes });
      setMode("uploaded");
      setPdfVersion((v) => v + 1);
      setImportOpen(false);
      toast(`Imported “${body.fileName}” as your Base Resume PDF.`);

      if (alsoExtractProfile && aiReady) {
        await startProfileExtraction(importFileChoice);
      }
      setImportFileChoice(null);
    } catch {
      toast("Couldn't upload that PDF right now.");
    } finally {
      setImportingPdf(false);
    }
  };

  const extractCurrentUploadedPdf = async () => {
    if (!aiReady) {
      toast("Choose an AI provider in Settings → AI provider first.");
      return;
    }
    setImportingPdf(true);
    try {
      const pdfRes = await fetch(`/api/resume/pdf?v=${pdfVersion}`);
      if (!pdfRes.ok) {
        toast("Couldn't read the uploaded PDF.");
        return;
      }
      const blob = await pdfRes.blob();
      const file = new File([blob], uploadedPdf?.fileName ?? "base-resume.pdf", { type: "application/pdf" });
      await startProfileExtraction(file);
    } catch {
      toast("Couldn't start AI profile extraction.");
    } finally {
      setImportingPdf(false);
    }
  };

  const removeUploadedPdf = async () => {
    setRemovingPdf(true);
    try {
      const response = await fetch("/api/resume/pdf", { method: "DELETE" });
      if (!response.ok) {
        toast("Couldn't remove the uploaded PDF.");
        return;
      }
      setUploadedPdf(null);
      setMode("profile");
      setConfirmRemovePdf(false);
      toast("Removed uploaded PDF. Using your profile-built resume.");
    } catch {
      toast("Couldn't remove the uploaded PDF.");
    } finally {
      setRemovingPdf(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Base resume"
        description={
          mode === "uploaded" && uploadedPdf
            ? "Using your imported PDF resume directly for downloads and Cold Email attachments."
            : "Built straight from your profile. Every new application starts from this one, then gets tailored to the job."
        }
        actions={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setImportFileChoice(null);
                setImportAction("direct");
                setAlsoExtractProfile(false);
                setImportOpen(true);
              }}
            >
              <Upload size={14} className="mr-1.5" aria-hidden="true" />
              Import PDF
            </Button>
            <Link href="/profile" className={buttonClassName("secondary")}>
              Edit profile
            </Link>
            <DownloadPdfButton href="/api/pdf?doc=base">Download PDF</DownloadPdfButton>
          </>
        }
      />

      {uploadedPdf && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line bg-paper px-6 py-2.5 sm:px-8 lg:px-10">
          <div className="inline-flex items-center gap-1 rounded-control border border-line-field bg-card p-0.5" role="group" aria-label="Base resume source">
            <button
              type="button"
              aria-pressed={mode === "uploaded"}
              onClick={() => void switchMode("uploaded")}
              className={cn(
                "rounded-[4px] px-3 py-1 text-xs font-medium transition-colors",
                mode === "uploaded" ? "bg-selected text-ink" : "text-muted hover:text-ink",
              )}
            >
              Uploaded PDF ({uploadedPdf.fileName})
            </button>
            <button
              type="button"
              aria-pressed={mode === "profile"}
              onClick={() => void switchMode("profile")}
              className={cn(
                "rounded-[4px] px-3 py-1 text-xs font-medium transition-colors",
                mode === "profile" ? "bg-selected text-ink" : "text-muted hover:text-ink",
              )}
            >
              Profile resume
            </button>
          </div>
          <span className="text-meta text-muted">
            {mode === "uploaded"
              ? "Active for Download PDF and Cold Email attachments."
              : "Active for Download PDF and Cold Email attachments (your uploaded PDF is kept if you switch back)."}
          </span>
        </div>
      )}

      {mode === "uploaded" && uploadedPdf ? (
        <div className="@container flex flex-1 flex-wrap border-t border-line">
          <div className="flex min-w-0 flex-[3_1_520px] flex-col gap-3 bg-canvas p-6 sm:p-8">
            <div className="flex flex-wrap items-center justify-between gap-2 text-meta text-muted">
              <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                <FileText size={14} aria-hidden="true" />
                {uploadedPdf.fileName}
              </span>
              <span>{formatFileSize(uploadedPdf.sizeBytes)}</span>
            </div>
            <div className="min-h-[760px] w-full flex-1 overflow-hidden rounded-card border border-line-card bg-card shadow-sm">
              <iframe
                key={pdfVersion}
                src={`/api/resume/pdf?v=${pdfVersion}`}
                title={`Uploaded base resume: ${uploadedPdf.fileName}`}
                className="h-[780px] w-full border-0"
              />
            </div>
          </div>

          <aside
            aria-label="Uploaded PDF options"
            className="flex flex-[1_0_300px] flex-col gap-5 border-t border-line bg-paper px-7 pt-7 pb-12 @min-[780px]:border-t-0 @min-[780px]:border-l"
          >
            <div className="flex flex-col gap-1">
              <h2 className="text-card font-semibold text-ink">Imported PDF resume</h2>
              <p className="text-meta text-muted">
                Stored locally in your Almanac data folder and used whenever you download your Base Resume or attach it to a Cold Email.
              </p>
            </div>

            <dl className="flex flex-col gap-2 rounded-card border border-line-card bg-card p-4 text-meta">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted">File</dt>
                <dd className="truncate font-medium text-ink">{uploadedPdf.fileName}</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted">Size</dt>
                <dd className="tabular-nums text-ink">{formatFileSize(uploadedPdf.sizeBytes)}</dd>
              </div>
            </dl>

            <div className="flex flex-col gap-2.5">
              <Button
                variant="secondary"
                onClick={() => {
                  setImportFileChoice(null);
                  setImportAction("direct");
                  setAlsoExtractProfile(false);
                  setImportOpen(true);
                }}
              >
                <Upload size={14} className="mr-1.5" aria-hidden="true" />
                Replace PDF
              </Button>
              <Button
                variant="secondary"
                disabled={importingPdf || !aiReady}
                onClick={() => void extractCurrentUploadedPdf()}
                title={aiReady ? "Use AI to fill your Profile from this PDF" : "Configure an AI provider in Settings first"}
              >
                <Sparkles size={14} className="mr-1.5" aria-hidden="true" />
                {importingPdf ? "Starting extraction…" : "Extract into Profile (AI)"}
              </Button>
              <Button variant="text" onClick={() => void switchMode("profile")}>
                Switch to Profile resume
              </Button>
              <Button
                variant="danger-outline"
                disabled={removingPdf}
                onClick={() => setConfirmRemovePdf(true)}
              >
                <Trash2 size={14} className="mr-1.5" aria-hidden="true" />
                Remove uploaded PDF
              </Button>
            </div>
          </aside>
        </div>
      ) : (
        <div className="@container flex flex-1 flex-wrap border-t border-line">
          <DocumentPreview
            label={theme.name}
            meta={(pages) => `${PAPER_SIZES[paper].label} · ${pages} ${pages === 1 ? "page" : "pages"}`}
            notice={(pages) =>
              empty ? (
                // E11-4: an empty page needs a way forward.
                <p role="note" className="rounded-card bg-card px-4 py-2.5 text-meta text-muted">
                  Your resume fills in from your profile. Add your name and a role or two, and it takes shape here.{" "}
                  <Link href="/profile" className="text-ink underline underline-offset-2">
                    Go to your profile
                  </Link>{" "}
                  or{" "}
                  <button
                    type="button"
                    onClick={() => {
                      setImportFileChoice(null);
                      setImportAction("direct");
                      setImportOpen(true);
                    }}
                    className="cursor-pointer font-medium text-ink underline underline-offset-2"
                  >
                    import a PDF resume
                  </button>
                  .
                </p>
              ) : (
                maxPages !== null &&
                pages > maxPages && (
                  <p role="note" className="rounded-card bg-warning-surface px-4 py-2.5 text-meta text-warning">
                    Your base resume runs over {pagesInWords(maxPages)}. Tailored resumes are trimmed to fit, oldest roles first.{" "}
                    <Link href="/settings?section=documents" className="font-medium text-warning underline underline-offset-2">
                      Change the resume length
                    </Link>
                  </p>
                )
              )
            }
          >
            <ResumeDocument theme={theme} profile={profile} paper={paper} includeReferences={includeReferences} language={language} />
          </DocumentPreview>
          <aside
            ref={panelArea}
            aria-label="Theme"
            className="flex flex-[1_0_300px] flex-col border-t border-line bg-paper px-7 pt-7 pb-12 @min-[780px]:border-t-0 @min-[780px]:border-l"
          >
            <Tabs value={panel} onValueChange={(value) => openPanel(value as Panel)} className="flex flex-col gap-6">
              <TabsList variant="segmented">
                <TabsTrigger value="themes">Themes</TabsTrigger>
                <TabsTrigger value="customize">Customize</TabsTrigger>
              </TabsList>
              <TabsContent value="themes">
                <ThemePicker
                  themes={themes}
                  activeId={theme.id}
                  userName={profile.basics.name.trim() || "Your name"}
                  onSelect={selectTheme}
                  onCustomize={() => openPanel("customize", true)}
                  actions={{
                    duplicate: () => void duplicate(),
                    exportFile,
                    remove: () => setDeleting(base),
                    importFile: (file) => void importFile(file),
                  }}
                />
              </TabsContent>
              <TabsContent value="customize">
                {draft && (
                  <ThemeBuilder
                    draft={draft}
                    onChange={setDraft}
                    onSave={saveDraft}
                    onCancel={() => openPanel("themes", true)}
                    saving={saving}
                  />
                )}
              </TabsContent>
            </Tabs>
          </aside>
        </div>
      )}

      {/* Import PDF Modal */}
      <Dialog.Root open={importOpen} onOpenChange={(open) => !importingPdf && setImportOpen(open)}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-ink/40 backdrop-blur-[1px]" />
          <Dialog.Content className="fixed top-1/2 left-1/2 z-50 flex max-h-[90vh] w-[min(520px,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-y-auto rounded-panel border border-line-card bg-card p-6 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex flex-col gap-1">
                <Dialog.Title className="font-serif text-section font-semibold text-ink">
                  Import resume PDF
                </Dialog.Title>
                <Dialog.Description className="text-meta text-muted">
                  Use your own PDF directly as your Base Resume, or extract it into your Profile with AI.
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label="Close"
                  className="rounded-control p-1 text-muted hover:bg-hover hover:text-ink"
                >
                  <X size={16} />
                </button>
              </Dialog.Close>
            </div>

            <div className="flex flex-col gap-2">
              <label htmlFor={pdfInputId} className="text-label text-muted">
                Choose a PDF file (max 5 MB)
              </label>
              <input
                id={pdfInputId}
                type="file"
                accept=".pdf,application/pdf"
                onChange={(event) => setImportFileChoice(event.target.files?.[0] ?? null)}
                className="text-sm file:mr-3 file:rounded-control file:border file:border-line-control file:bg-input file:px-3 file:py-2 file:text-sm file:text-ink hover:file:border-line-strong"
              />
              {importFileChoice && (
                <p className="text-meta text-muted">
                  Selected: <strong className="font-medium text-ink">{importFileChoice.name}</strong> ({formatFileSize(importFileChoice.size)})
                </p>
              )}
            </div>

            <div className="flex flex-col gap-2" role="radiogroup" aria-label="Import mode">
              <label
                className={cn(
                  "flex cursor-pointer items-start gap-2.5 rounded-card border p-3.5 transition-colors",
                  importAction === "direct" ? "border-ink bg-selected/40" : "border-line-card bg-canvas hover:border-line-strong",
                )}
              >
                <input
                  type="radio"
                  name="pdf-import-mode"
                  checked={importAction === "direct"}
                  onChange={() => setImportAction("direct")}
                  className="mt-1"
                />
                <span className="flex flex-col gap-0.5">
                  <span className="text-sm font-medium text-ink">Use this PDF directly as my Base Resume</span>
                  <span className="text-meta text-muted">
                    Instant, keeps your exact PDF layout, previews here, and attaches directly when sending Cold Emails.
                  </span>
                </span>
              </label>

              <label
                className={cn(
                  "flex cursor-pointer items-start gap-2.5 rounded-card border p-3.5 transition-colors",
                  importAction === "extract" ? "border-ink bg-selected/40" : "border-line-card bg-canvas hover:border-line-strong",
                  !aiReady && "opacity-60",
                )}
              >
                <input
                  type="radio"
                  name="pdf-import-mode"
                  checked={importAction === "extract"}
                  disabled={!aiReady}
                  onChange={() => setImportAction("extract")}
                  className="mt-1"
                />
                <span className="flex flex-col gap-0.5">
                  <span className="text-sm font-medium text-ink">Extract into my Profile &amp; themed resume (AI)</span>
                  <span className="text-meta text-muted">
                    {aiReady
                      ? "Reads your experience, projects, education & skills so you can edit them in Profile and tailor per job."
                      : "Needs an AI provider in Settings → AI provider."}
                  </span>
                </span>
              </label>
            </div>

            {importAction === "direct" && aiReady && (
              <div className="rounded-control border border-line bg-canvas px-3.5 py-2.5">
                <Checkbox
                  checked={alsoExtractProfile}
                  onChange={(e) => setAlsoExtractProfile(e.target.checked)}
                  label="Also extract details into my Profile with AI after saving"
                />
              </div>
            )}

            <div className="flex items-center justify-end gap-2 border-t border-line pt-3">
              <Button variant="text" disabled={importingPdf} onClick={() => setImportOpen(false)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={!importFileChoice || importingPdf || (importAction === "extract" && !aiReady)}
                onClick={() => void submitPdfImport()}
              >
                {importingPdf
                  ? importAction === "extract"
                    ? "Reading PDF…"
                    : "Importing…"
                  : importAction === "extract"
                    ? "Extract into Profile →"
                    : "Use as Base Resume"}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Delete “${deleting?.name ?? ""}”?`}
        description={deleteDescription(deleting ? (usage[deleting.id] ?? 0) : 0)}
        confirmLabel="Delete theme"
        onConfirm={() => deleting && void remove(deleting)}
      />

      <ConfirmDialog
        open={confirmRemovePdf}
        onOpenChange={(open) => !open && setConfirmRemovePdf(false)}
        title="Remove uploaded Base Resume PDF?"
        description="This deletes the uploaded PDF from Almanac and switches your Base Resume back to your profile-built resume."
        confirmLabel="Remove PDF"
        onConfirm={() => void removeUploadedPdf()}
      />
    </>
  );
}

/** What deleting the theme in use means (decided 29 September 2026: allowed while applications use it). */
function deleteDescription(applications: number): string {
  const used =
    applications === 0
      ? "No application uses it."
      : `${applications === 1 ? "One application uses" : `${applications} applications use`} it; their documents will use your base theme instead.`;
  return `${used} Editorial becomes your base theme. This can't be undone, but you can export the theme first.`;
}

