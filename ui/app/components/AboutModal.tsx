import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Modal } from "@dynatrace/strato-components/overlays";
import { Button } from "@dynatrace/strato-components/buttons";
import { ChevronLeftIcon, ChevronRightIcon, CopyIcon, MaximizeIcon, XmarkIcon } from "@dynatrace/strato-icons";
import { FocusScope } from "@dynatrace/strato-components/core";
import { Tab, Tabs } from "@dynatrace/strato-components/navigation";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Code, ExternalLink, Heading, List, Paragraph, Strong, Text } from "@dynatrace/strato-components/typography";
import { DataTable, SimpleTable } from "@dynatrace/strato-components/tables";
import type { DataTableColumnDef, SimpleTableColumnDef } from "@dynatrace/strato-components/tables";
import Colors from "@dynatrace/strato-design-tokens/colors";
import Borders from "@dynatrace/strato-design-tokens/borders";
import BoxShadows from "@dynatrace/strato-design-tokens/box-shadows";
// Same import appMeta.ts uses, so the App ID, version and scopes stay in sync with app.config.json.
import manifest from "../../../app.config.json";
import { APP_INFO, RELEASE_NOTES } from "../appInfo";
import { APP_META } from "../appMeta";
import "./AboutModal.css";

// R8: copy for the new view's tabs (Prioritise, Trend Analysis, Query Explorer) and Configure; approved by the user.
const draftContents = [
  ["Prioritise", "A map of dashboards, notebooks and apps by cost and findings, and a Pattern Explorer that lists the same assets with how many finding patterns each matches. Start with the top-right corner of the map."],
  ["Trend Analysis", "Grail spend for the timeframe: Query, Ingest & Process and Retain, split by data type, with the top buckets, users and apps, a daily trend, unit costs, a first-half versus second-half comparison and bucket strategy."],
  ["Query Explorer", "Every billed query in the timeframe, with its asset, user and billed cost. Filter the list and open a query to see its DQL and findings."],
  ["Configure", "The rate card and the admin list."],
] as const;

const OAUTH_CLIENTS_DOC =
  "https://docs.dynatrace.com/docs/manage/identity-access-management/access-tokens-and-oauth-clients/oauth-clients";

const SETUP_LINKS = {
  oauthClients: { label: "OAuth clients", href: OAUTH_CLIENTS_DOC },
  credentialVault: { label: "Credential vault", href: "https://docs.dynatrace.com/docs/manage/credential-vault" },
  allowOutbound: {
    label: "Allow outbound connections",
    href: "https://developer.dynatrace.com/develop/app-functions/allow-outbound-connections/",
  },
  rateCardApi: {
    label: "Rate card API",
    href: "https://docs.dynatrace.com/docs/dynatrace-api/account-management-api/dynatrace-platform-subscription-api",
  },
} as const;

/** Plain one-line description per scope in app.config.json (keyed by scope name). */
const SCOPE_DESCRIPTIONS: Record<string, string> = {
  "storage:bucket-definitions:read": "Read bucket definitions and retention settings",
  "storage:system:read": "Read system tables (billing, query executions)",
  "storage:buckets:read": "Read bucket retention and table types",
  "document:documents:read": "Read dashboard and notebook metadata",
  "app-settings:objects:read": "Read shared app settings",
  "app-settings:objects:write": "Save shared app settings",
  "davis-copilot:conversations:execute": "Ask Davis Assist for recommendations",
  "automation:workflows:read": "Read workflow definitions",
  "settings:objects:read": "Read anomaly detector settings",
  "environment-api:credentials:read": "Read the rate-card vault entry",
};

interface ScopeRow {
  name: string;
  description: string;
}

const SCOPE_ROWS: ScopeRow[] = manifest.app.scopes.map((scope) => ({
  name: scope.name,
  description: SCOPE_DESCRIPTIONS[scope.name] ?? "",
}));

function copyText(text: string) {
  void navigator.clipboard?.writeText(text).catch(() => undefined);
}

