import type { KeyState } from "./provider-options";

export const JEV_MODELS = [
  { value: "jev-latest", label: "jev-latest (Recommended)", hint: "Always routes to the newest System One model" },
  { value: "jev-1.14.0", label: "jev-1.14.0", hint: "Latest pinned release" },
  { value: "jev-1.13.0", label: "jev-1.13.0", hint: "Previous pinned release" },
] as const;

export const DEFAULT_JEV_MODEL = "jev-latest";

export type JevSettingsView = {
  model: string;
  keyState: KeyState;
};
