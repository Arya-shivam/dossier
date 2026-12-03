// Where Almanac's releases and source live, for the update check, About, and
// sidebar repository link (update-check.ts, the sidebar). Safe to use in the browser.

export const APP_NAME = "Almanac";
export const RELEASES_REPOSITORY = "Arya-shivam/dossier";
/** The repository's page, for redirects, credits, and support. */
export const REPOSITORY_URL = `https://github.com/${RELEASES_REPOSITORY}`;
/** How to update / download desktop builds. */
export const UPGRADE_GUIDE_URL = `${REPOSITORY_URL}/releases`;
/** Privacy guide hosted in our repository. */
export const PRIVACY_GUIDE_URL = `${REPOSITORY_URL}/blob/main/PRIVACY.md`;

/** A published release: its version, without the "v", and its page on GitHub. */
export type Release = { version: string; url: string };
