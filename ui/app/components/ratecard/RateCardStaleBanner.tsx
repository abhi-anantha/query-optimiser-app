import React, { useState } from "react";
import { functions } from "@dynatrace-sdk/app-utils";
import { Button } from "@dynatrace/strato-components/buttons";
import { MessageContainer } from "@dynatrace/strato-components/content";
import type { FetchRateCardResult, ResolvedRateCard } from "../../types/rateCard";

export interface RateCardStaleBannerProps {
  rateCard: ResolvedRateCard | undefined;
  isAdmin: boolean;
  refetchRateCard: () => void;
  onRateCardChanged: () => void;
}

/** R2 (U8): shown at the top of the app shell when the fetched rates are more than 30 days old.
 * Never shown when rates were never fetched (public rates are in use; the Connection section says so). */
export function RateCardStaleBanner({ rateCard, isAdmin, refetchRateCard, onRateCardChanged }: RateCardStaleBannerProps) {
  const [fetching, setFetching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!rateCard?.stale || rateCard.staleDays === null) return null;
  const days = rateCard.staleDays;

  const handleRefresh = async () => {
    setError(null);
    setFetching(true);
    try {
      const response = await functions.call("fetchRateCard", { data: {} });
      const result = (await response.json()) as FetchRateCardResult;
      if (result?.ok) {
        refetchRateCard();
        onRateCardChanged();
      } else {
        setError(result?.message ?? "Fetch failed. The previous rates are kept.");
      }
    } catch {
      setError("Fetch failed. The previous rates are kept.");
    } finally {
      setFetching(false);
    }
  };

  return (
    <MessageContainer variant="warning">
      <MessageContainer.Description>
        {isAdmin
          ? `Rates were last fetched ${days} days ago.`
          : `Rates were last fetched ${days} days ago. Ask an app admin to refresh them.`}
        {error && <> {error}</>}
      </MessageContainer.Description>
      {isAdmin && (
        <MessageContainer.Actions>
          <Button onClick={() => void handleRefresh()} disabled={fetching} loading={fetching}>
            Refresh rates
          </Button>
        </MessageContainer.Actions>
      )}
    </MessageContainer>
  );
}
