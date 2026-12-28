# Content Hub

One place to go from "no idea" to "posted": a pipeline for every video, Claude
built in to write in your voice, and a daily screen that makes creating a habit.

## Design

A neutral dark UI where colour carries meaning, not decoration:

- **Green / red:** up or down vs last week (always with an arrow and sign)
- **Blue / orange / green:** the Business, Lifestyle and Personal pillars
  (checked for colour-blind separation)
- **Amber:** warnings, like the pipeline bottleneck or a date due today
- **Brand purple `#B2B1FF`:** the logo and anything Claude does

Tokens live in `src/app/globals.css`.

`BUILD-PROMPT.md` is the full brief this was built from.

## Open it

A private copy runs on claude.ai: https://claude.ai/artifact/QdLdoiqSi1cYKSP9ipn5iD
(only you can open it). There, Claude runs on your claude.ai account, so no
API key is needed; it asks your permission the first time. Data is saved in
the browser you use it in. The microphone isn't available in that copy.

To update it after changing the code, run `npm run build:artifact` and
republish `artifact-dist/content-hub.html` to the same artifact. The build
bundles the same screens into one page (`src/artifact/`) with in-page
navigation instead of Next.js routes.

## Deploy

Live at **https://content-hub-theta-one.vercel.app** (Vercel project
`content-hub`).

- The project is not linked to GitHub (the Vercel GitHub app isn't installed
  on this account), so a push does not deploy. Redeploy from `main` with
  Vercel → Deployments → Redeploy, or ask Claude to deploy it.
- **Environment variables** (Vercel → Project → Settings → Environment
  Variables), then redeploy for a change to take effect:
  - `HUB_PASSWORD`: the sign-in password. Leave it unset and the hub is open.
  - `AUTH_SECRET`: any long random string; it signs the session cookie.
    Changing it signs everyone out.
  - `ANTHROPIC_API_KEY`: turns on Claude (not set yet).
- Vercel's own login wall applies to preview deployments only, so production
  shows the hub's sign-in screen.
- **Supabase** (next step, not wired yet): a database so phone and laptop
  share the same data, file storage for videos in the Studio phase, and
  email sign-in if a team joins later.

## Sign-in

`/login` is the sign-in screen: the saved constellation background in brand
purple and the logo hovering on a glass tile that tilts toward the cursor.
`src/proxy.ts` sends
everything else, including the Claude route, to it until the password is
entered; the session lasts 30 days. The clipper portal (`/clip`,
`/api/clip/*`) is the one exception: it checks the clipper's own key
instead. Settings has **Sign out** and a link to
the screen.

## Run it

```bash
cd content-hub
npm install
npm run dev
```

Open http://localhost:3000.

### Connect Claude

Claude needs an Anthropic API key (console.anthropic.com → Billing, then API
Keys). On Vercel, add it as `ANTHROPIC_API_KEY` under Settings → Environment
Variables and redeploy. Locally, put it in `content-hub/.env.local`:

```
ANTHROPIC_API_KEY=sk-ant-...
```

API use is billed per reply, separately from a Claude subscription. Each reply
shows its estimated cost, and Settings shows the month's total. Everything
else in the hub works without a key.

## Claude in the hub

`/chat` is Claude full screen, meant to replace opening the Claude app; the
**Ask Claude** panel (⌘J) shows the same chats beside any screen.

- **Model and effort** under the message box: Opus 5.5 (default), Sonnet 5.5,
  Haiku 5.5, Fable 5.1; effort Low to Max. A new chat starts with whatever
  was used last. The list and prices live in `src/lib/models.ts`.
- **Web search** (globe) lets Claude look things up and read links, with
  sources under the answer. **Hub context** (layers) sends your voice
  profile, samples, stories and the open card; turn it off for plain Claude.
- **Attachments**: images and PDFs (up to 4.4 MB, uploaded once to
  Anthropic's Files API) and text files (sent inline). Paste or drop them in.
- Thinking is shown as a summary you can expand. Chats are saved in this
  browser (IndexedDB), searchable, and included in the backup.

## Footage library

**Footage** (`/library`) holds the team's raw video: drop videos or whole
folders in (sub-folders are kept), organise them in folders, and search what
was said or shown. Typing "Tesla", "$1 million a month" or "Fort Lauderdale"
lists the moments, each with a thumbnail and timestamp; clicking one plays
from that second. A moment can be linked, or added to a pipeline card. The
⋯ under each card deletes a video (it asks once; the file, its labels and its
record go for everyone). To delete several, press **Select** above the videos
(or the tick that shows on a card when you hover it), pick them (shift-click
for a run, or Select all), then Delete in the bar along the bottom. They go
four at a time; any that fail stay picked with the reason, to try again.

How each video becomes searchable, all in the uploader's browser while the
file uploads (keep the tab open until it says Searchable):

- **Said:** Whisper (Transformers.js, loaded from its CDN on first use, the
  ~80 MB model then cached) transcribes it with timestamps. Free, private.
- **Shown:** a frame every 1-5 seconds (on the nearest key frame) goes to Claude Haiku 5.5, which groups
  them into shots and describes each (people, objects, cars and models, the
  setting, on-screen text) with search tags. Roughly 15-25¢ per hour of footage.
- **Where and when:** read from the file's own GPS and date tags (iPhone and
  most Android phones), and the place named ("Fort Lauderdale, Florida").
