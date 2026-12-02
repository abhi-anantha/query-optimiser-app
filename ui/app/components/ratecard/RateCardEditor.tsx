import React, { useEffect, useState } from "react";
import { useCachedAppFunction } from "../../lib/appFunctionCache";
import { functions } from "@dynatrace-sdk/app-utils";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Heading, Paragraph, Strong, Text } from "@dynatrace/strato-components/typography";
import { NumberInputV2, Switch } from "@dynatrace/strato-components/forms";
import { Button } from "@dynatrace/strato-components/buttons";
import { MessageContainer } from "@dynatrace/strato-components/content";
import { formatDate } from "@dynatrace-sdk/units";
import type { RateCard, RateCardOverrideWarning, ResolvedRateCard, SetRateCardResult } from "../../types/rateCard";

interface RateRow {
  key: keyof RateCard;
  label: string;
  unit: string;
}

const RATE_ROWS: RateRow[] = [
  { key: "queryRatePerGib", label: "Query", unit: "$/GiB scanned" },
  { key: "ingestRatePerGib", label: "Ingest & Process", unit: "$/GiB" },
  { key: "retainStandardRatePerGibDay", label: "Retain (standard)", unit: "$/GiB-day" },
  { key: "retainRwiqRatePerGibDay", label: "Retain (Included Queries tier)", unit: "$/GiB-day" },
];

// UI Design Standards §1.3/§2.4: numeric rate entry uses NumberInputV2 (real
// number | null value + min/step semantics), not a TextInput parsed with Number() on
// save. R2 (U12): no upper bound any more (the backend's MAX_REASONABLE_RATE is gone);
// entries far from the list price are saved and come back as non-blocking `warnings`.
// The backend remains the authoritative validator.
const RATE_MIN = 0.0001;
const RATE_STEP = 0.0001;

function toInputValues(rates: RateCard): Record<keyof RateCard, number | null> {
  return {
    queryRatePerGib: rates.queryRatePerGib,
    ingestRatePerGib: rates.ingestRatePerGib,
    retainStandardRatePerGibDay: rates.retainStandardRatePerGibDay,
    retainRwiqRatePerGibDay: rates.retainRwiqRatePerGibDay,
  };
}

// Phase 8c: reuses the sibling Anomaly Detector Optimiser app's already-validated
// editable-rate-card pattern (Document-service persistence, default/document source,
// reset-to-default) — adapted for this app's real shape: 4 distinct rates, one editable
// row each, instead of the sibling's single value. Plain form inputs, not a DataTable —
// rule #46's cell-vs-accessor rendering issue is specific to DataTable's own column
// mechanism and does not apply to ordinary component composition like this.
// Real, confirmed bug found and fixed while building the Attribution-tab-visibility
// toggle (Phase 9i): useAppFunction's `refetch(...)` silently discards whatever
// argument is passed to it — it always re-runs the function call with the SAME `data`
// the hook was created with, confirmed by reading @dynatrace-sdk/react-hooks' own
// source (`refetch: result.execute`, a closure over the original `data`, not any
// later call-time argument) and by a live network trace showing an empty POST body.
// This means Save and Reset here — both of which called `setRateCard.refetch(payload)`
// — had never actually applied a new value or the real DEFAULT_RATES; every "Save"
// silently re-persisted whatever was already saved, and every "Reset to default" did
// the same rather than truly resetting. Fixed by calling `functions.call` directly
// (the same lower-level primitive useAppFunction itself wraps), which takes a genuine
// per-call `data` payload. `rateCard` (the GET) is unaffected — its own `refetch()`
// call takes no argument and was never relying on this.
export interface RateCardEditorProps {
  /** Requested directly by the user: only app admins may save changes. Enforced for
   * real server-side in api/setRateCard.function.ts — this only disables the controls
   * and explains why, it isn't itself the security boundary. */
  canEdit: boolean;
  /** Requested directly by the user: "Manage Admins" moved next to Save/Reset. Classic view
   * only; R8's Configure dialog has an Admins tab instead, so it passes nothing. */
  onManageAdmins?: () => void;
  /** R8: "configure" = the Configure dialog's layout: a "Use manual override" switch that
   * opens the rate fields, a heading with the currency, no source line. Default "classic". */
  variant?: "classic" | "configure";
  /** R8 (bug #7): the currency override values are entered in (e.g. "AUD"); replaces "$" in the units. */
  currencyLabel?: string;
  /** Quadrant Build Plan Q13e, Step 2 — called after a successful Save or Reset, so
   * the shared Asset Workspace/Quadrant cost cache (App.tsx) is invalidated the
   * same real moment this editor's own `rateCard.refetch()` runs. See
   * RateCardValidationProps' own doc comment for why this is needed now. */
  onRateCardChanged: () => void;
}