const SCOPE_COLUMNS: SimpleTableColumnDef<ScopeRow>[] = [
  { id: "name", header: "Permission", accessor: "name" },
  { id: "description", header: "Description", accessor: "description" },
  {
    id: "copy",
    header: "",
    accessor: "name",
    width: 56,
    alignment: "center",
    cell: ({ rowData }) => (
      <Button size="condensed" variant="default" aria-label={`Copy ${rowData.name}`} onClick={() => copyText(rowData.name)}>
        <Button.Prefix><CopyIcon /></Button.Prefix>
      </Button>
    ),
  },
];

/** "2026-11-02" -> "02/11/2026" */
function formatDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

interface ReleaseRow {
  version: string;
  published: string;
}

const RELEASE_ROWS: ReleaseRow[] = RELEASE_NOTES.map((r) => ({ version: r.version, published: formatDate(r.date) }));

const RELEASE_COLUMNS: DataTableColumnDef<ReleaseRow>[] = [
  { id: "version", header: "Release", accessor: "version" },
  { id: "published", header: "Date published", accessor: "published" },
];

const SUBDUED: React.CSSProperties = { color: Colors.Text.Neutral.Subdued };

const VALUE_BOX: React.CSSProperties = {
  background: Colors.Background.Container.Neutral.Default,
  borderRadius: Borders.Radius.Container.Subdued,
};

type Shot = (typeof APP_INFO.screenshots)[number];

/**
 * Full-screen screenshot viewer. Portalled to document.body (outside the app's inert FocusProvider wrapper)
 * and stacked above the About modal's overlay container. Strato's FocusScope traps focus here and, being the
 * top scope, stops the About modal from pulling focus back. Keys are caught on document in the capture phase,
 * so Esc never reaches the About modal's own Esc handler.
 */
function ScreenshotViewer({
  shots,
  index,
  onIndexChange,
  onClose,
}: {
  shots: readonly Shot[];
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
}) {
  const [direction, setDirection] = useState<1 | -1>(1);
  const count = shots.length;
  const shot = shots[index];

  const go = useCallback(
    (step: 1 | -1) => {
      setDirection(step);
      onIndexChange((index + step + count) % count);
    },
    [index, count, onIndexChange],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      } else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        event.preventDefault();
        event.stopPropagation();
        go(event.key === "ArrowRight" ? 1 : -1);
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [go, onClose]);

  const onBackdropClick = (event: React.MouseEvent<HTMLElement>) => {
    if (event.target === event.currentTarget) onClose();
  };

  return createPortal(
    <FocusScope contain autoFocus>
      <div
        className="about-viewer"
        role="dialog"
        aria-modal="true"
        aria-label="Screenshot viewer"
        style={{ background: Colors.Background.Surface.Backdrop }}
        onClick={onBackdropClick}
      >
        <div className="about-viewer__stage" onClick={onBackdropClick}>
          <img
            key={shot.src}
            className={`about-viewer__img about-viewer__img--${direction === 1 ? "next" : "prev"}`}
            src={shot.src}
            alt={shot.caption}
            style={{ boxShadow: BoxShadows.Surface.Raised.Rest, borderRadius: Borders.Radius.Container.Default }}
          />
        </div>
        <div
          className="about-viewer__bar"
          style={{ background: Colors.Background.Surface.Default, borderRadius: Borders.Radius.Container.Default }}
        >
          <Text>{shot.caption}</Text>
          <Text style={SUBDUED} aria-live="polite">{`${index + 1} of ${count}`}</Text>
        </div>
        <Button className="about-viewer__close" variant="emphasized" aria-label="Close viewer" onClick={onClose}>
          <Button.Prefix><XmarkIcon /></Button.Prefix>
        </Button>
        <Button
          className="about-viewer__nav about-viewer__nav--prev"
          variant="emphasized"
          aria-label="Previous screenshot"
          onClick={() => go(-1)}
        >
          <Button.Prefix><ChevronLeftIcon /></Button.Prefix>
        </Button>
        <Button
          className="about-viewer__nav about-viewer__nav--next"
          variant="emphasized"
          aria-label="Next screenshot"
          onClick={() => go(1)}
        >
          <Button.Prefix><ChevronRightIcon /></Button.Prefix>
        </Button>
      </div>
    </FocusScope>,
    document.body,
  );
}