- **Smart search** asks Claude for other ways the search might have been said
  ("a million a month" for "$1 million month"), and for what a topic looks
  like on screen ("recovery" also searches wheelchair, physical therapy,
  hospital).
- **Themes:** besides what's in a shot, Claude says what it's *about*
  ("recovery", "home life", "car content"), using **Teach Claude about you**
  (the button on the Footage page): a note about the creator, stored once
  for the library (`footage/settings.json`), read every time a video is
  labelled and every time someone searches. The clipping team never sees it.
  Videos labelled before the note get themes with **Label again** (one
  video, in its detail) or **Label all N again** (in the note); transcripts
  are kept.

**Hover to scrub:** moving the pointer across a video's card plays through
it (on a phone, drag a finger along it), with the time and what's on screen
there; clicking opens the video at that moment. Each video has a
storyboard, one small JPEG of up to 60 frames (`footage/story/<id>.jpg`, 240px,
made from the frames already decoded for the labels, so nothing is read
twice), fetched on first hover and cached for good (its link carries a
version). Videos uploaded before storyboards existed scrub through their
shot thumbnails until **Make previews** (the banner on the Footage page)
reads them once more. Code: `src/components/library/Scrub.tsx`.

**Uploads survive a refresh or a lost connection** (5 Dec 2026; before this,
videos still waiting their turn were lost on a refresh). The moment videos
are dropped, every one is saved: a record in the library ("Not uploaded
yet") and a note in this browser (IndexedDB `content-hub-uploads`) of the
file and how far it got. Each file goes up in pieces (16 MB, straight to R2, three
at a time, two files at once), and each piece is noted as it lands, so:

- **Internet drops:** the upload waits ("Waiting for internet") and carries
  on from the last piece when the connection comes back. Other failures are
  retried with a pause; a stalled piece is cut after 90 seconds and sent again.
- **Refresh, closed tab, restart:** in Chrome and Edge, the browser keeps a
  handle to each file (or the dropped folder), and uploads pick up from the
  last piece when the hub opens again (any page, not just Footage). Chrome
  usually asks once: the **Resume** button on the Footage page, and "Allow
  on every visit" there makes it automatic. Drop or pick whole folders where
  you can: one permission covers everything in it.
- **Safari and Firefox** don't keep file handles: drop the same files (or
  folder) again and they finish into the records they already have. Videos
  already uploaded are skipped, so dropping a whole folder again is safe.
- **Another computer:** a video added elsewhere and never finished shows as
  unfinished; dropping the same file here finishes it.
