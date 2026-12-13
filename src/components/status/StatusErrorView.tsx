"use client";

import { useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { attemptSkewReload } from "@/lib/deploymentSkew";
import { StatusScene } from "@/components/status/StatusScene";
import { thrownRateLimitSeconds } from "@/lib/rateLimit";
import {
  rateLimitLead,
  readStatusLocaleFromCookie,
  statusCopy,
} from "@/i18n/statusPages";

type AppError = Error & { digest?: string };

function subscribeNever() {
  return () => {};
}

function readClientLocale() {
  return readStatusLocaleFromCookie(document.cookie);
}

function readServerLocale() {
  return "uk";
}

export function StatusErrorView({
  error,
  reset,
  layout = "page",
}: {
  error: AppError;
  reset: () => void;
  layout?: "page" | "embed";
}) {
  const locale = useSyncExternalStore(
    subscribeNever,
    readClientLocale,
    readServerLocale,
  );

  useLayoutEffect(() => {
    attemptSkewReload(error);
  }, [error]);

  useEffect(() => {
    console.error(error);
  }, [error]);

  const copy = useMemo(() => statusCopy(locale), [locale]);
  const seconds = thrownRateLimitSeconds(error);
  const message =
    seconds == null
      ? null
      : { title: copy.rateLimited.title, lead: rateLimitLead(locale, seconds) };

  return (
    <StatusScene
      variant="error"
      copy={copy}
      layout={layout}
      reset={reset}
      digest={error.digest}
      message={message}
    />
  );
}
