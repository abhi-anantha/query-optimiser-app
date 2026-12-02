import React, { useState } from "react";
import { useCachedAppFunction } from "../lib/appFunctionCache";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Heading, Paragraph, Text } from "@dynatrace/strato-components/typography";
import { MessageContainer } from "@dynatrace/strato-components/content";
import { RateCardEditor } from "../components/ratecard/RateCardEditor";
import { RateCardConnection } from "../components/ratecard/RateCardConnection";
import { RateCardRatesTable } from "../components/ratecard/RateCardRatesTable";
import { RetainByBucketTable } from "../components/ratecard/RetainByBucketTable";
import { IngestByBucketTable } from "../components/ratecard/IngestByBucketTable";
import { AdminAccessPanel } from "../components/settings/AdminAccessPanel";
import { rateCurrencyLabel, ratesCurrencyLabel } from "../lib/rateCardFormat";
import type { IngestByBucketRow, MetricsQueryZeroCheckRow, ResolvedRateCard, RetainByBucketRow } from "../types/rateCard";
import type { AdminEntryView, ResolvedAdminAccess } from "../types/adminAccess";

export interface RateCardValidationProps {
  /** Live value from the app-level TimeframeSelector — same wiring as every other tab. */
  timeframe: { from: string; to: string };
  /** Lifted to App.tsx (the common ancestor of every tab) since this value also gates
   * which tabs render there — now surfaced inside AdminAccessPanel (see that component)
   * rather than a separate section on this page. */
  showAttributionTab: boolean;
  onToggleAttributionTab: (checked: boolean) => void;
  attributionToggleLoading: boolean;
  attributionToggleMessage: { variant: "success" | "critical"; text: string } | null;
  /** Requested directly by the user: only app admins may edit the Rate Card or the
   * Attribution-tab toggle, with a self-service, in-app admin list (Manage Admins) —
   * lifted to App.tsx (rule #57's common-ancestor convention) alongside every other
   * piece of app-wide admin state on this page. */
  adminAccess: ResolvedAdminAccess;
  adminActionLoading: boolean;
  adminActionMessage: { variant: "success" | "critical"; text: string } | null;
  onAddAdmin: (email: string) => void;
  onRemoveAdmin: (admin: AdminEntryView) => void;
  /** Quadrant Build Plan Q13e, Step 2 — the shared Asset Workspace/Quadrant fetch
   * (App.tsx) is now cached in memory per window; a rate-card save changes real
   * cost figures without changing the window, so it would never otherwise
   * invalidate that cache (see App.tsx's own `assetWorkspaceSummary` doc comment).
   * Called after a successful save or reset, same as `rateCard.refetch()` already
   * is, just one level up. */
  onRateCardChanged: () => void;
  /** R2: refetch getAdminAccess after a Test connection that may have made the caller the first admin. */
  onAdminAccessChanged: () => void;
}

