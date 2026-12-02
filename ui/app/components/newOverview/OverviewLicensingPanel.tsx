import React, { useMemo } from "react";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Heading, Text } from "@dynatrace/strato-components/typography";
import { MessageContainer } from "@dynatrace/strato-components/content";
import { DataTable } from "@dynatrace/strato-components/tables";
import type { DataTableColumnDef } from "@dynatrace/strato-components/tables";
import Colors from "@dynatrace/strato-design-tokens/colors";
import type { CachedAppFunctionResult } from "../../lib/appFunctionCache";
import { formatStoredGiB, type BucketStorageSnapshot } from "../../lib/bucketStorage";
import type { BucketScanResult } from "../../lib/bucketQueryScan";
import { licensingFitRows, licensingRatesFrom, type FitVerdict, type LicensingFitRow } from "../../lib/bucketLicensingFit";
import { formatUsd } from "../../lib/format";
import type { ResolvedRateCard } from "../../types/rateCard";
import type { TrendByBucketResponse } from "../../types/overview";
// Reuses the quadrant tag styles (.quadrant-tag) for the Suggestion column.
import "../../pages/Quadrant.css";

const SUBDUED: React.CSSProperties = { color: Colors.Text.Neutral.Subdued };

const VERDICT_COLORS: Record<FitVerdict, string> = {
  "consider-rwiq": Colors.Background.Container.Primary.Accent,
  "keep-usage": Colors.Background.Container.Success.Accent,
  "keep-rwiq": Colors.Background.Container.Success.Accent,
  "consider-usage": Colors.Background.Container.Primary.Accent,
  "route-out-of-default": Colors.Background.Container.Warning.Accent,
  "not-eligible": Colors.Background.Container.Neutral.Accent,
  unknown: Colors.Background.Container.Neutral.Accent,
};

const DIFFERENCE_VERDICTS: ReadonlySet<FitVerdict> = new Set<FitVerdict>([
  "consider-rwiq",
  "keep-usage",
  "keep-rwiq",
  "consider-usage",
]);

const shownDifference = (row: LicensingFitRow): number | null =>
  DIFFERENCE_VERDICTS.has(row.verdict) ? row.differenceUsd : null;

// Verdicts whose current model is RwIQ; the others compare from usage-based.
const RWIQ_VERDICTS: ReadonlySet<FitVerdict> = new Set<FitVerdict>(["keep-rwiq", "consider-usage"]);

function differenceText(row: LicensingFitRow): string {
  const diff = shownDifference(row);
  if (diff === null) return "—";
  if (diff === 0) return "Equal";
  if (RWIQ_VERDICTS.has(row.verdict)) {
    return diff < 0 ? `Save ${formatUsd(-diff)} with usage-based` : `Usage-based costs ${formatUsd(diff)} more`;
  }
  return diff > 0 ? `Save ${formatUsd(diff)} with RwIQ` : `RwIQ costs ${formatUsd(-diff)} more`;
}

/** Setting's included-query days when RwIQ is on in the setting, else null. */
const settingDays = (row: LicensingFitRow): number | null =>
  row.includedQueryLimitDays !== null && row.includedQueryLimitDays > 0 ? row.includedQueryLimitDays : null;

function currentModelText(row: LicensingFitRow): string {
  const k = settingDays(row);
  let text: string;
  switch (row.billingModel) {
    case "rwiq":
      text = k !== null ? `RwIQ · ${k} days` : "RwIQ";
      break;
    case "usage":
      text = "Usage-based";
      break;
    case "split":
      text = k !== null ? `Split: RwIQ ${k} d + usage-based` : "Split: RwIQ + usage-based";
      break;
    case "changed": {
      const since = row.changedOn ? ` since ${row.changedOn.slice(5, 10)}` : "";
      text = `${row.currentModel === "rwiq" ? "RwIQ" : "Usage-based"}${since}`;
      break;
    }
    default:
      if (row.settingModel === "usage") return "Usage-based";
      if (row.settingModel === "rwiq") return `RwIQ · ${row.includedQueryLimitDays ?? 0} days`;
      return "Unknown";
  }
  if (row.settingMismatch) {
    text += row.settingModel === "rwiq" ? ` (setting: RwIQ ${row.includedQueryLimitDays ?? 0} d)` : " (setting: usage-based)";
  }
  return text;
}

