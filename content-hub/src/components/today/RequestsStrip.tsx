"use client";

import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { DueDate } from "@/components/DueDate";
import { Badge, Card } from "@/components/ui";
import { REQUEST_STATUS, isOpen, requestName, sortRequests } from "@/lib/requests";
import { useHub } from "@/lib/store";

/** Edit requests still with the editor, so a sent-back one is seen the day it comes back. */
export function RequestsStrip() {
  const requests = useHub((s) => s.requests);
  const open = sortRequests(requests.filter(isOpen));
  if (!open.length) return null;

  return (
    <div data-today-requests>
      <Card
        title={`${open.length} edit request${open.length === 1 ? "" : "s"} waiting`}
        action={
          <Link href="/requests" className="flex items-center gap-1 text-xs text-faint hover:text-ink">
            Open <ArrowRight className="size-3" />
          </Link>
        }
      >
        <ul className="divide-y divide-line">
          {open.slice(0, 4).map((r) => {
            const st = REQUEST_STATUS[r.status];
            return (
              <li key={r.id}>
                <Link href="/requests" className="flex items-center gap-2.5 px-4 py-2.5 hover:bg-surface-2">
                  <Badge tone={st.tone}>{st.label}</Badge>
                  <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{requestName(r)}</span>
                  {r.due && <DueDate date={r.due} />}
                </Link>
              </li>
            );
          })}
        </ul>
        {open.length > 4 && <p className="px-4 pb-3 pt-1 text-xs text-faint">and {open.length - 4} more</p>}
      </Card>
    </div>
  );
}