- A video whose file never arrived says **Not uploaded yet** on its card,
  even when its words and shots are already searchable (they're read from the
  uploader's copy while it uploads), because it can't play until the file is in.
- **Moving around the hub** (Studio, Calendar, anything in the sidebar)
  doesn't stop an upload; closing the tab or the browser does, as with any
  website (Google Drive's web page included). The tab warns before closing
  while anything is still uploading, and only one tab works on a video at a
  time. Clippers never see a video until it
  has finished uploading.

Code: `src/lib/footage/transfer.ts` (pieces, retries, waits),
`src/lib/footage/pending.ts` (the browser's notes), `library.ts`
(`addIncoming`, `resumeUploads`, `resumeAll`), `src/components/library/drop.ts`
(handles from a drop or the browser's own pickers).

**Big batches** (5 Dec 2026, after a 233 GB card of 4K camera files, 75
clips at about 58 Mbit/s, met a 68 Mbit/s home upload: roughly 8 hours however
the software behaves). What the page does about it:

- **Smallest first.** Uploads and reading both take the smallest waiting
  video next, so most of a card is in the library early instead of behind a
  40 GB file that happened to be dropped first. **Upload this next** (the ⋯ on
  a waiting card) moves one to the front.
- **The batch as a whole** sits above the grid while anything is going up:
  videos done, GB sent of the total, the measured speed and the time left
  (`UploadPanel.tsx`, fed once a second by `tick()` in `library.ts`), and the
  tab's title carries the percentage. **Tell me when it's done** asks for one
  notification. The screen is kept awake (Screen Wake Lock) while there's
  work, as far as the browser allows: only while the tab is showing.
- **Six connections in all:** three pieces each for two files, all six for a
  file uploading alone (`streams` in `transfer.ts`).
- **A still and the length at once:** each dropped video gets one key frame
  read for its card (`quickLook` in `media.ts`), so C0051 and C0052 can be
  told apart before their turn.
- **Cards say what they're waiting for:** "Waiting to upload", "Uploading",
  "Reading · upload in line", "Uploaded · waiting to be read", "Making it
  searchable".
- **The same file twice is skipped**, also when the first copy is still going
  up from this tab or both are in one drop (before, that made two videos).
- **Reading is faster:** frames are sampled on key frames where one is close
  (decoding one frame instead of every frame since the last key frame: about
  2x on 4K camera files, and far less of the file read when re-processing
  from storage), and three groups of frames are with Claude at once instead
  of one. After a reload, a step that had finished isn't done again and a
  transcript carries on after the last stretch it saved.
- **Changes to one record are sent in line** (`updateFootage`). The server
  merges by read-then-write, so two changes at once (an upload finishing
  while a transcript window saves) could undo each other and leave an
  uploaded video marked "Not uploaded yet".

**Storage is Cloudflare R2** (bucket `content-hub-footage`, since 5 Dec 2026):
videos, their records (JSON per video), storyboards, Studio's fonts and
music, clippers' proof screenshots and the shared hub itself. Files never
pass through the hub's functions: uploads go from the browser to R2 in
pieces the hub signs (`/api/library/r2-upload`), and watching, scrubbing,
processing and downloading go through `/api/library/file`, which checks the
sign-in (or a clipper's key and folders) and redirects to a signed R2 link
good for 12 hours. Any teammate can re-run processing on a stored video
("Process now"/"Process again"), reading it from storage.

- **Why not Vercel Blob any more:** the hub ran on Blob on Vercel's free plan,
  which allows 1 GB of storage in all and 2,000 upload operations a month
  (every 16 MB piece is one), and going over any limit locks the store for
  30 days. A single 5 GB camera file could never fit, which is why big
  uploads never finished.
- **Settings (Vercel → content-hub → Environment Variables):** `R2_ACCOUNT_ID`,
  `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` (an R2 Account API
  token "content-hub", Object Read & Write on this bucket only). To change the
  key, roll it in Cloudflare (R2 → Manage API tokens), paste both new halves
  here and redeploy. With no R2 settings the hub falls back to Blob
  (`BLOB_READ_WRITE_TOKEN`), and with neither (local development) to
  `.footage-dev/` on disk.
- **The bucket's CORS policy** must allow GET, PUT and HEAD from the hub's
  address (`https://content-hub-theta-one.vercel.app`) and expose `ETag`, or
  uploads stop with "Storage didn't confirm the piece". A new domain for the
  hub goes into AllowedOrigins too; preview deployments aren't in it, so they
  can't upload or play video.
- **The move from Blob** happens by itself: while `BLOB_READ_WRITE_TOKEN` is
  still set, anything not yet in R2 is read from Blob (and copied across on
  the way), and each hub and library request copies more in the background
  (`after()`), never over a newer copy in R2 (`If-None-Match: *`). When all
  of it is across, `_storage/moved-from-blob.json` is written and Blob is
  never asked again. Blob keeps its copy as a backup; the Vercel logs show
  `[move]` lines while it runs.
- **Cost:** $0.015 per GB a month after the first 10 GB (1 TB is about $15),
  nothing for watching or downloading, and the operations a library this size
  uses fall inside the free allowance.
- **Testing:** `R2_PREFIX=test-x/` puts everything under a throwaway prefix in
  the bucket; `R2_MOVE_FROM_LOCAL=1` makes `.footage-dev/` stand in for Blob,
  to try the move. A browser test has to run at the hub's real address for
  CORS (map the name to a local TLS front). `R2_DEBUG=1` logs every R2
  request.

Code: `src/lib/footage/r2.ts` (R2 requests and signed links),
`src/lib/footage/store.ts` (the three kinds of storage and the move),
`src/app/api/library/`, `src/app/library/`.

**The clipping team's footage** (`/clip/footage#k=…`, no hub password): in a
clipper's dialog on Clipping › Clippers, **Footage library** gives them none,
all of it, or chosen folders (and their sub-folders), and shows the link to
send. They get the same search, smart search and hover scrub, watch in full
quality and **Download original**, read-only: no folder, tag or note editing,
no processing, no About note, and GPS reduced to the city. Every call goes
through `/api/clip/library/*`, which checks the key and the folder on each
request (a video outside their folders is a 404, its file included), so
taking access away works within about 20 seconds for anything they open
next; a video they already had open plays on until its signed link runs out
(2 hours for clippers). A **Raw footage** card on
their `/clip` page links to it. Code: `src/app/clip/footage/`,
`src/app/api/clip/library/`, `clipServer.footageFor`.

**At scale:** R2 storage is about $15 per TB a month (5 TB is roughly $75),
and watching or downloading costs nothing. The catalog loads every
video's record into the browser and searches there; that's fine into the
low thousands of videos, and search should move to the server before tens
of thousands. Chrome on some computers can't play HEVC (iPhone "High
Efficiency") video; Safari can.

## Studio

`/studio` cuts library footage into a finished video, CapCut-style.

- **Start an edit** with New short (9:16, for Reels, TikTok and Shorts) or
  New YouTube video (16:9, 1920×1080; clips come in whole, and its captions
  start in a lower-third YouTube look). Both open on the clip picker. An
  edit also starts from a moment in the footage library (Edit in Studio) or
  a pipeline card (Edit video: linked to the card, takes its title and
  overlay). Any edit can switch shape at the top, and export in several.
- **Shorts from a long video** (Studio › Shorts from a long video, or Find
  shorts on any library video over a minute): Claude (Sonnet 5.5,
  `/api/studio/shorts`) reads the transcript as numbered lines and picks the
  moments that stand on their own (a hook up front, a payoff at the end, no
  "like I said earlier"), 15–30, 30–60 or 60–90 seconds, up to 5, 10 or 20,
  best first, each with a score, a title, the hook to put on screen, a post
  caption and its pillar. Cuts land on the transcript's own line times, never
  a guessed timestamp. Watch any of them, fix a title or hook, untick the
  weak ones, and Make N shorts: each becomes a 9:16 edit with its hook on
  screen and, if chosen, a pipeline card in Editing (caption, hook, where it
  was clipped from), the dead space cut and captions timed word by word.
  What Claude found is kept in that browser per video, so coming back
  doesn't ask again.
- **Timeline**: a ruler to scrub on, the clips (red marks where something was
  cut out), the zooms, the sound's waveform and the music. Zoom in to slice
  precisely; long edits scroll. Drag across the waveform to select a
  stretch, then Cut out (or Delete). Space plays and pauses from anywhere
  but a text box; ← → step a frame (a second with Shift). The playhead
  drags: paused stays paused, playing carries on from where it's let go.
  ⌘Z / ⇧⌘Z undo and redo (a slider drag is one step; every tool is its own).
- **Remove dead space** cuts the silences between what's said from every
  clip (Tight 0.25 s+, Natural 0.45 s+, Loose 0.8 s+, keeping a little air
  either side). Pauses come back with one tap; cuts made by hand stay. The
  waveform is measured in the browser (`lib/studio/peaks.ts`, kept in
  IndexedDB) from the library copy.
- **Auto captions** listen to the clips in the browser and time every word
  (Whisper through Transformers.js, the `_timestamped` models on WASM; same
  CDN as the library). Where word timing can't load, each phrase's words are
  spread across it. Wording can be fixed or hidden per line, for that edit.
- **AI zoom** (Subtle / Normal / Strong): Claude (Sonnet 5.5,
  `/api/studio/emphasis`) reads the captions as numbered words and picks the
  lines an editor would punch in on (the hook, a number, the turn, the call
  to action). Each becomes an eased zoom on its clip; Strong lines zoom
  further. Zoom here adds one by hand at the playhead.
- **Caption styles**: 12 presets (LeadLab bold, Punchy, Wide, Karaoke,
  Boxed, Neon, Bouncy, YouTube…) and then every control: any font (14
  built in, plus uploads), size, italic, caps, letter spacing, colour, the
  spoken word in any colour or with a box behind it (and a grow), outline
  (colour, width), shadow (colour, opacity, blur, distance, angle),
  background box (colour, opacity, roundness, padding, border), words at
  once and height. Animations: pop, bounce, rise, slide, fade, word by word,
  zoom.
- **Hook text**: the banner, in 8 styles (Instagram white, black box, glass,
  lilac, yellow sticker, red caps, outline, wide headline) with the same
  controls as captions, plus position, line width, how long it shows and an
  animation (pop, rise, slide, fade, typewriter). **Line under it** is a
  second line (white on Instagram blue to start; black, white, red, yellow or
  no box in a tap, any style under More styling) that sits right under the
  banner however many lines the banner wraps to, or at its own height.
- **Banner versions for trial reels**: under the banner, **Test other
  banners** lists up to 10 lines (A to J), everything else the same. **Write
  with Claude** (Sonnet, `/api/studio/hooks`) adds lines that each take a
  different hook type, told what's said in the clip, the line under it and
  the lines you already have. Tap a letter to see that one on the video.
  Export then makes every version at once ("<title> B 9x16"), and **Save to
  Footage and line up N trial reels** puts each in Footage › Exports (not
  re-transcribed) and on the calendar as one trial reel test: one account,
  minutes apart, one caption. On Today, each version has its own **Video**
  button: on a phone it opens the share sheet (Save Video, or straight to
  Instagram), on a computer it downloads.
- **Fonts**: Druk Wide is a paid Commercial Type font, so it can't be built
  in: upload the licensed .otf (Captions or Hook text › Font) and the whole
  team can use it. Unbounded Black is the free wide stand-in. Uploads live
  in shared storage under `studio/fonts/`.
- **Music**: upload a song or sound (or pick one the team uploaded, under
  `studio/audio/`), set its volume, where in the song to start, and fade
  in/out. The clips' own sound has its own volume (up to 200% in the
  export).
- **Export** 9:16, 4:5, 1:1 and 16:9. The video is made in the browser
  (Mediabunny + WebCodecs): each clip is streamed from the library, drawn
  frame by frame with the same `drawFrame` the preview uses, and encoded as
  MP4 (H.264/AAC) where the browser can, WebM (VP9/Opus) otherwise. Sound
  is made in 8-second windows ahead of the frames. An edit over 3 minutes
  asks where to save first (Chrome/Edge) and streams to that file, so a
  long YouTube video never has to fit in memory. Short exports download and
  can be saved to Footage › Exports for the team.

Edits are small records (no video in them) in the shared hub, so the team
sees and edits the same ones. Code: `src/lib/studio/` (`types.ts` model and
segments, `captions.ts`, `render.ts`, `export.ts`, `ops.ts` the tools,
`peaks.ts`, `fonts.ts`, `presets.ts`), `src/components/studio/`,
`src/app/studio/`, `src/app/api/studio/`.

## LUTs

`/luts` (Ship › LUTs) is where the team keeps its colour LUTs, so a new
editor finds every look in one place and downloads what they need. Editors
sign in with the hub password like everyone else.

- **Add** with Upload LUTs, or drop files anywhere on the page, several at
  once. Any file goes in (.cube, .3dl, .look, .xmp, a .zip pack…); from a
  dropped folder only the LUT formats are taken, not its read-me or preview
  stills. A file of the same name and size as one already there is skipped,
  so dropping a folder again only adds what's new. A LUT appears for the team
  once its file is in (nothing half-uploaded is ever listed); moving around
  the hub doesn't stop an upload, closing the tab does (it warns first).
- **Each card** has the name (from the file name to start), the camera or log
  profile it's for (guessed from the name: "SLog3_to_Rec709" is tagged
  S-Log3), the format, the size of a .cube table ("33-point 3D"), notes ("use
  at 60%") and **Download**, which saves the original file under its own name.
  The pencil changes name, profile and notes; the bin deletes it for everyone,
  file included. With two or more profiles there's a filter by profile, and
  from six LUTs a search.
- **Preview** (.cube files only, 1D or 3D): the LUT applied in the browser,
  before on the left, after on the right; drag across the picture to move the
  split, and **Strength** mixes back towards the original like an editing
  app's intensity. Preview on a test chart (every hue, a grey ramp and the
  ColorChecker), on a frame from the footage library (pick the video and the
  moment), or on a still of your own. The choice is remembered in that
  browser. A LUT for log footage only looks right on a frame shot in that log;
  the preview is trilinear, so it can differ slightly from Resolve's
  tetrahedral, close enough to judge a look by. LUTs inside a .zip can't be
  previewed.

Files sit in shared storage under `studio/luts/` (R2, `.footage-dev/` locally),
uploaded the way Studio's fonts and music are, and always stored and served as
plain bytes (`application/octet-stream`), so a LUT only ever downloads. Up to
2 GB each. The claude.ai copy has no shared storage, so the page only says the
library is in the hosted hub. Code: `src/app/luts/page.tsx`, `src/lib/luts.ts`
(records, uploads, delete, profile guess), `src/lib/cube.ts` (reading and
applying .cube), `src/components/luts/Preview.tsx`, `frameAt` in
`src/lib/footage/media.ts`.

## Calendar

`/calendar`, four tabs:

- **Calendar**: week and month views of every post (planned, posted,
  skipped), every card's due date and every recording day. Drag any of them to
  another day; times stay the same. One video on many accounts shows as one
  line ("×13"); open it for the posting checklist. Recorded videos with
  nothing scheduled wait in **Ready to schedule**: drag one onto a day. A
  heads-up shows when next week is short of the goals.
- **Recording days** (batch mode): plan a session, line up 5 to 10 scripts
  (one tap adds everything Ready to record, or ask Claude what to record),
  then **Start recording**: the teleprompter runs them back to back
  (← → between scripts) and each one ticked moves its card to Recorded.
- **Weekly review**: the week's numbers (videos posted, views logged, days
  active, goals, best posts), four questions (what worked, what didn't, what
  you learned, the focus for next week) and **Draft my review**: Claude reads
  the week and writes double down / drop / test next. The latest review's
  focus goes to Claude with every request.
- **Goals**: videos a week per platform and pillar. A video counts once per
  platform however many accounts it goes to (100 clipping pages posting one
  reel is one Instagram post toward the goal).

## Analytics

`/analytics`, four tabs:

- **Results**: posts, views, shares, saves and follows for 7 / 30 / 90 days
  against the period before, and every post's numbers in a sortable table.
  Numbers are typed in from the app's insights (the platforms only share them
  with a connected app, which is Phase 5): one post at a time, or every post
  waiting on one **Log results** sheet. "12.4k" works. Logging results moves
  the card to Analysed.
- **What's working**: the median per post (so one viral video doesn't flatter
  its group) by hook type, pillar, length, platform, time and day posted,
  overlay text, trending sound, account type and trial reel, for views,
  % watched, shares, saves or follows. Groups under 3 posts are faded.
  **Tag hook types** has Claude (Haiku, `/api/analytics/hooks`) sort every
  card's hook into the hook library's types; each can be changed on its card.