// Same tag look as QuadrantTag: a light tint of the verdict colour with a solid dot.
const VerdictTag = ({ row }: { row: LicensingFitRow }) => {
  const color = VERDICT_COLORS[row.verdict];
  return (
    <span
      className="quadrant-tag"
      style={{ background: `color-mix(in srgb, ${color} 22%, transparent)`, borderColor: `color-mix(in srgb, ${color} 55%, transparent)` }}
    >
      <span className="quadrant-tag__dot" style={{ background: color }} />
      {row.verdictLabel}
    </span>
  );
};

const columns: DataTableColumnDef<LicensingFitRow>[] = [
  { id: "bucketName", header: "Bucket", accessor: "bucketName", width: "1.6fr" },
  {
    id: "retentionDays",
    header: "Retention",
    accessor: (row) => (row.retentionDays != null ? `${row.retentionDays} d` : "—"),
    sortType: "number",
    sortAccessor: (row) => row.retentionDays ?? -1,
    alignment: "right",
    width: "0.7fr",
  },
  {
    id: "storedGiB",
    header: "Stored GiB",
    accessor: (row) => formatStoredGiB(row.storedGiB),
    sortType: "number",
    sortAccessor: (row) => row.storedGiB ?? -1,
    alignment: "right",
    width: "0.9fr",
  },
  {
    id: "scannedGiB",
    header: "Scanned GiB",
    accessor: (row) => (row.scannedGiB === null ? "—" : formatStoredGiB(row.scannedGiB)),
    sortType: "number",
    sortAccessor: (row) => row.scannedGiB ?? -1,
    alignment: "right",
    width: "0.9fr",
  },
  {
    id: "scanToStoredRatio",
    header: "Scan ÷ stored",
    accessor: (row) => {
      const ratio = row.scanToStoredRatio;
      return ratio === null ? "—" : `${ratio.toFixed(ratio >= 10 ? 0 : 1)}×`;
    },
    sortType: "number",
    sortAccessor: (row) => row.scanToStoredRatio ?? -1,
    alignment: "right",
    width: "0.8fr",
  },
  { id: "currentModel", header: "Current model", accessor: currentModelText, width: "1fr" },
  {
    id: "differenceUsd",
    header: "Estimated difference",
    accessor: differenceText,
    sortType: "number",
    sortAccessor: (row) => shownDifference(row) ?? Number.NEGATIVE_INFINITY,
    width: "1.4fr",
  },
  {
    id: "verdict",
    header: "Suggestion",
    accessor: "verdictLabel",
    cell: ({ rowData }) => <VerdictTag row={rowData} />,
    width: "1.8fr",
  },
];

export interface OverviewLicensingPanelProps {
  storage: CachedAppFunctionResult<BucketStorageSnapshot>;
  scans: CachedAppFunctionResult<BucketScanResult>;
  rateCard: CachedAppFunctionResult<ResolvedRateCard>;
  /** overviewTrendByBucket, already loaded by the page: billed Retain per bucket-day and tier. */
  billing: CachedAppFunctionResult<TrendByBucketResponse>;
  timeframe: { from: string; to: string };
}

/** Bucket licensing fit: per log bucket, usage-based (Retain + Query) vs Retain with Included
 * Queries, from bucketStorage + bucketQueryScan + billed Retain + the rate card (logic in lib/bucketLicensingFit). */