// Visually distinguished from the 4 customer-facing tabs per Phase 0's original design
// intent: this content sits behind the gear-icon "Rate Card Validation" tab (App.tsx)
// and repeats that framing inline as a neutral MessageContainer. The tab itself stays
// visible to everyone (its diagnostic content — Retain/Ingest by Bucket — is read-only
// and not sensitive); only the two WRITE actions reachable from it (Rate Card save/
// reset, the Attribution-tab Switch inside Manage Admins) are gated by the admin list,
// enforced for real server-side in api/setRateCard.function.ts / api/setAppSettings.
// function.ts. Title copy: UI Design Standards §1.15 item 3 — "Admin / Debug Tool" read
// like a leftover development label; "Administrative Settings" states the same real fact
// without sounding unfinished.
export const RateCardValidation = ({
  timeframe,
  showAttributionTab,
  onToggleAttributionTab,
  attributionToggleLoading,
  attributionToggleMessage,
  adminAccess,
  adminActionLoading,
  adminActionMessage,
  onAddAdmin,
  onRemoveAdmin,
  onRateCardChanged,
  onAdminAccessChanged,
}: RateCardValidationProps) => {
  // Same cache key as RateCardEditor and the app-shell stale banner: one shared request.
  const rateCard = useCachedAppFunction<ResolvedRateCard>({ name: "getRateCard", data: {} });
  const [showAdminPanel, setShowAdminPanel] = useState(false);
  const metricsQueryZero = useCachedAppFunction<MetricsQueryZeroCheckRow>({
    name: "rateCardMetricsQueryZero",
    data: timeframe,
  });
  const retainByBucket = useCachedAppFunction<RetainByBucketRow[]>({
    name: "rateCardRetainByBucket",
    data: timeframe,
  });
  // Requested directly by the user: replaces "Scan Volume by Table" (moved to the
  // Attribution tab, under "Actual Billed Cost by Service and App") in this slot — same
  // real Retain-by-Bucket pattern (Document-service rate card, live bucket lookup),
  // just for Ingest events instead.
  const ingestByBucket = useCachedAppFunction<IngestByBucketRow[]>({
    name: "rateCardIngestByBucket",
    data: timeframe,
  });

  const firstError = metricsQueryZero.error ?? retainByBucket.error ?? ingestByBucket.error;

  return (
    <Flex flexDirection="column" gap={24} padding={16}>
      <MessageContainer variant="neutral">
        <MessageContainer.Title>Administrative Settings</MessageContainer.Title>
        <MessageContainer.Description>
          Not a customer-facing tab. Re-validate the rate-card and billing-event
          assumptions this app relies on before trusting its numbers on a new tenant.
        </MessageContainer.Description>
      </MessageContainer>

      {firstError && (
        <MessageContainer variant="critical">
          <MessageContainer.Title>Failed to load Rate Card Validation data</MessageContainer.Title>
          <MessageContainer.Description>{firstError.message}</MessageContainer.Description>
        </MessageContainer>
      )}

      <Flex flexDirection="column" gap={8}>
        <Heading level={3}>Rate Card</Heading>
        <Paragraph>
          Every cost calculation across this app reads these live values — a saved
          override here changes real cost figures on Overview, Query Inventory, and
          Recommendations, not just this tab's own display.
        </Paragraph>
        {rateCard.data && <RateCardRatesTable rateCard={rateCard.data} />}
        <RateCardConnection
          rateCard={rateCard.data}
          isAdmin={adminAccess.isCurrentUserAdmin}
          firstAdminViaTestConnection={adminAccess.firstAdminViaTestConnection ?? false}
          refetchRateCard={() => void rateCard.refetch()}
          onAdminAccessChanged={onAdminAccessChanged}
          onRateCardChanged={onRateCardChanged}
        />
        {/* Bug #7 (R4): the currency of the Logs rates, next to the editor's header. */}
        <Flex alignItems="baseline" gap={8} flexWrap="wrap">
          <Heading level={4}>Manual rates (Logs)</Heading>
          {rateCard.data && (
            <Text>
              {ratesCurrencyLabel(rateCard.data, Object.values(rateCard.data.rates?.logs ?? {})) ??
                rateCurrencyLabel(rateCard.data, undefined)}
            </Text>
          )}
        </Flex>
        <RateCardEditor
          canEdit={adminAccess.isCurrentUserAdmin}
          onManageAdmins={() => setShowAdminPanel(true)}
          onRateCardChanged={onRateCardChanged}
        />
      </Flex>

      <AdminAccessPanel
        show={showAdminPanel}
        onDismiss={() => setShowAdminPanel(false)}
        admins={adminAccess.admins}
        currentUserEmail={adminAccess.currentUserEmail}
        isCurrentUserAdmin={adminAccess.isCurrentUserAdmin}
        bootstrapOpen={adminAccess.bootstrapOpen}
        loading={adminActionLoading}
        message={adminActionMessage}
        onAdd={onAddAdmin}
        onRemove={onRemoveAdmin}
        showAttributionTab={showAttributionTab}
        onToggleAttributionTab={onToggleAttributionTab}
        attributionToggleLoading={attributionToggleLoading}
        attributionToggleMessage={attributionToggleMessage}
      />

      {metricsQueryZero.data && (
        <Paragraph>
          {metricsQueryZero.data.isZero
            ? `✓ Metrics-Query: $0 confirmed (${metricsQueryZero.data.execCount.toLocaleString("en-US")} executions, 0 GiB scanned)`
            : `⚠ Metrics-Query: NON-ZERO scan volume found (${metricsQueryZero.data.execCount.toLocaleString("en-US")} executions, ${metricsQueryZero.data.totalScannedOnDemandGiB.toLocaleString("en-US", { maximumFractionDigits: 2 })} GiB scanned) — re-check the $0 assumption before trusting cost columns`}
        </Paragraph>
      )}

      <Flex flexDirection="column" gap={8}>
        <Heading level={3}>Retain by Bucket</Heading>
        <Paragraph>
          Every bucket (all data types) with real Retain billing events in the current
          window — Table Type, Retention Days, real Retain Cost, and billed details.
        </Paragraph>
        <RetainByBucketTable rows={retainByBucket.data ?? []} loading={retainByBucket.isLoading} />
      </Flex>

      <Flex flexDirection="column" gap={8}>
        <Heading level={3}>Ingest by Bucket</Heading>
        <Paragraph>
          Every bucket with real Ingest billing events in the current window — Table
          Type, Retention Days, real Ingest Cost, and billed details.
        </Paragraph>
        <IngestByBucketTable rows={ingestByBucket.data ?? []} loading={ingestByBucket.isLoading} />
      </Flex>
    </Flex>
  );
};
