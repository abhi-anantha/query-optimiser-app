import React, { useMemo } from "react";
import { DataTable } from "@dynatrace/strato-components/tables";
import type { DataTableColumnDef } from "@dynatrace/strato-components/tables";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Paragraph, Strong, Text } from "@dynatrace/strato-components/typography";
import { Chip } from "@dynatrace/strato-components/content";
import type { Capability, DataType, EffectiveRate, RateCard, ResolvedRateCard } from "../../types/rateCard";
import {
  formatDateTime,
  formatPeriod,
  formatRateNumber,
  formatRateValue,
  overrideCurrencyLabel,
  publicRateFor,
  rateCurrencyLabel,
  ratesCurrencyLabel,
} from "../../lib/rateCardFormat";

const DATA_TYPES: { key: DataType; label: string }[] = [
  { key: "logs", label: "Logs" },
  { key: "events", label: "Events" },
  { key: "traces", label: "Traces" },
  { key: "metrics", label: "Metrics" },
];

const CAPABILITIES: { key: Capability; label: string }[] = [
  { key: "ingest", label: "Ingest & Process" },
  { key: "query", label: "Query" },
  { key: "retain", label: "Retain" },
  { key: "retainIncludedQueries", label: "Retain with included queries" },
];

const SOURCE_COLOR: Record<EffectiveRate["source"], "primary" | "warning" | "neutral"> = {
  api: "primary",
  override: "warning",
  public: "neutral",
};

const cellStyle: React.CSSProperties = {
  padding: "8px 12px",
  borderBottom: `1px solid ${Colors.Border.Neutral.Default}`,
  textAlign: "left",
  verticalAlign: "top",
};

function RateCell({ rate }: { rate: EffectiveRate | undefined }) {
  if (!rate) return <Text>–</Text>;
  return (
    <Flex flexDirection="column" gap={4} alignItems="flex-start">
      <Text>{rate.included ? "Included" : formatRateValue(rate.value)}</Text>
      {!rate.included && rate.unit && (
        <Text textStyle="small" style={{ color: Colors.Text.Neutral.Subdued }}>
          per {rate.unit}
        </Text>
      )}
      <Chip size="condensed" color={SOURCE_COLOR[rate.source]}>
        {rate.source}
      </Chip>
    </Flex>
  );
}

