"use client";

import { unstable_rethrow } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  useCallback,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import {
  rateLimitSeconds,
  thrownRateLimitSeconds,
} from "@/lib/rateLimit";
import css from "./RateLimitToast.module.css";

export async function runServerAction<T>(
  run: () => Promise<T>,
  onLimited: (seconds: number) => void,
): Promise<{ ok: true; value: T } | { ok: false }> {
  try {
    const value = await run();
    const seconds = rateLimitSeconds(value);
    if (seconds != null) {
      onLimited(seconds);
      return { ok: false };
    }
    return { ok: true, value };
  } catch (error) {
    unstable_rethrow(error);
    const seconds = thrownRateLimitSeconds(error);
    if (seconds != null) {
      onLimited(seconds);
      return { ok: false };
    }
    throw error;
  }
}

export function useRateLimitToast() {
  const t = useTranslations("RateLimit");
  const [seconds, setSeconds] = useState<number | null>(null);
  const notify = useCallback((next: number) => {
    setSeconds(next);
  }, []);

  useEffect(() => {
    if (seconds == null) return;
    const id = window.setTimeout(() => setSeconds(null), 6000);
    return () => window.clearTimeout(id);
  }, [seconds]);

  const toast =
    seconds == null ? null : (
      <p className={css.toast} role="status">
        {t("tooMany", { seconds })}
      </p>
    );

  return { notify, toast };
}

/** Form action for `useActionState`. A limit keeps the previous state and shows the toast. */
export function useGuardedFormAction<State>(
  action: (prev: State, formData: FormData) => Promise<State>,
  onLimited: (seconds: number) => void,
): (prev: State, formData: FormData) => Promise<State> {
  return useCallback(async (prev: State, formData: FormData) => {
    const outcome = await runServerAction(
      () => action(prev, formData),
      onLimited,
    );
    if (!outcome.ok) return prev;
    return outcome.value;
  }, [action, onLimited]);
}

/** Drop-in form for a server action that redirects, or returns a rate-limit result. */
export function GuardedForm({
  action,
  className,
  children,
}: {
  action: (formData: FormData) => Promise<unknown>;
  className?: string;
  children: ReactNode;
}) {
  const { notify, toast } = useRateLimitToast();
  return (
    <>
      <form
        className={className}
        action={async (formData) => {
          await runServerAction(() => action(formData), notify);
        }}
      >
        {children}
      </form>
      {toast}
    </>
  );
}
