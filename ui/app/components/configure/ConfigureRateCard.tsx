import React, { useState } from "react";
import { functions } from "@dynatrace-sdk/app-utils";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { Flex, Surface } from "@dynatrace/strato-components/layouts";
import { Heading, Paragraph, Strong, Text } from "@dynatrace/strato-components/typography";
import { Button } from "@dynatrace/strato-components/buttons";
import { Chip, MessageContainer } from "@dynatrace/strato-components/content";
import { useCachedAppFunction } from "../../lib/appFunctionCache";
import { RateCardStaleBanner } from "../ratecard/RateCardStaleBanner";
import { RateCardRatesByTypeTable } from "../ratecard/RateCardRatesTable";
import { RateCardEditor } from "../ratecard/RateCardEditor";
import { RateCardConnection, StepFailureDetail } from "../ratecard/RateCardConnection";
import { formatDateTime, formatPeriod, overrideCurrencyLabel } from "../../lib/rateCardFormat";
import type { FetchRateCardResult, ResolvedRateCard, StepDetail } from "../../types/rateCard";

const SUBDUED: React.CSSProperties = { color: Colors.Text.Neutral.Subdued };

type ActiveSource = "api" | "public" | "override";

/** Which of the three priority cards is in use: the override when any rate uses it, else
 * the fetched rate card when any rate comes from it, else the public list prices. */
function activeSource(rateCard: ResolvedRateCard | undefined): ActiveSource {
  const all = Object.values(rateCard?.rates ?? {}).flatMap((byCap) => Object.values(byCap ?? {}));
  if (all.some((r) => r?.source === "override")) return "override";
  if (all.some((r) => r?.source === "api")) return "api";
  return "public";
}

const PRIORITY_CARDS: { key: ActiveSource; title: string; body: string }[] = [
  {
    key: "api",
    title: "1 · Rate card API",
    body: "Your contracted prices from Account Management.",
  },
  {
    key: "public",
    title: "2 · If the fetch fails",
    body: "Public list prices (dynatrace.com/pricing/rate-card), shown with a banner until a fetch succeeds.",
  },
  {
    key: "override",
    title: "3 · Only when an admin turns it on",
    body: "Manual override. Used only for the rates an admin enters, and labelled wherever a cost is shown.",
  },
];

export interface ConfigureRateCardProps {
  isAdmin: boolean;
  /** The admin list is empty: the first person to pass Test connection becomes admin. */
  firstAdminViaTestConnection: boolean;
  onRateCardChanged: () => void;
  onAdminAccessChanged: () => void;
}

/** R8: Configure → Rate card (mockup board 5). Non-admins see it read-only: no Fetch now,
 * no override switch or editor, no Connection section. Every write is checked again server-side. */
