"use client";

import { useEffect, useState } from "react";
import { Check, Copy, RefreshCw, Send, Trash2 } from "lucide-react";
import { Modal } from "@/components/Modal";
import { FieldLabel } from "@/components/plan/bits";
import { Badge, Button, ConfirmAction, cx, inputCls } from "@/components/ui";

/**
 * Pasted into the claude.ai project's instructions, so a link sent there
 * becomes a request without being asked twice. Kept short: the connector
 * itself tells Claude how its tools work.
 */
export const PROJECT_INSTRUCTIONS = `Edit requests for my editor go in the Content Hub (the "Content Hub" connector).

When I send a link to a video or an edit (Instagram, TikTok, YouTube, anything), add it with add_edit_request straight away, without asking me anything first:
- links: every link I sent
- brief: what I said to copy, in my words (empty if I said nothing)
- versions_wanted and due: only if I said them
Don't try to open the link. Then tell me in one line what you added.

When I ask what's waiting or what the editor finished, use list_edit_requests.`;

type View = { connectorUrl: string; webhook: string | null; mention: string };

async function call(body?: object): Promise<View & { error?: string; ok?: boolean }> {
  const res = await fetch("/api/requests/settings", body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `The hub answered ${res.status}.`);
  return data;
}

function CopyField({ value, rows, label }: { value: string; rows?: number; label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(value).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
      {rows ? (
        <textarea readOnly value={value} rows={rows} className={cx(inputCls, "min-w-0 flex-1 resize-none text-xs")} onFocus={(e) => e.currentTarget.select()} />
      ) : (
        <input readOnly value={value} className={cx(inputCls, "min-w-0 flex-1 font-mono text-xs")} onFocus={(e) => e.currentTarget.select()} data-connect-url />
      )}
      <Button type="button" onClick={copy} aria-label={`Copy ${label}`}>
        {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}

/** Claude on the phone (the connector link) and the Discord ping, set up from the hub. */
export function ConnectDialog({ onClose }: { onClose: () => void }) {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [hook, setHook] = useState("");
  const [mention, setMention] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    call()
      .then((v) => {
        setView(v);
        setMention(v.mention);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  const run = async (body: object, done?: string) => {
    setBusy(true);
    setError("");
    setNote("");
    try {
      const v = await call(body);
      if (v.connectorUrl) {
        setView(v);
        setMention(v.mention);
      }
      setHook("");
      if (done) setNote(done);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Connect" onClose={onClose}>
      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-4" data-connect>
        <section className="space-y-3">
          <div>
            <h3 className="text-[13px] font-medium text-ink">Send from Claude on your phone</h3>
            <p className="mt-1 text-xs leading-relaxed text-muted">
              Paste a reel into Claude while you scroll and it lands here as a request.
            </p>
          </div>
          <ol className="list-decimal space-y-1.5 pl-4 text-xs leading-relaxed text-muted">
            <li>
              On claude.ai: <span className="text-ink">Settings › Connectors › Add custom connector</span>. Name it{" "}
              <span className="text-ink">Content Hub</span>, paste this link, leave the advanced settings blank, Add.
            </li>
            <li>
              In your Video Content project, paste the instructions below into the project&apos;s instructions.
            </li>
            <li>In a chat there, with the connector on, send a link and say what to copy.</li>
          </ol>
          <div>
            <FieldLabel>Connector link</FieldLabel>
            {view ? <CopyField value={view.connectorUrl} label="connector link" /> : <p className="text-xs text-faint">Loading…</p>}
            <p className="mt-1.5 text-xs text-faint">
              The link is the password: keep it in the connector only.{" "}
              <ConfirmAction
                question="Make a new link? The old one stops working, so the connector needs the new one."
                confirmLabel="New link"
                onConfirm={() => run({ action: "newKey" }, "New link made. Put it in the connector on claude.ai.")}
                className="inline-flex items-center gap-1 text-muted underline-offset-2 hover:text-ink hover:underline"
                title="New link"
              >
                <RefreshCw className="size-3" /> New link
              </ConfirmAction>
            </p>
          </div>
          <div>
            <FieldLabel>Project instructions</FieldLabel>
            <CopyField value={PROJECT_INSTRUCTIONS} rows={7} label="project instructions" />
          </div>
        </section>

        <section className="space-y-3 border-t border-line pt-5">
          <div className="flex items-center gap-2">
            <h3 className="text-[13px] font-medium text-ink">Ping the content team on Discord</h3>
            {view?.webhook && <Badge tone="good">On</Badge>}
          </div>
          <p className="text-xs leading-relaxed text-muted">
            Posts in the channel when a request comes in, when one is sent back, and when one is done (with his versions).
          </p>
          <ol className="list-decimal space-y-1.5 pl-4 text-xs leading-relaxed text-muted">
            <li>
              In Discord, the content team channel: <span className="text-ink">Edit channel › Integrations › Webhooks › New webhook</span>, then{" "}
              <span className="text-ink">Copy webhook URL</span>.
            </li>
            <li>Paste it here and save.</li>
          </ol>
          <label className="block">
            <FieldLabel>Webhook link</FieldLabel>
            <input
              value={hook}
              onChange={(e) => setHook(e.target.value)}
              placeholder={view?.webhook ? `Saved (${view.webhook}). Paste a new one to change it.` : "https://discord.com/api/webhooks/…"}
              className={cx(inputCls, "text-xs")}
              data-connect-webhook
            />
          </label>
          <label className="block">
            <FieldLabel>Mention the editor (optional)</FieldLabel>
            <input
              value={mention}
              onChange={(e) => setMention(e.target.value)}
              inputMode="numeric"
              placeholder="His Discord user ID"
              className={cx(inputCls, "text-xs")}
              data-connect-mention
            />
            <span className="mt-1 block text-xs text-faint">
              So he gets a notification. Discord › Settings › Advanced › Developer Mode on, then his name › Copy User ID.
            </span>
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              disabled={busy || (!hook.trim() && !view?.webhook)}
              onClick={() => run({ action: "discord", webhook: hook, mention }, "Saved.")}
              data-connect-save
            >
              Save
            </Button>
            {view?.webhook && (
              <>
                <Button disabled={busy} onClick={() => run({ action: "test" }, "Sent. Check the channel.")} data-connect-test>
                  <Send className="size-3.5" /> Send a test
                </Button>
                <ConfirmAction
                  question="Stop posting to Discord?"
                  confirmLabel="Stop"
                  onConfirm={() => run({ action: "removeDiscord" }, "Discord is off.")}
                  className="grid size-8 place-items-center rounded-md text-ghost hover:text-critical-text"
                  title="Stop posting to Discord"
                >
                  <Trash2 className="size-3.5" />
                </ConfirmAction>
              </>
            )}
          </div>
        </section>

        {(error || note) && (
          <p className={cx("text-xs", error ? "text-critical-text" : "text-good-text")} data-connect-note>
            {error || note}
          </p>
        )}
      </div>
    </Modal>
  );
}
