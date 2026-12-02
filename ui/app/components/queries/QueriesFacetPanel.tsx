import React, { useState } from "react";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Button } from "@dynatrace/strato-components/buttons";
import { Accordion } from "@dynatrace/strato-components/content";
import { Checkbox, SearchInput } from "@dynatrace/strato-components/forms";
import { Text } from "@dynatrace/strato-components/typography";
import Colors from "@dynatrace/strato-design-tokens/colors";
import {
  FACET_LABEL,
  FACETS,
  SEARCHABLE_FACETS,
  type FacetKey,
  type FacetOption,
  type FacetSelection,
} from "../../lib/queriesModel";

const COUNT_STYLE: React.CSSProperties = {
  color: Colors.Text.Neutral.Subdued,
  fontVariantNumeric: "tabular-nums",
  flexShrink: 0,
};

/** Long value lists (assets, users, tables) scroll inside their section. */
const VALUE_LIST_STYLE: React.CSSProperties = { maxHeight: 260, overflowY: "auto" };

export interface QueriesFacetPanelProps {
  options: Record<FacetKey, FacetOption[]>;
  selection: FacetSelection;
  /** Text search on the query (the list's 200-character preview). */
  search: string;
  onSearchChange: (value: string) => void;
  onToggle: (key: FacetKey, value: string, on: boolean) => void;
  onReset: () => void;
  loading: boolean;
  /** Document labels: the shown text ("<name> Dashboard", "Private Dashboard 80e5cbcb…")
   * and hover title of Asset facet values, by value. The value itself (the asset id) filters. */
  assetValueLabels?: ReadonlyMap<string, { label: string; title: string }>;
}

function FacetLabel({ value, count, label, title }: FacetOption & { label?: string; title?: string }) {
  return (
    <Flex justifyContent="space-between" gap={8} style={{ width: "100%", minWidth: 0 }}>
      <span style={{ minWidth: 0, overflowWrap: "anywhere" }} title={title}>
        {label ?? value}
      </span>
      <span style={COUNT_STYLE}>{count.toLocaleString("en-US")}</span>
    </Flex>
  );
}

/** R7b-2 left facet panel: a query-text search, then one accordion section per facet with a
 * checkbox and row count per value (several values of one facet = any of them). Asset and
 * user have their own search box over their values. */
export function QueriesFacetPanel({
  options,
  selection,
  search,
  onSearchChange,
  onToggle,
  onReset,
  loading,
  assetValueLabels,
}: QueriesFacetPanelProps) {
  const [valueSearch, setValueSearch] = useState<Partial<Record<FacetKey, string>>>({});

  return (
    <Flex flexDirection="column" gap={8}>
      <Flex alignItems="center" justifyContent="space-between" gap={8}>
        <Button variant="emphasized" size="condensed" onClick={onReset}>
          Default filter
        </Button>
        {loading && <Text textStyle="small">Loading…</Text>}
      </Flex>
      <SearchInput aria-label="Search query text" placeholder="Search query text" value={search} onChange={onSearchChange} />
      <Accordion multiple defaultExpanded={FACETS} size="condensed">
        {FACETS.map((key) => {
          const selected = selection[key] ?? [];
          const needle = (valueSearch[key] ?? "").trim().toLowerCase();
          const labelOf = (value: string) => (key === "asset" ? assetValueLabels?.get(value) : undefined);
          // The value search also matches the shown label (name, "private"); selection stays on the value.
          const values = needle
            ? options[key].filter(
                (o) => o.value.toLowerCase().includes(needle) || (labelOf(o.value)?.label ?? "").toLowerCase().includes(needle)
              )
            : options[key];
          return (
            <Accordion.Section key={key} id={key}>
              <Accordion.SectionLabel>
                {selected.length > 0 ? `${FACET_LABEL[key]} (${selected.length})` : FACET_LABEL[key]}
              </Accordion.SectionLabel>
              <Accordion.SectionContent>
                <Flex flexDirection="column" gap={6}>
                  {SEARCHABLE_FACETS.has(key) && (
                    <SearchInput
                      aria-label={`Search ${FACET_LABEL[key].toLowerCase()}`}
                      placeholder={`Search ${FACET_LABEL[key].toLowerCase()}`}
                      value={valueSearch[key] ?? ""}
                      onChange={(value) => setValueSearch((prev) => ({ ...prev, [key]: value }))}
                    />
                  )}
                  {values.length === 0 ? (
                    <Text textStyle="small">{loading ? "Loading…" : "No values"}</Text>
                  ) : (
                    <Flex flexDirection="column" gap={4} style={VALUE_LIST_STYLE}>
                      {values.map((option) => (
                        <Checkbox
                          key={option.value}
                          name={`${key}-${option.value}`}
                          value={selected.includes(option.value)}
                          onChange={(checked) => onToggle(key, option.value, checked)}
                        >
                          <FacetLabel {...option} {...labelOf(option.value)} />
                        </Checkbox>
                      ))}
                    </Flex>
                  )}
                </Flex>
              </Accordion.SectionContent>
            </Accordion.Section>
          );
        })}
      </Accordion>
    </Flex>
  );
}