- **Trial reel tests**: two to ten versions of one thing (the line on
  screen, the spoken hook, the caption, the sound…), each planned as an
  Instagram trial reel. Banner tests made in Studio (above) come with each
  version's video. Log each version's numbers, pick the winner (it says when
  the gap is too small to trust, and waits until every version has numbers)
  and put it on the card; a Studio banner test puts it back on screen in the
  edit too. What a test taught you goes to Claude.
- **Trending audio**: sounds spotted in the app, from spotted to saved to
  used to faded, with how posts using each did. The platforms don't let other
  apps attach their music, so a post with a sound reminds whoever posts it to
  add it in the app. **Ask Claude what's trending** searches the web.

**Feedback into Claude**: once 3 posts have views, every Claude request
carries a short summary of what has performed (best hook types, pillars,
lengths, times, top posts, what tests taught), the goals and this week's
progress, what's scheduled, the next recording day and the last review's
focus (`lib/insights.ts` `performanceSummary`, `lib/plan.ts` `planSummary`).
An open card also sends its posts and results.

## Accounts and scheduling

`/accounts` keeps your main profiles and every clipping page: paste handles
or links (a hundred at once), pick the platform, main or clipping, a group
("IG clips A") and what they post. Only handles are stored, never logins.

**Schedule** (from the Calendar, a card's Posts tab, or Accounts) sends one
video to many accounts: tick whole groups or single accounts, the first time,
the minutes between posts and a random ± so clipping pages never post in the
same minute or on a visible beat (held to 30% of the gap, so no two land
closer than 40% of it). **A caption per account** has Claude
(Sonnet, `/api/plan/captions`) write different captions per platform, which
take turns across the accounts. Posts can carry a trending sound and go out
as trial reels.

Until a posting service is connected (the last step), posting is a
checklist: **Today › Posting today** lists what's due with the caption to
copy and the account to post from; tick it off, or mark a whole group posted
at once. The first post moves its card to Posted.

## Clipping

`/clipping` runs a team of clippers who post your clips from their own
accounts and get paid only for real views from the United States.

**Clippers** each get a private link (`/clip#k=…`, no hub password): the
clips to post, their accounts, their posts and earnings, and a leaderboard.
Copy the link from the Clippers tab and send it to them; **New link** cuts
off the old one, and removing a clipper turns their link off. A clipper's
link opens only their own records, never the rest of the hub. A clipper
can also be given the raw footage library, all of it or chosen folders
(see Footage library above).

**Drops** send a clip to every clipper at once: a video from the footage
library (exports first), hooks and captions (Claude writes caption variants),
a brief, the platforms, a rate per 1,000 US views (or each clipper's own), a
cap per post and a budget. Each clipper sees the hooks and captions in a
different order, so a hundred pages don't post the same words.

**What a clipper sends:** they add each account with a screenshot of
the profile and Instagram's "About this account" (just the profile on other
platforms), which Claude reads for the handle, where it's based, when it
joined and its followers.
For each post, the link and screenshots of its insights: Claude (Sonnet,
`src/lib/proofs.ts`) reads the views, likes, comments, shares, saves, reach
and the viewers' countries, and notes anything that doesn't add up. Typed
numbers fill gaps; a typed number that disagrees with the screenshot is
flagged. They send a fresh screenshot later with **Update numbers**.

**Review** (`src/lib/clipping.ts` `flagsFor`) marks each post Likely fake,
Check it or Looks clean: the same link twice, views that went down between
readings (the platform removing fake views), likes + comments + shares under
0.4% of 5,000+ views, an account based abroad, under 20% (or 50%) US viewers,
no country breakdown, no screenshots, a screenshot showing another handle, a
new account with 50k+ views, every view on day one then nothing, and
Claude's own concerns. Approving pays views × US share ÷ 1,000 × the rate,
capped per post and by what's left of the drop's budget. **Approve N clean
posts** does the clean ones past their hold in one go.

**Payouts:** an approved post is payable 7 days after it went up
(`HOLD_DAYS`), long enough for fake views to be cleaned out and show. Pay
makes a payout of a clipper's payable posts; download the spreadsheet, send
the money however you pay them, then **Mark paid**. Money never goes through
the hub.

**Overview:** this month's views, verified US views, money owed, posts
waiting to be checked (and how many look fake), clippers ranked by verified
US views, and where every account is based.

What the screenshots can't promise: a screenshot can be edited. The flags
catch what bought views usually leave behind, and the 7-day hold catches
views the platform removes, but the real fix is the platforms' own numbers:
connecting each account through the Instagram Graph API (reach by country)
and TikTok's Business API (audience countries) would replace the
screenshots. TikTok doesn't show where an account was made, only its profile.

The hub never creates accounts: Instagram and TikTok ban accounts made in
bulk, and the ones linked to them, in waves. Accounts are made by hand by
the team or the clippers, then added here.

## Edit requests

`/requests` (Ship › Edit requests) replaces sending the editor reels to copy
in Discord, where they got buried. **New request**: paste the link (or a
whole message, every link in it is picked up), say what to copy, and
optionally our own video from the footage library, a due date, how many
versions you want and a card. The editor signs in with the hub password like
everyone else.

He presses **Start**, then pastes the link to each version he made (Drive,
Frame.io, Dropbox…): several links in one paste become V1, V2, V3 in that
order. When the last of the versions asked for is added, the request marks
itself done and moves to Done; without a number he presses **Mark done**.
On each version: **Use this** marks the one you're posting, **Send back**
asks for a change on that one with a note, and **Ask for changes** sends the
whole request back. A sent-back request goes to the top of Open with the
note on it; a fix doesn't finish it by itself, he presses Mark done when
it's all fixed.

The menu shows how many are open, and Today lists them. Changes reach the
other device within about a minute, or at once when its tab is opened.
There are no per-person logins: anyone signed in can press any button.

**From Claude on your phone.** **Connect** (on Edit requests) gives a
private link for a claude.ai custom connector (Settings › Connectors › Add
custom connector, advanced settings blank) and instructions to paste into
the Video Content project. Send Claude a reel there and it adds the request
(`add_edit_request`); ask what's waiting or what's done and it reads them
back with his version links (`list_edit_requests`). The link is the
password; **New link** cuts the old one off. It's MCP over plain HTTP POST
at `/api/mcp/<key>` (`src/app/api/mcp/[key]/route.ts`), the same shape as
the Lead Lab Discord connector. The key and the webhook below live in
`settings/requests.json` in storage, never in the synced hub.

**Discord.** Paste the content team channel's webhook into Connect, and
optionally the editor's Discord user ID: the hub posts when a request comes
in or is sent back (mentioning him) and when one is done (with his version
links). It posts from the server after a save (`src/lib/requestsServer.ts`
`pingRequests`), so it works whoever made the change, and only for what
happened in the last two hours, so a hub put back from a browser doesn't
repost old requests.

## On your phone

Open the hub in Safari, tap Share → **Add to Home Screen**. It opens full
screen with its own icon, like an app. In Chrome on a laptop, use the install
icon in the address bar.

## What's in Phase 1

| Screen | What it does |
| --- | --- |
| Today | What's posting today (the checklist), this week's goals, the next recording day, results and weekly-review nudges, this week vs last week, up-next queue, consistency grid and streaks, pipeline bottleneck, pillar mix |
| Pipeline | 10-stage board or list (Idea → Analysed). Drag cards; open one to edit hooks, overlay text, script, caption, notes and linked stories |
| Ideas | Ideas by pillar, one-click "script it", and an idea generator for when you're blank |
| Voice Lab | Talk (live transcription in Chrome/Edge/Safari) or paste; builds your voice corpus and voice profile; anti-AI checker |
| Hooks & overlays | 15 hook types and 12 on-screen text patterns with examples per pillar, plus the trial reel testing routine |
| Story bank | Your stories and lessons, with questions to draw them out; "interview me" and "turn into a video" |
| Swipe file | Save videos that stopped your scroll; Claude breaks down the pattern |
| Playbooks | Frameworks from 10 content coaches, plus retention and YouTube packaging principles, with sources |
| Settings | Claude connection status, backup / restore, roadmap |

Every card editor has a **teleprompter** (space to play, arrows for speed,
mirror mode) and Claude actions that write straight into the card.

Shortcuts: `C` capture an idea, `⌘K` / `Ctrl+K` search and jump, `⌘J` /
`Ctrl+J` open Claude, `Esc` close.

## Where data lives

The hub is shared. Everyone who signs in sees the same cards, stories, voice
notes, voice profile, swipe file and streak, and the same footage library.
Claude chats stay on each device (IndexedDB).

**Team sync** keeps each browser's copy in step with one document on the
server, `hub/state.json` in the same private R2 bucket as the footage
(`.footage-dev/` when run locally):

- Edits save in the browser first, as before, then go up a few seconds
  later (batched while typing, sent at once when the tab is hidden). Other
  people's edits come down every minute while someone is using the tab, and
  whenever it comes back into view. The cloud in the top bar shows the state;
  click it to sync now.
- A tab nobody has touched for 5 minutes stops checking, and the server
  answers repeat checks from memory for 20 seconds (from Blob's days, when
  every check counted against the plan; on R2 they're within the free reads). Each save numbers the hub
  (`rev`), so a browser never steps back to an older copy.
- Each card, story, voice note and swipe item keeps its own `updatedAt`, and
  the newest copy wins, one record at a time. Two people working on
  different cards never collide. If two people edit the *same* card in the
  same minute, the later save wins the whole card.
- A deleted record leaves a dated tombstone, so a browser with an old copy
  can't bring it back.
- Offline edits wait in the browser and go up when it's back online.
- The server writes only if nobody wrote in between (`If-Match` on R2, asked
  for uncompressed so its version tag stays exact), and
  otherwise re-reads and merges again, so simultaneous saves all land.
- **Reset** and **Restore from backup** replace the hub for the whole team.
  They start a new generation, and every browser takes it on its next sync.
- The first time a browser syncs, it merges what it had with the team's
  hub. Starter cards nobody touched follow the team.

The calendar, results, tests, sounds, goals, recording days, reviews,
accounts, clippers, drops, clippers' posts, payouts, edit requests and LUTs
are shared the same way (one record per post, account, test…). Clippers'
routes write to the same document on the server (`src/lib/hubServer.ts`
`changeHub`), and their proof screenshots sit privately under
`clipping/proof/`, shown only to someone signed in.

Studio's uploaded fonts and music sit in the same store, under
`studio/fonts/` and `studio/audio/`, for the whole team, and the LUT
library's files under `studio/luts/`.

Use **Settings → Download backup** to keep a copy any time. The claude.ai
copy has no server, so it keeps its data in that browser.

## Roadmap

1. **Shell + writing system** (this)
2. Studio (built): the searchable footage library, editing, auto captions, AI zoom, overlays, music, exports, repurposing long videos into shorts
3. Calendar and habit (built): calendar, posting goals, batch recording days, weekly review
4. Analytics and testing (built): results per post, what's working, trial reel A/B tests, trending audio, results fed back into Claude
5. Accounts and publishing: accounts, groups and multi-account scheduling with staggered times and caption variants (built, posted from a checklist); next, connecting a posting service so posts go out on their own
6. Clipping network (built): clippers' private links, drops, proof read by Claude, fake-view flags, pay for US views only, payouts. Next: connecting clippers' accounts through the platforms' APIs in place of screenshots

## Code map

- `src/app/*/page.tsx`: one file per screen
- `src/app/api/claude/route.ts`: the server route that talks to Claude (streams thinking, text, searches and sources)
- `src/lib/chats.ts`: saved chats and the send/stream/stop logic; `src/components/chat/`: the chat UI
- `src/lib/store.ts`: all hub data and actions (Zustand, saved to localStorage)
- `src/lib/studio/`, `src/components/studio/`: the Studio editor (see Studio above)
- `src/lib/luts.ts`, `src/lib/cube.ts`, `src/components/luts/`: the LUT library and its preview (see LUTs above)
- `src/lib/plan.ts`: posts, goals, staggered times, marking posted, Claude's plan summary; `src/components/plan/`: calendar, schedule and post dialogs, recording days, weekly review, goals
- `src/lib/insights.ts`: results compared by hook type, pillar, length and time, test winners, Claude's performance summary; `src/components/analytics/`: the Analytics tabs and the test dialog
- `src/lib/clipping.ts`: the clipping rules (flags, pay, hold, links), shared by the portal and the Clipping screen; `src/lib/proofs.ts`: Claude reading screenshots; `src/lib/clipServer.ts`: the portal's key check, rate limit and proof storage; `src/app/clip/`, `src/app/api/clip/`: the clipper portal; `src/components/clipping/`: the Clipping tabs
- `src/lib/hubServer.ts`: reading and writing the shared document on the server (used by `/api/hub` and the clipper routes)
- `src/lib/hookTypes.ts`: the hook library's type names (a small copy of research.json's)
- `src/lib/sync.ts`: team sync in the browser; `src/lib/hubsync.ts`: the shared document and its merge rules; `src/app/api/hub/route.ts`: the server side
- `src/lib/seed.ts`: starter ideas, story prompts and your first voice samples
- `src/lib/antiAi.ts`: the phrases that make writing sound generated
- `src/lib/research.json`: the coach, hook and overlay research
- `src/components/shell/`: sidebar, Claude panel, command palette
