import { failure, structured } from "./claude";
import { aboutBlock, readSettings } from "./settings";

// Turns a search into the other ways it might have been said or shown, so
// "$1 million month" also finds "a million a month" and "1M/month", and an
// idea ("recovery") finds what would be on screen for it ("wheelchair").
// Used by the hub (/api/library/expand) and clipper pages (/api/clip/library/expand).
const SYSTEM = `Expand a search over raw video footage (transcripts of what was said, and descriptions and tags of what was on screen) into other ways the same thing might have been said or shown.
Return 4 to 12 lowercase terms of 1 to 4 words each, starting with the original. Include:
- spoken variants ("a million a month", "1 million a month", "seven figures a month") and common misspellings a transcript might contain
- synonyms ("puppy" for dog) and brand and model names ("tesla", "model y" for tesla)
- when the search is an idea or topic, the things that would be on screen for it in this creator's footage ("recovery": "wheelchair", "physical therapy", "hospital"; "home": "living room", "kitchen", "couch"), using what the creator has told you about themselves
Never add unrelated topics.`;

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["terms"],
  properties: { terms: { type: "array", items: { type: "string" } } },
};

/** Answers a widen-this-search request: { terms } or { error } with its status. */
export async function expandResponse(req: Request) {
  const { q } = (await req.json().catch(() => ({}))) as { q?: string };
  const query = q?.trim().slice(0, 200);
  if (!query) return Response.json({ error: "Empty search." }, { status: 400 });
  try {
    const { about } = await readSettings();
    const out = await structured<{ terms: string[] }>({
      system: SYSTEM + aboutBlock(about),
      content: [{ type: "text", text: query }],
      schema: SCHEMA,
      maxTokens: 600,
    });
    const terms = [...new Set([query.toLowerCase(), ...out.terms.map((t) => t.toLowerCase().trim())])].filter(Boolean).slice(0, 14);
    return Response.json({ terms });
  } catch (err) {
    const { message, status } = failure(err);
    return Response.json({ error: message }, { status });
  }
}
