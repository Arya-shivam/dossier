import type { Metadata } from "next";

import { isAiConfigured } from "@/lib/ai/config";
import { loadUploadedBaseResumeMeta } from "@/lib/base-resume-pdf";
import { loadProfile } from "@/lib/profile-data";
import { maxPages } from "@/lib/settings";
import { loadSettings } from "@/lib/settings-data";
import { loadThemes, loadThemeUsage } from "@/lib/theme-data";

import { ResumeWorkspace } from "./resume-workspace";

export const metadata: Metadata = { title: "Base resume" };

/** The base resume: a live preview of the profile in the chosen theme or an uploaded PDF (RES-1). */
export default async function BaseResumePage() {
  const [profile, themes, settings, usage, uploadedPdf, aiReady] = await Promise.all([
    loadProfile(),
    loadThemes(),
    loadSettings(),
    loadThemeUsage(),
    loadUploadedBaseResumeMeta(),
    isAiConfigured(),
  ]);
  return (
    <ResumeWorkspace
      profile={profile}
      themes={themes}
      usage={usage}
      baseThemeId={settings.baseThemeId}
      paper={settings.paper}
      includeReferences={settings.includeRefs}
      language={settings.resumeLanguage}
      maxPages={maxPages(settings.pageLimit)}
      uploadedPdf={uploadedPdf}
      baseResumeMode={uploadedPdf ? settings.baseResumeMode : "profile"}
      aiReady={aiReady}
    />
  );
}
