"use client";

import { ScreenError, type ErrorPageProps } from "@/components/screen-error";

export default function OpportunitiesError(props: ErrorPageProps) {
  return <ScreenError {...props} title="Opportunities didn't load" />;
}
