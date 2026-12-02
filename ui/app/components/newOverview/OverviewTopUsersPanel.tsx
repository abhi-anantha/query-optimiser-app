import React, { useMemo } from "react";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Heading, Link, Paragraph, Text, TextEllipsis } from "@dynatrace/strato-components/typography";
import { ProgressBar } from "@dynatrace/strato-components/content";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { formatUsd, maskEmail } from "../../lib/format";
import { sharePercent } from "../../lib/overviewModel";
import type { CostByUserRow } from "../../types/overview";

const SUBDUED: React.CSSProperties = { color: Colors.Text.Neutral.Subdued };
// U19: overviewCostByUser returns the top 10 (backend `limit 10`).
const TOP_N = 10;

export interface OverviewTopUsersPanelProps {
  rows: CostByUserRow[];
  loading: boolean;
  queryTotalUsd: number;
  /** "14 days", from the selected timeframe. */
  periodText: string;
  onOpenQueries: () => void;
  /** Opens Queries filtered to this user (the real email is passed, only the mask is shown). */
  onOpenUser: (userEmail: string) => void;
}

/** R5 Top 10 users (U19): Query cost per user, emails masked in the browser as today (S2). */
export function OverviewTopUsersPanel({
  rows,
  loading,
  queryTotalUsd,
  periodText,
  onOpenQueries,
  onOpenUser,
}: OverviewTopUsersPanelProps) {
  const users = useMemo(
    () => [...rows].sort((a, b) => b.estimatedCostUsd - a.estimatedCostUsd).slice(0, TOP_N),
    [rows]
  );
  const max = users[0]?.estimatedCostUsd ?? 0;
  const usersTotal = users.reduce((s, u) => s + u.estimatedCostUsd, 0);
  // MASTER #24: the label states the real N.
  const title = !loading && users.length < TOP_N ? `Top ${users.length} users` : "Top 10 users";

  return (
    <Flex flexDirection="column" gap={12} className="new-overview__panel-body">
      <Flex justifyContent="space-between" alignItems="baseline" gap={12}>
        <Flex flexDirection="column" gap={4}>
          <Heading level={4}>{title}</Heading>
          <Text textStyle="small" style={SUBDUED}>
            {`Query cost by user over ${periodText}, emails masked. Select a user to see their queries`}
          </Text>
        </Flex>
        <Text textStyle="small">
          <Link
            href="#"
            onClick={(e: React.MouseEvent) => {
              e.preventDefault();
              onOpenQueries();
            }}
          >
            See their queries →
          </Link>
        </Text>
      </Flex>
      {loading ? (
        <Paragraph>Loading…</Paragraph>
      ) : users.length === 0 ? (
        <Paragraph>No user query cost in the selected timeframe.</Paragraph>
      ) : (
        <Flex flexDirection="column" gap={4} className="new-overview__fill">
          {users.map((user, idx) => {
            const masked = maskEmail(user.userEmail || "(no user)");
            return (
              <div
                key={`${user.userEmail}-${idx}`}
                className="new-overview__user-row"
                role="button"
                tabIndex={0}
                aria-label={`Open queries of ${masked}`}
                onClick={() => user.userEmail && onOpenUser(user.userEmail)}
                onKeyDown={(e) => {
                  if ((e.key === "Enter" || e.key === " ") && user.userEmail) {
                    e.preventDefault();
                    onOpenUser(user.userEmail);
                  }
                }}
              >
                <Text textStyle="small" style={SUBDUED}>
                  {idx + 1}
                </Text>
                <TextEllipsis className="new-overview__mono">{masked}</TextEllipsis>
                <ProgressBar
                  value={max > 0 ? (user.estimatedCostUsd / max) * 100 : 0}
                  max={100}
                  density="condensed"
                  aria-label={`${masked} cost relative to the costliest user`}
                  aria-valuetext={formatUsd(user.estimatedCostUsd)}
                />
                <Text textStyle="small" style={SUBDUED} className="new-overview__num">
                  {`${user.execCount.toLocaleString("en-US")} runs`}
                </Text>
                <Text className="new-overview__num">{formatUsd(user.estimatedCostUsd)}</Text>
              </div>
            );
          })}
        </Flex>
      )}
      <Text textStyle="small" style={SUBDUED} className="new-overview__panel-footer">
        {loading
          ? ""
          : `${title.replace(" users", "")} = ${sharePercent(usersTotal, queryTotalUsd).toFixed(0)}% of Query cost (${formatUsd(usersTotal)} of ${formatUsd(queryTotalUsd)})`}
      </Text>
    </Flex>
  );
}