export function ConfigureRateCard({
  isAdmin,
  firstAdminViaTestConnection,
  onRateCardChanged,
  onAdminAccessChanged,
}: ConfigureRateCardProps) {
  // Same cache key as the app-shell stale banner and RateCardEditor: one shared request.
  const rateCard = useCachedAppFunction<ResolvedRateCard>({ name: "getRateCard", data: {} });
  const data = rateCard.data;
  const api = data?.api ?? null;
  const source = activeSource(data);
  const connected = data?.connectionConfigured ?? false;

  const [fetching, setFetching] = useState(false);
  const [fetchMessage, setFetchMessage] = useState<{ variant: "success" | "warning" | "critical"; text: string } | null>(
    null
  );
  const [fetchDetail, setFetchDetail] = useState<StepDetail | null>(null);

  const refetchRateCard = () => void rateCard.refetch();

  const handleFetch = async () => {
    setFetchMessage(null);
    setFetchDetail(null);
    setFetching(true);
    try {
      const response = await functions.call("fetchRateCard", { data: {} });
      const result = (await response.json()) as FetchRateCardResult;
      if (result?.ok) {
        const missing = result.missingKeys?.length ? ` Not in the rate card: ${result.missingKeys.join(", ")}.` : "";
        setFetchMessage({
          variant: result.missingKeys?.length ? "warning" : "success",
          text: `Fetched ${result.ratesUpdated} rates${result.quote?.quoteNumber ? ` from quote ${result.quote.quoteNumber}` : ""}.${missing}`,
        });
        refetchRateCard();
        onRateCardChanged();
      } else {
        setFetchMessage({ variant: "critical", text: result?.message ?? "Fetch failed. The previous rates are kept." });
        setFetchDetail(result?.detail ?? null);
      }
    } catch {
      setFetchMessage({ variant: "critical", text: "Fetch failed. The previous rates are kept." });
    } finally {
      setFetching(false);
    }
  };

  const fetchedAt = api ? formatDateTime(api.fetchedAt) : null;
  const period = api ? formatPeriod(api.validFrom, api.validTo) : null;

  return (
    <Flex flexDirection="column" gap={24} paddingTop={16}>
      <RateCardStaleBanner
        rateCard={data}
        isAdmin={isAdmin}
        refetchRateCard={refetchRateCard}
        onRateCardChanged={onRateCardChanged}
      />

      {rateCard.error && (
        <MessageContainer variant="critical">
          <MessageContainer.Title>Failed to load the rate card</MessageContainer.Title>
          <MessageContainer.Description>{rateCard.error.message}</MessageContainer.Description>
        </MessageContainer>
      )}

      {/* Status */}
      <Surface elevation="raised" padding={16}>
        <Flex flexDirection="column" gap={8}>
          <Flex alignItems="center" gap={12} flexWrap="wrap">
            <Text style={{ color: connected ? Colors.Text.Success.Default : Colors.Text.Neutral.Subdued }}>
              {connected ? "● Connected" : "Not connected"}
            </Text>
            <Heading level={4}>{source === "public" ? "Public list prices" : "Your contracted rate card"}</Heading>
            {source === "override" && (
              <Chip size="condensed" color="warning">
                Manual override on
              </Chip>
            )}
          </Flex>
          {api && (
            <Text style={SUBDUED}>
              Quote {api.quoteNumber ?? "–"}
              {period && <> · licence period {period}</>}
              {api.currencyCode && <> · {api.currencyCode}</>}
            </Text>
          )}
          <Paragraph>
            {fetchedAt ? <>Last fetched {fetchedAt} by an admin. </> : <>Not fetched yet. </>}
            The app never fetches on its own; an admin clicks Fetch now.
          </Paragraph>
          {isAdmin && (
            <Flex>
              <Button
                variant="accent"
                onClick={() => void handleFetch()}
                disabled={fetching || !data?.connection}
                loading={fetching}
              >
                Fetch now
              </Button>
            </Flex>
          )}
          {fetchMessage && (
            <MessageContainer variant={fetchMessage.variant}>
              <MessageContainer.Description>{fetchMessage.text}</MessageContainer.Description>
            </MessageContainer>
          )}
          {fetchMessage?.variant === "critical" && fetchDetail && (
            <StepFailureDetail detail={fetchDetail} id="configure-fetch-failure" />
          )}
        </Flex>
      </Surface>

      {/* Priority */}
      <Flex flexDirection="column" gap={8}>
        <Heading level={4}>Where rates come from, in order</Heading>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 }}>
          {PRIORITY_CARDS.map((card) => {
            const active = card.key === source;
            return (
              <div
                key={card.key}
                aria-current={active ? "true" : undefined}
                style={{
                  border: `${active ? 2 : 1}px solid ${active ? Colors.Border.Primary.Accent : Colors.Border.Neutral.Default}`,
                  borderRadius: 8,
                  padding: active ? 11 : 12,
                  backgroundColor: active ? Colors.Background.Container.Primary.Default : undefined,
                }}
              >
                <Flex flexDirection="column" gap={4}>
                  <Flex justifyContent="space-between" alignItems="center" gap={8}>
                    <Strong>{card.title}</Strong>
                    {active && (
                      <Chip size="condensed" color="primary">
                        In use
                      </Chip>
                    )}
                  </Flex>
                  <Text textStyle="small">{card.body}</Text>
                </Flex>
              </div>
            );
          })}
        </div>
      </Flex>

      {/* Rates */}
      <Flex flexDirection="column" gap={8}>
        <Heading level={4}>Rates by data type</Heading>
        {data ? <RateCardRatesByTypeTable rateCard={data} /> : !rateCard.error && <Paragraph>Loading rates…</Paragraph>}
        {isAdmin && (
          <RateCardEditor
            variant="configure"
            canEdit={isAdmin}
            currencyLabel={overrideCurrencyLabel(data)}
            onRateCardChanged={onRateCardChanged}
          />
        )}
        <Text textStyle="small" style={SUBDUED}>
          Costs are priced per data type using the bucket&apos;s data type. Retain with Included Queries is a Logs-only
          option.
        </Text>
      </Flex>

      {/* Connection: admins only (and the first-admin Test connection while the list is empty). */}
      {(isAdmin || firstAdminViaTestConnection) && (
        <Surface elevation="flat" padding={16}>
          <RateCardConnection
            variant="configure"
            rateCard={data}
            isAdmin={isAdmin}
            firstAdminViaTestConnection={firstAdminViaTestConnection}
            refetchRateCard={refetchRateCard}
            onAdminAccessChanged={onAdminAccessChanged}
            onRateCardChanged={onRateCardChanged}
          />
        </Surface>
      )}
    </Flex>
  );
}
