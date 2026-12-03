"use client";

import { useState } from "react";

import { useTrackSave } from "@/components/save-tracker";
import { toastResult } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { JEV_MODELS, type JevSettingsView } from "@/lib/ai/jev-options";
import { API_KEY_UNREADABLE } from "@/lib/ai/provider-options";

import { saveJevApiKey, saveJevModel, testJevConnectionAction } from "./actions";

type Connection =
  | { status: "untested" }
  | { status: "testing" }
  | { status: "connected"; model: string; latencyMs: number }
  | { status: "failed"; message: string };

/**
 * Settings → AI provider → System 1 fast classifier (TypeSafe AI Jev).
 * Runs cheap (~$0.042/1M input tokens), sub-second classification on Gmail/Spam,
 * X Bookmarks, and Chrome Learning History before expensive System 2 LLM calls.
 */
export function JevSection({ initial }: { initial: JevSettingsView }) {
  const track = useTrackSave();
  const [model, setModel] = useState(initial.model);
  const [keyState, setKeyState] = useState(initial.keyState);
  const [keyInput, setKeyInput] = useState("");
  const [connection, setConnection] = useState<Connection>({ status: "untested" });

  const saveModel = async (nextModel: string) => {
    setModel(nextModel);
    setConnection({ status: "untested" });
    const result = toastResult(await track(saveJevModel({ model: nextModel })));
    if (result.ok) {
      setModel(result.data.model);
      setKeyState(result.data.keyState);
    }
  };

  const saveKey = async (change: { action: "set"; value: string } | { action: "clear" }) => {
    const result = toastResult(await track(saveJevApiKey({ change })));
    if (!result.ok) return;
    setKeyState(result.data.keyState);
    setKeyInput("");
    setConnection({ status: "untested" });
  };

  const test = async () => {
    if (connection.status === "testing") return;
    if (keyInput.trim()) {
      await saveKey({ action: "set", value: keyInput.trim() });
    }
    setConnection({ status: "testing" });
    const result = await testJevConnectionAction({});
    if (!result.ok) setConnection({ status: "failed", message: result.error });
    else if (result.data.connected) {
      setConnection({ status: "connected", model: result.data.model, latencyMs: result.data.latencyMs });
    } else {
      setConnection({ status: "failed", message: result.data.message });
    }
  };

  const active = keyState === "set" || keyState === "env";

  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-serif text-section">System 1 fast classifier (TypeSafe AI Jev)</h2>
          <p className="mt-0.5 text-meta text-muted">
            Fast primary classifier for Gmail &amp; Spam emails (kind, usefulness, category, status suggestions), X Bookmarks, and Chrome learning history — classifies in ~150 ms so slow LLMs only run when drafting or extracting interview details.
          </p>
        </div>
        <span
          className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
            active ? "bg-success-surface text-success" : "bg-hover text-muted"
          }`}
        >
          {keyState === "set" ? "Active" : keyState === "env" ? "Active via .env" : "Optional"}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-x-[18px] gap-y-4 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <Input
            label="Jev API key"
            type="password"
            autoComplete="off"
            value={keyInput}
            placeholder={
              keyState === "set"
                ? "Saved encrypted · paste a new key to replace"
                : keyState === "env"
                  ? "Using DOSSIER_JEV_API_KEY / TYPESAFE_API_KEY"
                  : "Paste your TypeSafe AI key"
            }
            error={keyState === "unreadable" ? API_KEY_UNREADABLE : undefined}
            hint={
              keyState === "unreadable"
                ? undefined
                : "Stored AES-256-GCM encrypted in your local Postgres DB. Never sent back to the browser."
            }
            onChange={(event) => setKeyInput(event.target.value)}
            onBlur={() => {
              if (keyInput.trim()) void saveKey({ action: "set", value: keyInput.trim() });
            }}
          />
          <div className="flex flex-wrap items-center gap-2">
            {keyInput.trim() && (
              <Button size="sm" variant="primary" onClick={() => void saveKey({ action: "set", value: keyInput.trim() })}>
                Save key
              </Button>
            )}
            {keyState === "set" && (
              <Button size="sm" variant="text" onClick={() => void saveKey({ action: "clear" })}>
                Remove saved key
              </Button>
            )}
          </div>
        </div>

        <Select
          label="Jev model"
          value={model}
          onChange={(event) => void saveModel(event.target.value)}
          hint="Calls POST https://api.typesafe.ai/v1/systemone (~70–300 ms, $0.042 / 1M input tokens)."
        >
          {JEV_MODELS.map((entry) => (
            <option key={entry.value} value={entry.value}>
              {entry.label}
            </option>
          ))}
        </Select>
      </div>

      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-3">
        <Button variant="secondary" onClick={() => void test()} disabled={connection.status === "testing"}>
          {connection.status === "testing" ? "Testing Jev…" : "Test Jev connection"}
        </Button>
        {connection.status === "connected" && (
          <span className="text-meta text-success">
            Connected to <span className="font-mono">{connection.model}</span> in {connection.latencyMs} ms
          </span>
        )}
        {connection.status === "failed" && <span className="text-meta text-danger">{connection.message}</span>}
      </div>
    </Card>
  );
}
