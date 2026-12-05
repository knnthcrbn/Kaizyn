"use client";

import { useEffect, useState } from "react";
import { Check, LoaderCircle, Sparkles } from "lucide-react";
import { Modal } from "@/components/Modal";
import { api } from "@/lib/footage/api";
import { reprocess, useLibrary } from "@/lib/footage/library";
import { Button, ConfirmAction, cx, inputCls } from "../ui";

/**
 * What Claude should know about the creator when it labels footage and widens
 * a search: "I use a wheelchair after an accident" turns a wheelchair shot
 * into "recovery" and "physical therapy" as well. Stored once for the library.
 */
export function AboutDialog({ onClose }: { onClose: () => void }) {
  const [about, setAbout] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const items = useLibrary((s) => s.items);
  const labelled = Object.values(items).filter((i) => i.uploaded && i.steps.visuals === "done");

  useEffect(() => {
    let live = true;
    api
      .settings()
      .then(({ settings }) => live && (setAbout(settings.about), setSaved(settings.about)))
      .catch((e: Error) => live && (setAbout(""), setError(e.message)));
    return () => {
      live = false;
    };
  }, []);

  const save = async () => {
    if (about == null) return;
    setBusy(true);
    setError("");
    try {
      const { settings } = await api.saveSettings(about);
      setSaved(settings.about);
      setAbout(settings.about);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const dirty = about != null && about.trim() !== (saved ?? "").trim();
  return (
    <Modal title="Teach Claude about you" onClose={onClose} className="max-w-xl">
      <div className="space-y-3 p-4" data-about-dialog>
        <p className="text-xs leading-relaxed text-muted">
          Claude reads this every time it labels a video and every time someone searches, so it knows what your footage is about, not just what&apos;s in it. A
          wheelchair shot also becomes &quot;recovery&quot;; your kitchen becomes &quot;home&quot;. Your clipping team never sees this note.
        </p>
        {about == null ? (
          <p className="flex items-center gap-2 text-xs text-faint">
            <LoaderCircle className="size-3.5 animate-spin" /> Loading…
          </p>
        ) : (
          <textarea
            value={about}
            onChange={(e) => setAbout(e.target.value)}
            rows={7}
            maxLength={4000}
            placeholder={
              "For example:\nI'm in a wheelchair after a car accident, so shots of me in it can be about recovery, physical therapy or the accident.\nHome is the house with the white kitchen; the black SUV is mine.\nI talk about business, mindset and my recovery."
            }
            className={cx(inputCls, "resize-y text-[13px] leading-relaxed")}
            data-about-text
          />
        )}
        {error && <p className="text-xs text-critical-text">{error}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" onClick={save} disabled={busy || !dirty} data-about-save>
            {busy ? <LoaderCircle className="size-3.5 animate-spin" /> : <Check className="size-3.5" />} Save
          </Button>
          {!dirty && saved && <span className="text-xs text-good-text">Saved. New videos and every search use it now.</span>}
        </div>
        {!dirty && saved && labelled.length > 0 && (
          <div className="rounded-lg border border-line p-3 text-xs text-faint">
            <p>
              Smart search already uses this for all {labelled.length} labelled video{labelled.length === 1 ? "" : "s"}. To put themes on them too, open one and
              press <span className="text-muted">Label again</span>, or do them all (this reads each video again, so keep this tab open).
            </p>
            <ConfirmAction
              question={`Look at all ${labelled.length} again? Transcripts are kept.`}
              confirmLabel="Label them"
              onConfirm={() => {
                for (const i of labelled) reprocess(i.id, { visualsOnly: true });
                onClose();
              }}
              className="mt-2 inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-brand hover:bg-brand/10"
            >
              <Sparkles className="size-3.5" /> Label all {labelled.length} again
            </ConfirmAction>
          </div>
        )}
      </div>
    </Modal>
  );
}
