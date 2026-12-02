import React from "react";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Heading, Text } from "@dynatrace/strato-components/typography";
import { CursorIcon } from "@dynatrace/strato-icons";

// New view's Overview: the details pane is always on screen. While no asset is
// selected it says what a click will show, so the flow is clear before the first click.
// The three headings are the AssetDetailPanel's "new" variant tabs.
const WILL_SHOW: readonly { title: string; text: string }[] = [
  { title: "Findings", text: "What to fix on this asset, with usage and cost." },
  { title: "Evidence", text: "Its billed queries, costliest first, with their DQL." },
  { title: "Ask Assist", text: "A recommendation from Davis Assist, only when you ask." },
];

export const QuadrantDetailEmpty = () => (
  <Flex flexDirection="column" gap={16} padding={16} className="quadrant-detail-empty">
    <Flex flexDirection="column" alignItems="center" gap={8} padding={16}>
      <CursorIcon />
      <Heading level={4}>No asset selected</Heading>
      <Text style={{ textAlign: "center" }}>Select a bubble on the map, or a row in Pattern Explorer, to see its details here.</Text>
    </Flex>
    <Flex flexDirection="column" gap={8}>
      <Text className="quadrant-detail-empty__label">When selected, you&apos;ll see:</Text>
      {WILL_SHOW.map(({ title, text }) => (
        <Flex key={title} flexDirection="column">
          <Text textStyle="base-emphasized">{title}</Text>
          <Text className="quadrant-detail-empty__label">{text}</Text>
        </Flex>
      ))}
    </Flex>
  </Flex>
);
