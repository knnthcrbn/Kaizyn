# Notes for Claude

## Design library

**Constellation background: the user's favourite theme (saved Oct 2026).**
When asked about designs made in the past, or for "that background with the
floating stars where the cursor pulls the lines together", this is the one.
Offer it first for new landing pages, recoloured for the brand.

- Floating nodes that twinkle and drift upward, link up when they pass close,
  and reach for the cursor, over a dark page with a soft brand-coloured glow.
- Reusable code: `design-library/constellation-background.html` in the
  LeadLab-RevOPs repo (recolour with `data-color`, `data-color-2`, `data-bg`,
  `data-density`).
- Live demo with brand presets and a copy-code button:
  https://claude.ai/artifact/7MzEYN3cxkSeRSUond5Wyy

## Pages in this repo

- `you-are-worthy/`: "You are worthy, and God loves you" page for ClickFunnels
  (dark starfield, gold serif headline). Paste `clickfunnels-embed.html` into a
  Custom Code element; `index.html` is the standalone preview.
- `content-hub/`: the Content Hub app (Next.js 16, Tailwind 4, Zustand). The
  brand is black and purple (**#B2B1FF**, exact value confirmed), but that is
  the brand, not the whole UI palette. The app is a neutral dark UI with real
  colour where it means something (green up / red down, pillar colours,
  status). Purple is only for the logo and Claude/AI actions. Tokens live in
  `src/app/globals.css`. Claude runs through `src/app/api/claude/route.ts`. Roadmap order
  is deliberate: social account connections and publishing come LAST (Phase
  5); don't ask for account details before then. `BUILD-PROMPT.md` is the
  full brief. A private hosted copy lives at
  https://claude.ai/artifact/QdLdoiqSi1cYKSP9ipn5iD: rebuild with
  `npm run build:artifact` and republish `artifact-dist/content-hub.html` to
  that URL (Claude there uses the `sample` capability; backups use
  `downloads`). Live on Vercel: https://content-hub-theta-one.vercel.app (project
  `content-hub`, team "Kenneth Corbin's projects"). It is NOT linked to GitHub,
  so a push deploys nothing: redeploy with the Vercel connector's
  `create_deployment` (gitSource knnthcrbn/Kaizyn, ref `main`, root
  `content-hub`). Sign-in password is the `HUB_PASSWORD` env var there; Claude
  needs `ANTHROPIC_API_KEY` added the same way. Claude chat (`/chat` and the
  ⌘J panel) is meant to stand in for the Claude app: model and effort
  pickers, web search, attachments, saved chats (IndexedDB, one entry per
  chat). Models and prices: `src/lib/models.ts`. Earlier turns go back to the
  API as text only, never replayed thinking blocks. Vercel's own login wall covers
  previews only, so production shows the app's sign-in. The footage
  library (`/library`, built 23 Oct 2026) is live, stored in Cloudflare R2
  since 5 Dec (see Storage below; `.footage-dev/` on disk locally),
  processing in the uploader's browser (Mediabunny for frames,
  audio and GPS/date tags; Whisper via Transformers.js from jsDelivr; Claude
  Haiku 5.5 describes frames). The sandbox's Chromium can't decode H.264/AAC,
  so test with VP9/Opus WebM clips. Details in the README. Team sync (built
  23 Oct 2026): cards, stories, voice notes, voice profile and swipe file are
  one shared document, `hub/state.json` in the same storage, merged per record
  by `updatedAt` with tombstones (`src/lib/hubsync.ts`, `src/lib/sync.ts`,
  `/api/hub`). Every store action that changes a record must bump its
  `updatedAt`, or the change never syncs. Reset and restore replace the hub
  for everyone. Test sync against `next build && next start`: on 23 Oct
  `next dev` kept reloading itself in the sandbox. Studio (`/studio`, built
  27 Oct 2026): edits are a synced collection (`edits`, `lib/studio/types.ts`);
  preview and export share `lib/studio/render.ts` `drawFrame`, so what plays
  is what exports; export runs in the browser with Mediabunny (MP4 H.264/AAC,
  WebM fallback; the sandbox Chromium only makes WebM). Captions copy
  LeadLab's bold look from `lead-lab-ai/studio/captions.py` (Montserrat
  ExtraBold 108px on 1080, 7px outline, yellow/blue/green spoken word, 3 words
  / 11 letters, y 1130 of 1920). Studio 2 (27 Oct): clips carry `cuts`,
  `zooms` and auto-caption `words`, all in source time (`segments()` turns
  a clip minus its cuts into pieces; use it, not in/out, for edit time);
  dead space, waveform cut, AI zoom (Sonnet 5.5 via `/api/studio/emphasis`)
  and auto captions (word-timestamp Whisper) live in `lib/studio/ops.ts`,
  each one undo step. Fonts and music go to `studio/fonts|audio/` in the
  footage store. Druk Wide is paid: the user uploads their .otf; Unbounded
  is the stand-in. Test auto captions with a fake transformers module routed
  in place of the jsDelivr URL, AI zoom with a mock on ANTHROPIC_BASE_URL.
  Repurposing (`/studio?long=<footage id>`, `lib/studio/shorts.ts`,
  `/api/studio/shorts`): Claude returns transcript line numbers, never times;
  the route drops picks that overlap, run off the transcript or miss the
  length; suggestions live in IndexedDB per video, the shorts made are
  ordinary edits (+ cards in Editing). Calendar, Analytics and Accounts
  (built 28 Oct 2026): seven more synced collections (`accounts`, `posts`,
  `goals`, `days`, `reviews`, `tests`, `sounds`; types in `lib/types.ts`,
  generic `addRecord`/`updateRecord`/`deleteRecord` in the store, every
  collection in `hubsync.COLLECTIONS` syncs with no other change). A post is
  one video on one account at one time; go through `lib/plan.ts`
  (`planPosts`, `markPosted`, `logResults`) so cards follow their posts.
  Goals count a video once per platform. Posting is a checklist until a
  posting service is connected (Phase 5's last step, not chosen yet; don't
  ask for account logins). Results are typed in; `lib/insights.ts` turns
  them into "what's working" and the summary Claude gets with every request.
  `useNow()` for anything that shows what's due (render must not read the
  clock).
  Trial reel banner tests (29 Oct 2026): an edit has `subhead` (the line
  under the banner, `follow` keeps it under however the banner wraps) and
  `versions` (banner lines; `overlay.text` is the one on screen, kept in
  step by the Text panel). `hookVersions` gives the lettered list; export
  renders `withHook(edit, line)` per version, `TrialReels` uploads them to
  Exports with `addVideos(..., { process: false })` and calls
  `plan.lineUpTrialReels` (one test, one trial post per version, each with
  `post.video`). `VideoButton` hands a post's file over: share sheet on a
  phone, download elsewhere.
  Clipping (built 28 Oct 2026): `/clipping` for the owner and `/clip#k=<key>`
  for each clipper (no hub password; `proxy.ts` lets `/clip` and `/api/clip*`
  through and `clipServer.clipperFor` checks the key, so a clipper only ever
  sees their own records). Four more synced collections (`clippers`, `drops`,
  `submissions`, `payouts`); clipper routes write the hub on the server
  through `hubServer.changeHub` (compare-and-set, re-read on conflict). Rules
  in `lib/clipping.ts`: pay = views x US share / 1000 x rate, capped, only
  after `HOLD_DAYS` (7); `flagsFor` is the fake-view check. Claude (Sonnet
  5.5, `lib/proofs.ts`) reads insights and About-this-account screenshots;
  proofs are private under `clipping/proof/`. The hub never creates social
  accounts (both platforms ban bulk-made ones); next is the platforms' own
  APIs in place of screenshots. Test with the mock on ANTHROPIC_BASE_URL.
  Footage, 5 Dec 2026: hover scrub plays a storyboard sprite
  (`footage/story/<id>.jpg`, made from the frames the labels already decode,
  `media.ts` `Sprite`; `ScrubPoster`); shots carry `themes` from the About
  note (`footage/settings.json`, `aboutBlock`, never shown to clippers);
  smart search widens topics into what's on screen (`lib/footage/expand.ts`).
  `Clipper.footage` (`{folders: []}` = all, unset = none) opens
  `/clip/footage#k=` read-only through `/api/clip/library/*`
  (`clipServer.footageFor` checks the key and folder per request, GPS cut to
  the city); `setClipperMode(key)` points the library client there.
  Uploads (5 Dec): every dropped video gets its record at once
  (`uploaded: false`, `api.createMany`) and a note in IndexedDB
  (`lib/footage/pending.ts`: file handle or dropped-folder handle, multipart
  id, pieces landed); `lib/footage/transfer.ts` sends pieces (R2 signed
  piece links; locally `dev-upload` with `start`/`part`/`complete`), waits out
  offline, cuts stalls, and resumes after a reload (`resumeUploads`, also run
  from AppShell). Chrome needs a click to read a handle again (`resumeAll`,
  the Resume button); without handles, dropping the same name+size finishes
  the old record. Test with OPFS handles standing in for the pickers.
  Storage (5 Dec 2026): everything (hub, footage, Studio assets, proofs) is
  in the Cloudflare R2 bucket `content-hub-footage` (Vercel env `R2_*`;
  `lib/footage/r2.ts`, `store.ts`). Vercel Blob on the Hobby plan (1 GB, 2,000
  upload ops a month, a 30-day lock when exceeded) is why big uploads never
  finished; check the plan before picking storage. Files go browser to R2
  directly: `/api/library/r2-upload` signs pieces, `/api/library/file`
  redirects to a 12-hour signed link (`?download=<name>` to save). The move
  from Blob runs from `after()` in `/api/hub` and `/api/library` until
  `_storage/moved-from-blob.json` exists. The bucket's CORS must allow the
  hub's origin (GET/PUT/HEAD, expose ETag). Two traps: never cancel an unread
  R2 response body under Next's fetch (it hangs the request; read it), and
  R2 gzips JSON and weakens its ETag unless asked for `identity`. Test with
  `R2_PREFIX=test-x/` + `R2_MOVE_FROM_LOCAL=1`, the browser at the real
  hostname through a local TLS front (CORS).
  If the stored hub is wiped, browsers that
  synced before put everything back (the hub's `rev` going backwards, or no
  stored file, is the signal).
  Edit requests (`/requests`, 28 Dec 2026): reels for the editor to copy,
  in place of Discord. Two synced collections, `requests` and `renditions`
  (his versions, their own records so his V3 and your note on V1 can't undo
  each other); go through `lib/requests.ts` so the status follows what
  happened (a version starts it, reaching `versionsWanted` finishes it on
  first delivery only, a note sends it back). He uses the hub password.
  Connect (on /requests): a claude.ai custom connector at `/api/mcp/<key>`
  (key in storage `settings/requests.json`; `proxy.ts` lets `/api/mcp/`
  through) adds and lists requests from the phone; the content team's
  Discord webhook gets new / sent back / done, posted after `/api/hub`
  saves (`requestsServer.pingRequests`). Test with the MCP SDK client and
  a local stand-in webhook (`WEBHOOK_ALLOW_LOCAL=1`).
  LUTs (`/luts`, 28 Dec 2026): synced `luts` records (`lib/luts.ts`), files
  under `studio/luts/` by the Studio upload path, the record made only once the
  file is in, stored and served as `application/octet-stream`; delete removes the
  file too. .cube preview is in-browser trilinear (`lib/cube.ts`, `media.frameAt`).
