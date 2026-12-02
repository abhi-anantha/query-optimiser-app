import React, { useMemo } from "react";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { useCachedAppFunction } from "../../lib/appFunctionCache";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Heading, Paragraph } from "@dynatrace/strato-components/typography";
import { Accordion, MessageContainer } from "@dynatrace/strato-components/content";
import { Button } from "@dynatrace/strato-components/buttons";
import { DataTable, type DataTableColumnDef } from "@dynatrace/strato-components/tables";
import { bucketRwiqEligibility, formatStoredGiB, type BucketStorageSnapshot, type StoredBucket } from "../../lib/bucketStorage";
import type { BucketScanResult } from "../../lib/bucketQueryScan";
import { bucketScanFor, estimatedDifferenceUsd, isListedLogBucket, licensingRatesFrom, type ScanStatus } from "../../lib/bucketLicensingFit";
import { estimateBucketCosts } from "../../lib/bucketCostEstimate";
import type { ResolvedRateCard } from "../../types/rateCard";
import { TYPE } from "../../lib/typography";

const money = (value: number | null) => value === null ? "Unavailable" : value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
type StorageRow = StoredBucket & ReturnType<typeof estimateBucketCosts> & { queryScannedGiB: number | null; scanLabel: string };
export const defaultColumnVisibility = { storedGiB: false, queryScannedGiB: false, retainCost: false, queryCost: false, retentionDays: false, includedQueryLimitDays: false };
const difference = (row: StorageRow) => estimatedDifferenceUsd(row.totalCost, row.rwiqCost);
const columns: DataTableColumnDef<StorageRow>[] = [
  { id: "bucketName", header: "Bucket", accessor: "bucketName", minWidth: 170, disableColumnHiding: true },
  { id: "storedGiB", header: "Stored data (GiB)", accessor: (row) => formatStoredGiB(row.storedGiB), sortType: "number", sortAccessor: (row) => row.storedGiB ?? -1, minWidth: 160 },
  { id: "queryScannedGiB", header: "Query GiB scanned", accessor: (row) => row.queryScannedGiB === null ? row.scanLabel : formatStoredGiB(row.queryScannedGiB), sortType: "number", sortAccessor: (row) => row.queryScannedGiB ?? -1, minWidth: 180 },
  ...([ ["retainCost", "Est. Retain (USD)"], ["queryCost", "Est. Query (USD)"], ["totalCost", "Est. Retain + Query (USD)"], ["rwiqCost", "Est. RWIQ (USD)"] ] as const).map(([id, header]): DataTableColumnDef<StorageRow> => ({ id, header, accessor: (row) => money(row[id]), sortType: "number", sortAccessor: (row) => row[id] ?? -1, minWidth: 160 })),
  {
    id: "difference", header: "Estimated difference (USD)", accessor: difference,
    cell: ({ rowData }) => {
      const value = difference(rowData);
      if (value === null) return <span>Unavailable</span>;
      return <span style={{ color: value > 0 ? Colors.Theme.Success["70"] : value < 0 ? Colors.Theme.Critical["70"] : undefined, fontWeight: TYPE.emphasisWeight }}
        aria-label={value === 0 ? "Equal estimated cost" : `${money(Math.abs(value))} ${value > 0 ? "estimated savings with RWIQ" : "estimated additional cost with RWIQ"}`}>
        {money(Math.abs(value))}
      </span>;
    },
    sortType: "number", sortAccessor: (row) => difference(row) ?? Number.NEGATIVE_INFINITY, minWidth: 180,
  },
  { id: "retentionDays", header: "Retention (days)", accessor: (row) => row.retentionDays ?? "Not reported", minWidth: 150 },
  { id: "includedQueryLimitDays", header: "Included-query days", accessor: (row) => row.includedQueryLimitDays ?? "Not reported", minWidth: 170 },
  { id: "eligibility", header: "RWIQ eligibility", accessor: bucketRwiqEligibility, minWidth: 220 },
];

export interface LogBucketColumnPreferences {
  columnVisibility: Record<string, boolean>;
  onColumnVisibilityChange: (visibility: Record<string, boolean>) => void;
}