function ScreenshotStrip() {
  const shots = APP_INFO.screenshots;
  const [track, setTrack] = useState<HTMLDivElement | null>(null);
  const [atStart, setAtStart] = useState(true);
  const [atEnd, setAtEnd] = useState(false);
  const [selected, setSelected] = useState(0);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const tileRefs = useRef<(HTMLDivElement | null)[]>([]);
  const restoreFocusTo = useRef<number | null>(null);

  const update = useCallback(() => {
    if (!track) return;
    setAtStart(track.scrollLeft <= 1);
    setAtEnd(track.scrollLeft + track.clientWidth >= track.scrollWidth - 1);
  }, [track]);

  useEffect(() => {
    if (!track) return;
    update();
    const observer = new ResizeObserver(update);
    observer.observe(track);
    return () => observer.disconnect();
  }, [track, update]);

  // After the viewer unmounts (FocusScope restores focus to whatever opened it), move focus to the tile
  // of the image last shown, so the strip follows the viewer.
  useEffect(() => {
    if (viewerIndex !== null || restoreFocusTo.current === null) return;
    tileRefs.current[restoreFocusTo.current]?.focus();
    restoreFocusTo.current = null;
  }, [viewerIndex]);

  const scrollByOne = (direction: 1 | -1) => {
    if (!track) return;
    const item = track.firstElementChild as HTMLElement | null;
    const step = item ? item.offsetWidth + 16 : track.clientWidth * 0.6;
    track.scrollBy({ left: direction * step, behavior: "smooth" });
  };

  const openViewer = (index: number) => {
    setSelected(index);
    setViewerIndex(index);
  };

  const closeViewer = useCallback(() => {
    if (viewerIndex === null) return;
    restoreFocusTo.current = viewerIndex;
    setSelected(viewerIndex);
    setViewerIndex(null);
  }, [viewerIndex]);

  return (
    <div
      className="about-strip"
      style={
        {
          background: Colors.Background.Container.Neutral.Default,
          borderRadius: Borders.Radius.Container.Default,
          "--about-strip-accent": Colors.Border.Primary.Default,
        } as React.CSSProperties
      }
    >
      <div className="about-strip__track" ref={setTrack} onScroll={update}>
        {shots.map((shot, i) => (
          <figure key={shot.src} className="about-strip__item">
            <div
              ref={(el) => {
                tileRefs.current[i] = el;
              }}
              className={`about-strip__tile${selected === i ? " about-strip__tile--selected" : ""}`}
              role="button"
              tabIndex={0}
              aria-label={`View larger: ${shot.caption}`}
              onClick={() => openViewer(i)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  openViewer(i);
                }
              }}
              style={{ boxShadow: BoxShadows.Surface.Raised.Rest }}
            >
              <img className="about-strip__img" src={shot.src} alt={shot.caption} onLoad={update} />
              <Button
                className="about-strip__zoom"
                variant="emphasized"
                size="condensed"
                aria-label="View larger"
                tabIndex={-1}
                onClick={(event: React.MouseEvent) => {
                  event.stopPropagation();
                  openViewer(i);
                }}
              >
                <Button.Prefix><MaximizeIcon /></Button.Prefix>
              </Button>
            </div>
            <figcaption>
              <Text textStyle="small" style={SUBDUED}>{shot.caption}</Text>
            </figcaption>
          </figure>
        ))}
      </div>
      {!atStart && (
        <Button
          className="about-strip__nav about-strip__nav--prev"
          variant="emphasized"
          aria-label="Previous screenshot"
          onClick={() => scrollByOne(-1)}
        >
          <Button.Prefix><ChevronLeftIcon /></Button.Prefix>
        </Button>
      )}
      {!atEnd && (
        <Button
          className="about-strip__nav about-strip__nav--next"
          variant="emphasized"
          aria-label="Next screenshot"
          onClick={() => scrollByOne(1)}
        >
          <Button.Prefix><ChevronRightIcon /></Button.Prefix>
        </Button>
      )}
      {viewerIndex !== null && (
        <ScreenshotViewer shots={shots} index={viewerIndex} onIndexChange={setViewerIndex} onClose={closeViewer} />
      )}
    </div>
  );
}

