"use client";

import { useState } from "react";

import { useTrackSave } from "@/components/save-tracker";
import { toast, toastResult } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Toggle } from "@/components/ui/toggle";
import { copyText } from "@/lib/copy-text";
import { REPOSITORY_URL } from "@/lib/releases";

import { disconnectClaude, setConnector } from "./actions";
import { SettingsSectionIntro } from "./settings-screen";

const LINK = "font-medium text-ink underline underline-offset-2";

/**
 * MCP access for external assistants. Revoking access signs every client out.
 */
export function ConnectorSection({ initial, address }: { initial: { on: boolean }; address: string }) {
  const track = useTrackSave();
  const [on, setOn] = useState(initial.on);
  const local = /^http:\/\/(localhost|127\.0\.0\.1)(:|\/)/.test(address);
  const publicHttps = address.startsWith("https://");

  const turn = async (next: boolean) => {
    setOn(next);
    const result = toastResult(await track(setConnector({ on: next })));
    if (!result.ok) setOn(!next);
  };

  const copy = async () => toast((await copyText(address)) ? "Address copied." : "Couldn't copy it. Select the address and copy it instead.");

  return (
    <>
      <SettingsSectionIntro title="AI connectors">
        Use Almanac from Codex or Claude through MCP. Connected assistants can read your profile, import X opportunities, save tailored drafts and change
        application statuses. They cannot send applications or email through this connector.
      </SettingsSectionIntro>

      <Card padding="none" className="px-7 py-4">
        <Toggle
          label="Allow AI connectors"
          description={
            on
              ? "On. Assistants connect at the address below after you sign in and allow access."
              : "Off. The connector's addresses aren't open on this server."
          }
          checked={on}
          onCheckedChange={(checked) => void turn(checked)}
        />
      </Card>

      {on && (
        <>
          <Card className="flex flex-col gap-4">
            <div className="flex flex-col gap-[7px]">
              <span className="text-label text-muted">MCP server address</span>
              <div className="flex flex-wrap items-center gap-3">
                <code className="min-w-0 flex-1 rounded-control border border-line-input bg-input px-3 py-2 font-mono text-control [overflow-wrap:anywhere]">
                  {address}
                </code>
                <Button variant="secondary" size="sm" onClick={() => void copy()}>
                  Copy
                </Button>
              </div>
            </div>
            <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-sm text-pretty">
              <li>
                In Claude, open <strong>Settings → Connectors</strong> and choose <strong>Add custom connector</strong>.
              </li>
              <li>
                Name it <strong>Almanac</strong>, paste the address and press <strong>Add</strong>, then <strong>Connect</strong>.
              </li>
              <li>
                Claude opens Almanac: sign in if it asks, check what Claude may do, and press <strong>Allow</strong>.
              </li>
            </ol>
            <p className="text-meta text-muted">
              In Claude&apos;s command-line app: <code className="font-mono text-label">claude mcp add --transport http almanac {address}</code>, then{" "}
              <code className="font-mono text-label">/mcp</code> to sign in.
            </p>
            <p className="text-meta text-muted">
              In Codex: <code className="font-mono text-label">codex mcp add almanac --url {address}</code>, then{" "}
              <code className="font-mono text-label">codex mcp login almanac --oauth-client-registration dcr</code>.
              For the project&apos;s Monid discovery workflow, use <code className="font-mono text-label">scripts/codex-jobs.ps1</code>.
            </p>
            {!publicHttps && (
              <p role="note" className="rounded-card bg-warning-surface px-4 py-3 text-meta text-warning">
                {local ? "This is a local address. " : "This address isn't HTTPS. "}
                Claude on the web, Desktop and mobile reaches Almanac from Anthropic&apos;s servers, so they need a public HTTPS address (set{" "}
                <code className="font-mono text-label">DOSSIER_PUBLIC_URL</code> if Almanac is reached at another one). Claude&apos;s command-line app on the
                computer Almanac runs on can use this one.
              </p>
            )}
          </Card>

          <Card className="flex flex-col gap-3 text-sm text-pretty">
            <p>
              Information read through MCP is shared with the assistant and model provider you connect. This includes your profile
              without contact details, source postings and application documents. Private notes and the letter&apos;s sender and signature stay out.
              Only authorize clients you trust. See the{" "}
              <a href={`${REPOSITORY_URL}#readme`} target="_blank" rel="noopener noreferrer" className={LINK}>
                Almanac repository guide
              </a>{" "}
              for setup details.
            </p>
            <p className="text-muted">
              Without an AI model of Almanac&apos;s own, New application and Score in Find jobs hand the work to a new Claude chat, which saves it
              here through the connector.
            </p>
            <div>
              <Button
                variant="secondary"
                onClick={() => void track(disconnectClaude({})).then(toastResult)}
              >
                Disconnect all assistants
              </Button>
              <p className="mt-2 text-meta text-muted">Revokes every connector session. Changing your password or DOSSIER_SECRET does too.</p>
            </div>
          </Card>
        </>
      )}
    </>
  );
}
