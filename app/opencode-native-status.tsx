"use client";

import type { OpenCodeClient } from "@opencode/client";
import { useEffect, useState } from "react";

export function NativeOpenCodeStatus({
  client,
  sessionId,
}: {
  client: OpenCodeClient;
  sessionId: string | undefined;
}) {
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    if (!sessionId) return;
    let active = true;
    void client.session.get({ sessionID: sessionId }).then(
      () => {
        if (active) setUnavailable(false);
      },
      () => {
        if (active) setUnavailable(true);
      },
    );
    return () => {
      active = false;
    };
  }, [client, sessionId]);

  return unavailable ? (
    <p role="status" className="px-4 py-2 text-xs text-amber-700 dark:text-amber-300">
      Could not confirm this opencode session. Sending remains available after reconnecting.
    </p>
  ) : null;
}