function Sidebar() {
  return (
    <Flex flexDirection="column" gap={20}>
      <Flex flexDirection="column" gap={6}>
        <Heading level={5}>Documentation</Heading>
        <ExternalLink href={APP_INFO.applicationDocumentation}>See documentation</ExternalLink>
        <ExternalLink href={APP_INFO.githubRepository}>Source code</ExternalLink>
      </Flex>
      <Flex flexDirection="column" gap={6}>
        <Heading level={5}>Support</Heading>
        <ExternalLink href={APP_INFO.githubIssues}>Report an issue</ExternalLink>
        <ExternalLink href={APP_INFO.enhancementRequest}>Request an enhancement on GitHub</ExternalLink>
      </Flex>
      <Flex flexDirection="column" gap={6}>
        <Heading level={5}>Dynatrace docs</Heading>
        <ExternalLink href={APP_INFO.dynatraceDocumentation}>Dynatrace documentation</ExternalLink>
      </Flex>
    </Flex>
  );
}

function TabLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="about-tab">
      <Flex flexDirection="column" gap={16}>{children}</Flex>
      <Sidebar />
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Flex flexDirection="column" gap={8}>
      <Heading level={4}>{title}</Heading>
      {children}
    </Flex>
  );
}

function ValueBox({ value, copyLabel }: { value: string; copyLabel?: string }) {
  return (
    <div className="about-value-box" style={VALUE_BOX}>
      <Code>{value}</Code>
      {copyLabel && (
        <Button size="condensed" variant="default" aria-label={copyLabel} onClick={() => copyText(value)}>
          <Button.Prefix><CopyIcon /></Button.Prefix>
        </Button>
      )}
    </div>
  );
}

function ProductInformation() {
  return (
    <TabLayout>
      <Section title="Overview">
        <Paragraph>
          <Strong>Query Optimiser</Strong> shows <Strong>what your Grail queries, ingest and retention cost</Strong> in this
          environment, priced from Dynatrace billing events, and{" "}
          <Strong>which dashboards, notebooks, apps and API callers to fix first</Strong>. Costs use your{" "}
          <Strong>contracted rate card</Strong> when an admin has fetched it, otherwise public list prices.
        </Paragraph>
        <Paragraph>Query Optimiser ships …</Paragraph>
        <List>
          <Text><Strong>Prioritise</Strong>: a map of every asset with billed query cost, by cost and effort to fix (assets with no findings sit in Deprioritise), and a Pattern Explorer table of the same assets.</Text>
          <Text><Strong>Trend Analysis</Strong>: Grail spend by data type, bucket, user and app over time.</Text>
          <Text><Strong>Query Explorer</Strong>: every billed query with its asset, user, cost and DQL.</Text>
          <Text><Strong>Configure</Strong>: the rate card and the admin list.</Text>
        </List>
      </Section>
      <Section title="Use cases">
        <Paragraph>Use Query Optimiser to:</Paragraph>
        <List>
          <Text>Find the dashboards, notebooks, apps and API tokens that drive query cost.</Text>
          <Text>See the exact DQL behind a cost and the findings that apply to it.</Text>
          <Text>Track ingest, retain and query spend by data type and bucket.</Text>
          <Text>Price usage with your own contracted rates.</Text>
          <Text>Ask Davis Assist for a recommendation on an asset.</Text>
        </List>
      </Section>
      <Section title="Get started">
        <Paragraph>
          An admin connects the contracted rate card once, in <Strong>Configure → Rate card → Connection</Strong>:
        </Paragraph>
        <List ordered>
          <Text>
            Create an OAuth client in Account Management with only &quot;View usage and consumption&quot;
            (account-uac-read).{" "}
            <ExternalLink href={SETUP_LINKS.oauthClients.href}>{SETUP_LINKS.oauthClients.label}</ExternalLink>
          </Text>
          <Text>
            Store its client secret (dt0s02.…) in a Credential Vault <Strong>Token</Strong> entry with AppEngine scope.{" "}
            <ExternalLink href={SETUP_LINKS.credentialVault.href}>{SETUP_LINKS.credentialVault.label}</ExternalLink>
          </Text>
          <Text>
            Enter your account UUID and the vault ID, then click <Strong>Test connection</Strong> and{" "}
            <Strong>Fetch now</Strong>.{" "}
            <ExternalLink href={SETUP_LINKS.rateCardApi.href}>{SETUP_LINKS.rateCardApi.label}</ExternalLink>
          </Text>
          <Text>
            If outbound requests are limited, allow sso.dynatrace.com and api.dynatrace.com.{" "}
            <ExternalLink href={SETUP_LINKS.allowOutbound.href}>{SETUP_LINKS.allowOutbound.label}</ExternalLink>
          </Text>
        </List>
        <Paragraph>Until then, costs use public list prices.</Paragraph>
      </Section>
      <Section title="Details">
        <List>
          <Text>The app only reads. It doesn&apos;t change monitored data, queries, dashboards or billing settings.</Text>
          <Text>
            Dashboards and notebooks show their real names when you can open them, and are marked{" "}
            <Strong>Private</Strong> when you can&apos;t.
          </Text>
          <Text>User emails are masked. Users and asset names are never sent to Davis Assist.</Text>
          <Text>The app stores the account UUID and the vault ID, never the secret.</Text>
          <Text>
            Admins are listed in <Strong>Configure → Admins</Strong>. The classic view is still available from the ⓘ menu.
          </Text>
        </List>
      </Section>
    </TabLayout>
  );
}