export function OverviewLicensingPanel({ storage, scans, rateCard, billing, timeframe }: OverviewLicensingPanelProps) {
  const days = (Date.parse(timeframe.to) - Date.parse(timeframe.from)) / 86400000;
  const effective = !rateCard.isLoading && !rateCard.error ? rateCard.data?.effectiveRates : undefined;
  const rates = useMemo(() => licensingRatesFrom(effective), [effective]);
  const scansLoading = scans.isLoading;
  const scansUnavailable = scansLoading || !!scans.error;
  const buckets = storage.data?.buckets;
  // While billing loads or after it fails, the current model comes from the bucket setting only.
  const billingRows = !billing.isLoading && !billing.error ? billing.data?.rows : undefined;
  const rows = useMemo(
    () =>
      buckets && !storage.error
        ? licensingFitRows({ buckets, scans: scans.data, scansUnavailable, scansLoading, rates, days, billing: billingRows })
        : [],
    [buckets, storage.error, scans.data, scansUnavailable, scansLoading, rates, days, billingRows]
  );
  // Also "loading" in the render before the gated request starts.
  const storageLoading = storage.isLoading || (!storage.data && !storage.error);
  const counts = useMemo(
    () => ({
      considerRwiq: rows.filter((row) => row.verdict === "consider-rwiq").length,
      considerUsage: rows.filter((row) => row.verdict === "consider-usage").length,
      mismatch: rows.filter((row) => row.settingMismatch).length,
    }),
    [rows]
  );

  return (
    <Flex flexDirection="column" gap={12} className="new-overview__panel-body">
      <Flex flexDirection="column" gap={4}>
        <Heading level={4}>Bucket strategy</Heading>
        <Text textStyle="small" style={SUBDUED}>
          Log buckets: usage-based (Retain + Query) compared with Retain with Included Queries (RwIQ), estimated for the
          selected timeframe
        </Text>
      </Flex>
      {storage.error && (
        <MessageContainer variant="critical">
          <MessageContainer.Description>Could not load bucket storage: {storage.error.message}</MessageContainer.Description>
        </MessageContainer>
      )}
      {scans.error && (
        <MessageContainer variant="warning">
          <MessageContainer.Description>
            Query scan volume could not be loaded: {scans.error.message}. Stored data is still shown.
          </MessageContainer.Description>
        </MessageContainer>
      )}
      {rateCard.error && (
        <Text textStyle="small">Rate card could not be loaded: {rateCard.error.message}</Text>
      )}
      {billing.error && (
        <Text textStyle="small" style={SUBDUED}>
          Billing data unavailable: current model comes from the bucket setting.
        </Text>
      )}
      <Text textStyle="small" style={SUBDUED}>
        {`${rows.length} log ${rows.length === 1 ? "bucket" : "buckets"} · ${counts.considerRwiq} to consider for RwIQ · ${counts.considerUsage} to consider usage-based` +
          (counts.mismatch > 0 ? ` · ${counts.mismatch} with a setting/billing mismatch` : "")}
      </Text>
      <div className="new-overview__fill">
        <DataTable
          data={rows}
          columns={columns}
          loading={storageLoading}
          sortable
          fullWidth
          variant={{ rowDensity: "condensed" }}
          rowId={(row) => row.bucketName}
        >
          <DataTable.Pagination defaultPageSize={10} />
        </DataTable>
      </div>
      {!storageLoading && !storage.error && rows.length === 0 && (
        <Text textStyle="small" style={SUBDUED}>
          No log buckets are visible with your tenant permissions.
        </Text>
      )}
      <Text textStyle="small" style={SUBDUED}>
        Current model comes from billing (Retain events in the timeframe) and is checked against the bucket setting.
        Costs use billed GiB-days when available, otherwise the current stored size held constant. Rates come from
        Configure → Rate card.
        Scans are query scan volume, not billed GiB; query discounts and included-allowance overages are not modeled.
        For split retention, estimates spread storage and scans evenly across the retained days and compare included windows of 10–35 days with usage-based pricing. This view is advisory: the app does not change buckets.
      </Text>
    </Flex>
  );
}
