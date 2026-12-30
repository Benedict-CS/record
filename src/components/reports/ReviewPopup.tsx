"use client";

import { useEffect, useState } from "react";
import { ReviewSheet } from "@/components/reports/ReviewSheet";
import { dueReviews, REVIEW_SEEN_KEY, type ReviewPeriod } from "@/lib/period-review";
import { safeStorage } from "@/lib/safe-storage";
import { whenInitialSyncSettled } from "@/lib/sync/engine";

/** Home, first visit of a month: last month's review (January: the year's). */
export function ReviewPopup({ today }: { today: string }) {
  // With the month it was opened in: a card closed after midnight must not count as the next month's.
  const [shown, setShown] = useState<{ monthKey: string; periods: ReviewPeriod[] } | null>(null);
  const monthKey = today.slice(0, 7);

  useEffect(() => {
    // Opened from a reminder to add an entry: do not get in the way.
    if (window.location.hash) return;
    const due = dueReviews(`${monthKey}-01`, safeStorage.get(REVIEW_SEEN_KEY));
    if (due.length === 0) return;
    let cancelled = false;
    // Wait for the first sync, so the totals include entries from other devices.
    void whenInitialSyncSettled().then(() => {
      if (cancelled || document.querySelector('[role="dialog"]')) return;
      setShown({ monthKey, periods: due });
    });
    return () => {
      cancelled = true;
    };
  }, [monthKey]);

  if (!shown) return null;
  return (
    <ReviewSheet
      periods={shown.periods}
      reportLink
      hideWhenEmpty
      onClose={() => {
        safeStorage.set(REVIEW_SEEN_KEY, shown.monthKey);
        setShown(null);
      }}
    />
  );
}