function TechnicalInformation() {
  return (
    <TabLayout>
      <Section title="App ID">
        <ValueBox value={manifest.app.id} copyLabel="Copy app ID" />
      </Section>
      <Section title="Version">
        <ValueBox value={manifest.app.version} />
      </Section>
      <Section title="User permissions">
        <Flex justifyContent="space-between" alignItems="center" gap={12}>
          <Text>Users need the following permissions to use the latest version of the app:</Text>
          <Button
            size="condensed"
            variant="default"
            onClick={() => copyText(SCOPE_ROWS.map((s) => s.name).join("\n"))}
          >
            <Button.Prefix><CopyIcon /></Button.Prefix>
            Copy all
          </Button>
        </Flex>
        <SimpleTable data={SCOPE_ROWS} columns={SCOPE_COLUMNS} />
      </Section>
    </TabLayout>
  );
}

function Contents() {
  return (
    <TabLayout>
      <Flex flexDirection="column" gap={8}>
        {draftContents.map(([title, description]) => (
          <Paragraph key={title}><Strong>{title}</Strong> — {description}</Paragraph>
        ))}
      </Flex>
    </TabLayout>
  );
}

function ReleaseNotes() {
  return (
    <TabLayout>
      <Section title="Full version history">
        <DataTable data={RELEASE_ROWS} columns={RELEASE_COLUMNS} rowId={(row) => row.version} fullWidth>
          <DataTable.ExpandableRow defaultExpandedRows={{ [RELEASE_NOTES[0].version]: true }}>
            {({ row }: { row: ReleaseRow }) => {
              const release = RELEASE_NOTES.find((r) => r.version === row.version);
              if (!release) return null;
              return (
                <Flex flexDirection="column" gap={8} padding={12}>
                  <Strong>What&apos;s new</Strong>
                  <List>
                    {release.whatsNew.map((item) => <Text key={item}>{item}</Text>)}
                  </List>
                  {release.fixes && (
                    <>
                      <Strong>Fixes</Strong>
                      <List>
                        {release.fixes.map((item) => <Text key={item}>{item}</Text>)}
                      </List>
                    </>
                  )}
                </Flex>
              );
            }}
          </DataTable.ExpandableRow>
        </DataTable>
      </Section>
    </TabLayout>
  );
}

export interface AboutModalProps {
  show: boolean;
  onDismiss: () => void;
}

export function AboutModal({ show, onDismiss }: AboutModalProps) {
  const [selectedTab, setSelectedTab] = useState(0);

  return (
    <Modal title={`About ${APP_META.name}`} show={show} onDismiss={onDismiss} size="large">
      <Flex flexDirection="column" gap={20}>
        <Flex flexDirection="column" gap={4}>
          <Heading level={2}>{APP_META.name}</Heading>
          <Paragraph>{APP_META.description}</Paragraph>
        </Flex>
        <ScreenshotStrip />
        <Tabs selectedIndex={selectedTab} onChange={setSelectedTab}>
          <Tab title="Product information">
            <ProductInformation />
          </Tab>
          <Tab title="Technical information">
            <TechnicalInformation />
          </Tab>
          <Tab title="Contents">
            <Contents />
          </Tab>
          <Tab title="Release notes">
            <ReleaseNotes />
          </Tab>
        </Tabs>
      </Flex>
    </Modal>
  );
}
