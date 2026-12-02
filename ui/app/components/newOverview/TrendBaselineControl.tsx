import React, { useState } from "react";
import { Button } from "@dynatrace/strato-components/buttons";
import { ToggleButtonGroup } from "@dynatrace/strato-components/forms";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Text } from "@dynatrace/strato-components/typography";
import { customPeriod, enoughWholeDays, type BaselineMode } from "../../lib/trendPlanning";
import type { Slice } from "../../lib/windowSlices";

export interface BaselineControlProps {
  mode: BaselineMode;
  retry?: () => void;
  onMode: (value: BaselineMode) => void;
  custom: Slice | null;
  onCustom: (value: Slice) => void;
}

export function TrendBaselineControl({ mode, onMode, custom, onCustom, retry }: BaselineControlProps) {
  const [start, setStart] = useState(custom?.from.slice(0, 10) ?? "");
  const [end, setEnd] = useState(custom ? new Date(Date.parse(custom.to) - 1).toISOString().slice(0, 10) : "");
  const candidate = customPeriod(start, end);
  const valid = candidate && enoughWholeDays(candidate);
  return (
    <Flex flexWrap="wrap" gap={8} alignItems="center">
      <ToggleButtonGroup value={mode} onChange={value => onMode(value as BaselineMode)} aria-label="Comparison baseline">
        <ToggleButtonGroup.Item value="halves">Compare halves</ToggleButtonGroup.Item>
        <ToggleButtonGroup.Item value="previous">Previous period</ToggleButtonGroup.Item>
        <ToggleButtonGroup.Item value="custom">Custom range</ToggleButtonGroup.Item>
      </ToggleButtonGroup>
      {retry && <Button onClick={retry}>Retry baseline</Button>}
      {mode === "custom" && <>
        <label>From (UTC) <input type="date" value={start} onChange={event => setStart(event.target.value)} /></label>
        <label>Through (UTC) <input type="date" value={end} onChange={event => setEnd(event.target.value)} /></label>
        <Button disabled={!valid} onClick={() => { if (valid) onCustom(candidate); }}>Apply baseline</Button>
        {start && end && !valid && <Text textStyle="small">Choose 4–400 completed UTC days in date order.</Text>}
      </>}
    </Flex>
  );
}
