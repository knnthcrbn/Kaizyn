import { expandResponse } from "@/lib/footage/expand";

// Widens a footage search with Claude (see lib/footage/expand.ts).
export async function POST(req: Request) {
  return expandResponse(req);
}