/** R2: the resolved rates (Data type × capability) every user's costs use, with the source per rate. */
export function RateCardRatesTable({ rateCard }: { rateCard: ResolvedRateCard }) {
  const api = rateCard.api;
  const period = api ? formatPeriod(api.validFrom, api.validTo) : null;
  const fetchedAt = api ? formatDateTime(api.fetchedAt) : null;

  return (
    <Flex flexDirection="column" gap={8}>
      {api ? (
        <Paragraph>
          Quote <Strong>{api.quoteNumber ?? "–"}</Strong>
          {period && (
            <>
              {" · "}licence period <Strong>{period}</Strong>
            </>
          )}
          {fetchedAt && <> · fetched {fetchedAt}</>}
        </Paragraph>
      ) : (
        <Paragraph>Rates have not been fetched yet, so public list prices are in use.</Paragraph>
      )}
      <div style={{ overflowX: "auto" }}>
        <table style={{ borderCollapse: "collapse", minWidth: 640, width: "100%" }}>
          <caption style={{ position: "absolute", left: -10000 }}>Rates by data type</caption>
          <thead>
            <tr>
              <th scope="col" style={cellStyle}>
                <Strong>Data type</Strong>
              </th>
              {CAPABILITIES.map((c) => {
                // Bug #7 (R4): the currency of this column's rates, next to its header.
                const currency = ratesCurrencyLabel(
                  rateCard,
                  DATA_TYPES.map((d) => rateCard.rates?.[d.key]?.[c.key])
                );
                return (
                  <th key={c.key} scope="col" style={cellStyle}>
                    <Flex flexDirection="column" gap={2}>
                      <Strong>{c.label}</Strong>
                      {currency && (
                        <Text textStyle="small" style={{ color: Colors.Text.Neutral.Subdued }}>
                          {currency}
                        </Text>
                      )}
                    </Flex>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {DATA_TYPES.map((d) => (
              <tr key={d.key}>
                <th scope="row" style={cellStyle}>
                  <Text>{d.label}</Text>
                </th>
                {CAPABILITIES.map((c) => (
                  <td key={c.key} style={cellStyle}>
                    <RateCell rate={rateCard.rates?.[d.key]?.[c.key]} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Flex>
  );
}

const SOURCE_LABEL: Record<EffectiveRate["source"], string> = {
  api: "API",
  override: "Override",
  public: "Public list",
};

const LOGS_OVERRIDE_FIELD: Partial<Record<Capability, keyof RateCard>> = {
  ingest: "ingestRatePerGib",
  query: "queryRatePerGib",
  retain: "retainStandardRatePerGibDay",
  retainIncludedQueries: "retainRwiqRatePerGibDay",
};

interface RateRowView {
  id: string;
  dataType: string;
  capability: string;
  unit: string;
  apiRate: string;
  publicRate: string;
  override: string;
  inUse: string;
}

function rateText(value: number | null | undefined, included = false): string {
  if (value === null || value === undefined) return "–";
  if (included || value === 0) return "Included";
  return formatRateNumber(value);
}

/** R8: the Configure dialog's "Rates by data type": one row per data type and capability,
 * with the fetched, public, override and in-use rate side by side. Accessor-only columns;
 * every rate column names its currency (bug #7). */
export function RateCardRatesByTypeTable({ rateCard }: { rateCard: ResolvedRateCard }) {
  const rows = useMemo<RateRowView[]>(() => {
    const apiByKey = new Map((rateCard.api?.rates ?? []).map((r) => [r.key, r]));
    const out: RateRowView[] = [];
    for (const d of DATA_TYPES) {
      for (const c of CAPABILITIES) {
        const rate = rateCard.rates?.[d.key]?.[c.key];
        if (!rate) continue;
        const fetched = apiByKey.get(rate.key);
        const pub = publicRateFor(rateCard.defaultRates, rate.key);
        const overrideField = d.key === "logs" ? LOGS_OVERRIDE_FIELD[c.key] : undefined;
        const overrideValue = overrideField && rateCard.overrideRates ? rateCard.overrideRates[overrideField] : null;
        out.push({
          id: rate.key,
          dataType: d.label,
          capability: c.label,
          unit: rate.unit ? `per ${rate.unit}` : "–",
          apiRate: fetched ? rateText(fetched.value, fetched.included) : "–",
          publicRate: rateText(pub.value),
          override: overrideField ? rateText(overrideValue) : "Not available",
          inUse: `${rateText(rate.value, rate.included)} · ${SOURCE_LABEL[rate.source]}`,
        });
      }
    }
    return out;
  }, [rateCard]);

  const columns = useMemo<DataTableColumnDef<RateRowView>[]>(() => {
    // Short form in the header: "USD", not "USD (public list prices)" (the cells name the source).
    const inUseCurrency = ratesCurrencyLabel(
      rateCard,
      DATA_TYPES.flatMap((d) => CAPABILITIES.map((c) => rateCard.rates?.[d.key]?.[c.key]))
    )?.replace(/ \(public list prices\)/g, "");
    const apiCurrency = rateCard.api ? rateCurrencyLabel(rateCard, "api") : null;
    return [
      { id: "dataType", header: "Data type", accessor: "dataType", width: 90 },
      { id: "capability", header: "Capability", accessor: "capability", minWidth: 150 },
      { id: "unit", header: "Unit", accessor: "unit", minWidth: 110 },
      {
        id: "apiRate",
        header: apiCurrency ? `Your rate (API) · ${apiCurrency}` : "Your rate (API)",
        accessor: "apiRate",
        alignment: "right",
        minWidth: 200,
      },
      { id: "publicRate", header: "Public list · USD", accessor: "publicRate", alignment: "right", minWidth: 120 },
      {
        id: "override",
        header: `Override · ${overrideCurrencyLabel(rateCard)}`,
        accessor: "override",
        alignment: "right",
        minWidth: 110,
      },
      {
        id: "inUse",
        header: inUseCurrency ? `In use · ${inUseCurrency}` : "In use",
        accessor: "inUse",
        alignment: "right",
        minWidth: 150,
      },
    ];
  }, [rateCard]);

  return <DataTable data={rows} columns={columns} rowId={(row) => row.id} defaultLineWrap />;
}