export function RateCardEditor({
  canEdit,
  onManageAdmins,
  onRateCardChanged,
  variant = "classic",
  currencyLabel,
}: RateCardEditorProps) {
  const isConfigure = variant === "configure";
  const unitText = (unit: string) => (currencyLabel ? unit.replace("$", currencyLabel) : unit);
  const rateCard = useCachedAppFunction<ResolvedRateCard>({ name: "getRateCard", data: {} });

  const [inputs, setInputs] = useState<Record<keyof RateCard, number | null> | null>(null);
  const [saveMessage, setSaveMessage] = useState<{ variant: "success" | "critical"; text: string } | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [warnings, setWarnings] = useState<RateCardOverrideWarning[]>([]);
  const [overrideEnabled, setOverrideEnabled] = useState<boolean | null>(null);

  useEffect(() => {
    if (rateCard.data && inputs === null) {
      setInputs(toInputValues(rateCard.data.overrideRates ?? rateCard.data.effectiveRates));
    }
    if (rateCard.data && overrideEnabled === null) {
      setOverrideEnabled(rateCard.data.overrideEnabled);
    }
  }, [rateCard.data, inputs, overrideEnabled]);

  const callSetRateCard = async (
    payload: Partial<Record<keyof RateCard, number | null>> & { reset?: boolean; overrideEnabled?: boolean }
  ): Promise<SetRateCardResult> => {
    const response = await functions.call("setRateCard", { data: payload });
    return (await response.json()) as SetRateCardResult;
  };

  const handleSave = async () => {
    if (!inputs) return;
    setSaveMessage(null);
    setWarnings([]);
    setIsSaving(true);
    try {
      // R2: an empty field is sent as null ("not entered"), so the fetched or public
      // rate applies to it instead of an old manual value.
      const payload: Partial<Record<keyof RateCard, number | null>> = {
        queryRatePerGib: inputs.queryRatePerGib,
        ingestRatePerGib: inputs.ingestRatePerGib,
        retainStandardRatePerGibDay: inputs.retainStandardRatePerGibDay,
        retainRwiqRatePerGibDay: inputs.retainRwiqRatePerGibDay,
      };
      const result = await callSetRateCard(payload);
      if (result?.success) {
        setSaveMessage({ variant: "success", text: "Rate card saved." });
        setWarnings(result.warnings ?? []);
        void rateCard.refetch();
        onRateCardChanged();
      } else {
        setSaveMessage({ variant: "critical", text: result?.message ?? "Save failed." });
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleReset = async () => {
    setSaveMessage(null);
    setWarnings([]);
    setIsSaving(true);
    try {
      const result = await callSetRateCard({ reset: true });
      if (result?.success) {
        setSaveMessage({ variant: "success", text: "Rate card reset to default." });
        if (result.rateCard) {
          setInputs(toInputValues(result.rateCard.effectiveRates));
          setOverrideEnabled(result.rateCard.overrideEnabled);
        }
        void rateCard.refetch();
        onRateCardChanged();
      } else {
        setSaveMessage({ variant: "critical", text: result?.message ?? "Reset failed." });
      }
    } finally {
      setIsSaving(false);
    }
  };

  // R2 (U7): the manual override applies only while this is on. Saves immediately, like
  // the app's other Switch (AppSettingsEditor).
  const handleToggleOverride = async (checked: boolean) => {
    setSaveMessage(null);
    setWarnings([]);
    setIsSaving(true);
    setOverrideEnabled(checked);
    try {
      const result = await callSetRateCard({ overrideEnabled: checked });
      if (result?.success) {
        setSaveMessage({
          variant: "success",
          text: checked ? "Manual Logs rates are now used." : "Manual Logs rates are off; fetched or public rates apply.",
        });
        void rateCard.refetch();
        onRateCardChanged();
      } else {
        setOverrideEnabled(!checked);
        setSaveMessage({ variant: "critical", text: result?.message ?? "Save failed." });
      }
    } catch {
      setOverrideEnabled(!checked);
      setSaveMessage({ variant: "critical", text: "Save failed. Please try again." });
    } finally {
      setIsSaving(false);
    }
  };

  if (!inputs) {
    return <Paragraph>Loading rate card…</Paragraph>;
  }

  const rateFields = RATE_ROWS.map((row) => (
    <Flex key={row.key} alignItems="center" gap={12}>
      <div style={{ minWidth: 180 }}>{row.label}</div>
      <div style={{ width: 140 }}>
        <NumberInputV2
          aria-label={`${row.label} rate (${unitText(row.unit)})`}
          min={RATE_MIN}
          step={RATE_STEP}
          value={inputs[row.key]}
          onChange={(value) => setInputs({ ...inputs, [row.key]: value })}
          disabled={!canEdit}
        />
      </div>
      <div>{unitText(row.unit)}</div>
    </Flex>
  ));

  const messages = (
    <>
      {saveMessage && (
        <MessageContainer variant={saveMessage.variant}>
          <MessageContainer.Description>{saveMessage.text}</MessageContainer.Description>
        </MessageContainer>
      )}

      {warnings.length > 0 && (
        <MessageContainer variant="warning">
          <MessageContainer.Title>Saved, but please check</MessageContainer.Title>
          <MessageContainer.Description>
            {warnings.map((w) => (
              <span key={w.field} style={{ display: "block" }}>
                {w.message}
              </span>
            ))}
          </MessageContainer.Description>
        </MessageContainer>
      )}
    </>
  );

  // R8: the Configure dialog shows this to admins only (non-admins see the table read-only).
  if (isConfigure) {
    return (
      <Flex flexDirection="column" gap={12}>
        <Switch
          value={overrideEnabled ?? false}
          onChange={(checked) => void handleToggleOverride(checked)}
          disabled={isSaving || !canEdit}
        >
          Use manual override
        </Switch>
        {messages}
        {overrideEnabled && (
          <Flex flexDirection="column" gap={12}>
            <Flex alignItems="baseline" gap={8} flexWrap="wrap">
              <Heading level={5}>Manual override (Logs)</Heading>
              {currencyLabel && <Text>{currencyLabel}</Text>}
            </Flex>
            {rateFields}
            <Flex gap={8}>
              <Button variant="accent" onClick={() => void handleSave()} disabled={isSaving || !canEdit}>
                Save
              </Button>
              <Button onClick={() => void handleReset()} disabled={isSaving || !canEdit}>
                Reset to default
              </Button>
            </Flex>
          </Flex>
        )}
      </Flex>
    );
  }

  return (
    <Flex flexDirection="column" gap={12}>
      <Paragraph>
        Logs source:{" "}
        <Strong>
          {rateCard.data?.source === "document"
            ? "Override (saved)"
            : rateCard.data?.source === "api"
              ? "Fetched rate card"
              : "Default"}
        </Strong>
        {rateCard.data?.updatedAt && (
          <>
            {" "}
            — last updated{" "}
            {formatDate(new Date(rateCard.data.updatedAt), { dateStyle: "medium", timeStyle: "medium" })}
          </>
        )}
      </Paragraph>

      {!canEdit && (
        <MessageContainer variant="neutral">
          <MessageContainer.Description>
            Only app admins can edit the rate card. Use "Manage Admins" below to request
            access.
          </MessageContainer.Description>
        </MessageContainer>
      )}

      {messages}

      <Switch
        value={overrideEnabled ?? false}
        onChange={(checked) => void handleToggleOverride(checked)}
        disabled={isSaving || !canEdit}
      >
        Use manual rates for Logs (override the fetched or public rates)
      </Switch>

      {rateFields}

      <Flex gap={8}>
        <Button variant="accent" onClick={() => void handleSave()} disabled={isSaving || !canEdit}>
          Save
        </Button>
        <Button onClick={() => void handleReset()} disabled={isSaving || !canEdit}>
          Reset to default
        </Button>
        {onManageAdmins && <Button onClick={onManageAdmins}>Manage Admins</Button>}
      </Flex>
    </Flex>
  );
}
