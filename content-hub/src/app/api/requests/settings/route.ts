import { connection } from "next/server";
import {
  cleanMention,
  cleanWebhook,
  connectorKey,
  newKey,
  originOf,
  postDiscord,
  readSettings,
  saveSettings,
  type RequestSettings,
} from "@/lib/requestsServer";

// Behind the hub's sign-in (proxy.ts): anyone with the hub password can see
// the connector link and set the Discord channel, as anyone can press any
// button in the hub. The webhook itself never comes back, only its end.
async function view(req: Request, s?: RequestSettings) {
  const settings = s ?? (await readSettings(true));
  const key = settings.key ?? (await connectorKey());
  return Response.json(
    {
      connectorUrl: `${originOf(req)}/api/mcp/${key}`,
      webhook: settings.webhook ? `…${settings.webhook.slice(-6)}` : null,
      mention: settings.mention ?? "",
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function GET(req: Request) {
  // Never a cached answer: it holds the connector's key.
  await connection();
  return view(req);
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as {
    action?: "newKey" | "discord" | "removeDiscord" | "test";
    webhook?: string;
    mention?: string;
  } | null;
  switch (body?.action) {
    case "newKey":
      return view(req, await saveSettings({ key: newKey() }));
    case "discord": {
      const patch: Partial<RequestSettings> = {};
      if (body.webhook?.trim()) {
        const hook = cleanWebhook(body.webhook);
        if (!hook) return Response.json({ error: "That isn't a Discord webhook link. It starts https://discord.com/api/webhooks/" }, { status: 400 });
        patch.webhook = hook;
      }
      if (body.mention !== undefined) {
        if (body.mention.trim() && !cleanMention(body.mention)) return Response.json({ error: "A Discord user ID is a long number, like 123456789012345678." }, { status: 400 });
        patch.mention = cleanMention(body.mention) ?? "";
      }
      const saved = await saveSettings(patch);
      if (!saved.webhook) return Response.json({ error: "Paste the channel's webhook link first." }, { status: 400 });
      return view(req, saved);
    }
    case "removeDiscord":
      return view(req, await saveSettings({ webhook: "", mention: "" }));
    case "test": {
      const { webhook, mention } = await readSettings(true);
      if (!webhook) return Response.json({ error: "No Discord channel set." }, { status: 400 });
      const ok = await postDiscord(
        webhook,
        `${mention ? `<@${mention}> ` : ""}✅ Content Hub is connected. New edit requests, ones sent back and finished ones will show up here.`,
        mention,
      ).catch(() => false);
      return ok ? Response.json({ ok: true }) : Response.json({ error: "Discord didn't take it. Check the webhook link, or make a new one." }, { status: 502 });
    }
    default:
      return Response.json({ error: "Bad request." }, { status: 400 });
  }
}