export function LiveLogLicensingAdvisor({ timeframe, columnVisibility, onColumnVisibilityChange }: LogBucketColumnPreferences & { timeframe: { from: string; to: string } }) {
  const rateCard = useCachedAppFunction<ResolvedRateCard>({ name: "getRateCard", data: {} });
  const days = (Date.parse(timeframe.to) - Date.parse(timeframe.from)) / 86400000;
  const effective = !rateCard.isLoading && !rateCard.error ? rateCard.data?.effectiveRates : undefined;
  const storage = useCachedAppFunction<BucketStorageSnapshot>({ name: "bucketStorage", data: {} });
  const scans = useCachedAppFunction<BucketScanResult>({ name: "bucketQueryScan", data: timeframe });
  // Rate mapping, bucket filter, scan lookup and difference are shared with the Bucket licensing sub-tab (lib/bucketLicensingFit).
  const rates = useMemo(() => licensingRatesFrom(effective), [effective]);
  const scanStatus: ScanStatus = scans.isLoading ? "loading" : scans.error ? "failed" : "ok";
  const rows = useMemo(() => storage.data && !storage.error && !storage.isLoading
    ? storage.data.buckets.filter(isListedLogBucket).map((bucket): StorageRow => {
      const scan = bucketScanFor(bucket, scans.data, scanStatus);
      return { ...bucket,
        ...estimateBucketCosts(bucket, scan.value, days, rates),
        queryScannedGiB: scan.value,
        scanLabel: scan.label,
      };
    }).sort((a, b) => (b.storedGiB ?? -1) - (a.storedGiB ?? -1) || a.bucketName.localeCompare(b.bucketName))
    : [], [storage.data, storage.error, storage.isLoading, scans.data, scanStatus, rates, days]);
  return <Flex flexDirection="column" gap={12}>
    <Heading level={3}>Log bucket storage and RWIQ eligibility</Heading>
    <Paragraph>Compare estimated log bucket costs. Use column settings to show storage, scans, cost breakdowns and retention configuration.</Paragraph>
    <Paragraph>Selected period: {timeframe.from} to {timeframe.to} (UTC). Estimates assume constant stored volume; query billing discounts are excluded. {effective ? `Using ${rateCard.data?.source === "default" ? "default" : "saved override"} rates from Rate Card Validation.` : "Rates unavailable or loading."}</Paragraph>
    <Button disabled={storage.isLoading || scans.isLoading} onClick={() => { void storage.refetch(); void scans.refetch(); void rateCard.refetch(); }}>Refresh storage and scans</Button>
    {storage.error && <MessageContainer variant="critical"><MessageContainer.Description>Could not load bucket storage: {storage.error.message}</MessageContainer.Description></MessageContainer>}
    {scans.error && <MessageContainer variant="warning"><MessageContainer.Description>Query scan volume could not be loaded: {scans.error.message}. Stored data is still shown.</MessageContainer.Description></MessageContainer>}
    {rateCard.error && <Paragraph>Rate card could not be loaded: {rateCard.error.message}</Paragraph>}
    <Accordion><Accordion.Section id="calculations"><Accordion.SectionLabel>How estimates are calculated</Accordion.SectionLabel><Accordion.SectionContent>
    {storage.data && !storage.error && !storage.isLoading && <Paragraph>{rows.length} log buckets. Snapshot fetched at {storage.data.fetchedAt}. This current snapshot is independent of the page timeframe.</Paragraph>}
    {scans.data && !scans.error && !scans.isLoading && <Paragraph>Query GiB scanned: {scans.data.period.from} to {scans.data.period.to} (UTC), using the selected timeframe. Recorded scans are attributed directly by bucket and data table type; these are scan volumes, not billed GiB.</Paragraph>}
    <Paragraph>Estimates for {days.toLocaleString("en-US", { maximumFractionDigits: 2 })} selected days assume current stored GiB stays constant. Retain = stored GiB × days × Retain rate; Query = scanned GiB × Query rate; RWIQ = stored GiB × days × RWIQ rate. These are whole-bucket scenarios, not actual billed costs or an optimized split. Query discounts and included-allowance overages are not modeled.</Paragraph>
    {effective && <Paragraph>Based on {rateCard.data?.source === "default" ? "default" : "saved override"} rates from Rate Card Validation: Retain {money(effective.retainStandardRatePerGibDay * 1000)}/1,000 GiB-days; Query {money(effective.queryRatePerGib * 1000)}/1,000 GiB; RWIQ {money(effective.retainRwiqRatePerGibDay * 1000)}/1,000 GiB-days.</Paragraph>}
    <Paragraph>RWIQ is a hypothetical whole-bucket price for every listed bucket, regardless of eligibility. See RWIQ eligibility for configuration restrictions; retention beyond 35 days requires a split. Estimated difference compares these scenarios, not the optimal retention split.</Paragraph>
    </Accordion.SectionContent></Accordion.Section></Accordion>
    <DataTable data={rows} columns={columns} loading={storage.isLoading} fullWidth sortable columnVisibility={columnVisibility} onColumnVisibilityChange={onColumnVisibilityChange} rowId={(row) => row.bucketName} defaultLineWrap>
      <DataTable.Toolbar><DataTable.VisibilitySettings resetColumnVisibility={defaultColumnVisibility} /></DataTable.Toolbar>
      <DataTable.Pagination defaultPageSize={5} />
    </DataTable>
    {!storage.isLoading && !storage.error && rows.length === 0 && <Paragraph>No log buckets are visible with your tenant permissions.</Paragraph>}
    <Paragraph>RWIQ requires a custom log bucket with at least 10 retention days. Ineligible buckets remain listed with their stored data and reason. Eligible means the configuration supports RWIQ, not that it would save money. Missing scans are labelled separately from an explicit zero; records without a bucket cannot be included in a bucket's total.</Paragraph>
  </Flex>;
}
