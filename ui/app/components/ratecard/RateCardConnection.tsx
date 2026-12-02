import React, { useEffect, useRef, useState } from "react";
import { functions } from "@dynatrace-sdk/app-utils";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { Flex } from "@dynatrace/strato-components/layouts";
import { ExternalLink, Heading, Paragraph, Text } from "@dynatrace/strato-components/typography";
import { FormField, Label, TextInput } from "@dynatrace/strato-components/forms";
import { Button } from "@dynatrace/strato-components/buttons";
import { Accordion, CodeSnippet, MessageContainer } from "@dynatrace/strato-components/content";
import { CheckmarkIcon, MinusIcon, XmarkIcon } from "@dynatrace/strato-icons";
import { RateCardSetupGuide } from "./RateCardSetupGuide";
import {
  ACCOUNT_UUID_INVALID,
  ACCOUNT_UUID_RE,
  VAULT_ID_INVALID,
  VAULT_ID_RE,
  formatDateTime,
  formatPeriod,
  maskTail,
} from "../../lib/rateCardFormat";
import type {
  ChainStep,
  FetchRateCardResult,
  ResolvedRateCard,
  SetRateCardConnectionResult,
  StepDetail,
  TestRateCardConnectionResult,
} from "../../types/rateCard";

// R2 — Connection (admins): the account UUID + Credential Vault entry ID the server-side
// fetch uses. The browser only ever handles those two identifiers; the OAuth client secret
// stays in the vault entry (Token type; the client ID is derived from it server-side) and are read by the App Function (api/lib/rateCardFetch.ts).
// Every check here is UX only; the real gates are server-side, by user ID.

const GUIDE_SEEN_KEY = "queryOptimiser.rateCardGuideSeen";

function readGuideSeen(): boolean {
  try {
    return window.localStorage.getItem(GUIDE_SEEN_KEY) === "1";
  } catch {
    return false;
  }
}

function writeGuideSeen() {
  try {
    window.localStorage.setItem(GUIDE_SEEN_KEY, "1");
  } catch {
    // Per-viewer convenience only.
  }
}

async function callFunction<T>(name: string, data: unknown): Promise<T> {
  const response = await functions.call(name, { data });
  return (await response.json()) as T;
}

type Message = { variant: "success" | "critical" | "warning"; text: string };

export interface RateCardConnectionProps {
  rateCard: ResolvedRateCard | undefined;
  /** Signed-in user is an app admin (server-resolved). */
  isAdmin: boolean;
  /** The admin list is empty: the first person to pass Test connection becomes admin. */
  firstAdminViaTestConnection: boolean;
  refetchRateCard: () => void;
  onAdminAccessChanged: () => void;
  onRateCardChanged: () => void;
  /** R8: in the Configure dialog, Fetch now and the last-fetched line sit in the status card
   * above, so this section leaves them out. Default "classic". */
  variant?: "classic" | "configure";
}

export function RateCardConnection({
  rateCard,
  isAdmin,
  firstAdminViaTestConnection,
  refetchRateCard,
  onAdminAccessChanged,
  onRateCardChanged,
  variant = "classic",
}: RateCardConnectionProps) {
  const showFetch = variant !== "configure";
  const showSection = isAdmin || firstAdminViaTestConnection;
  const connection = rateCard?.connection ?? null;
  const hasSaved = connection !== null;
  const api = rateCard?.api ?? null;

  const [editing, setEditing] = useState(false);
  const [uuidInput, setUuidInput] = useState("");
  const [vaultInput, setVaultInput] = useState("");
  const [uuidError, setUuidError] = useState<string | null>(null);
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<Message | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestRateCardConnectionResult | null>(null);
  const [lastTestAt, setLastTestAt] = useState<string | null>(null);
  const [testFailure, setTestFailure] = useState<string | null>(null);
  const [fetching, setFetching] = useState(false);
  const [fetchMessage, setFetchMessage] = useState<Message | null>(null);
  const [fetchDetail, setFetchDetail] = useState<StepDetail | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);
  const [guideStep, setGuideStep] = useState(0);
  const autoOpened = useRef(false);

  // With nothing saved there is nothing to mask: the fields start editable.
  const fieldsEditable = editing || !hasSaved;

  // Open the guide automatically the first time an admin sees the section unconfigured.
  useEffect(() => {
    if (autoOpened.current || !rateCard || !showSection) return;
    autoOpened.current = true;
    if (!rateCard.connectionConfigured && !readGuideSeen()) {
      setGuideOpen(true);
      writeGuideSeen();
    }
  }, [rateCard, showSection]);

  if (!showSection) {
    const period = api ? formatPeriod(api.validFrom, api.validTo) : null;
    const fetchedAt = api ? formatDateTime(api.fetchedAt) : null;
    return (
      <Paragraph>
        Rates are fetched by an app admin.
        {api ? (
          <>
            {" "}Last fetched {fetchedAt ?? "–"}
            {period && <> · quote period {period}</>}.
          </>
        ) : (
          <> Not fetched yet, so public list prices are in use.</>
        )}
      </Paragraph>
    );
  }

  const validate = (): { accountUuid: string; vaultCredentialId: string } | null => {
    const accountUuid = uuidInput.trim();
    const vaultCredentialId = vaultInput.trim();
    const uErr = ACCOUNT_UUID_RE.test(accountUuid) ? null : ACCOUNT_UUID_INVALID;
    const vErr = VAULT_ID_RE.test(vaultCredentialId) ? null : VAULT_ID_INVALID;
    setUuidError(uErr);
    setVaultError(vErr);
    return uErr || vErr ? null : { accountUuid, vaultCredentialId };
  };

  const startEdit = () => {
    setUuidInput("");
    setVaultInput("");
    setUuidError(null);
    setVaultError(null);
    setSaveMessage(null);
    setEditing(true);
  };

  const cancelEdit = () => {
    setUuidInput("");
    setVaultInput("");
    setUuidError(null);
    setVaultError(null);
    setEditing(false);
  };

  const handleSave = async () => {
    setSaveMessage(null);
    const values = validate();
    if (!values) return;
    setSaving(true);
    try {
      const result = await callFunction<SetRateCardConnectionResult>("setRateCardConnection", values);
      if (result?.success) {
        setSaveMessage({ variant: "success", text: "Connection saved." });
        setEditing(false);
        setUuidInput("");
        setVaultInput("");
        refetchRateCard();
      } else {
        setSaveMessage({ variant: "critical", text: result?.message ?? "Save failed." });
      }
    } catch {
      setSaveMessage({ variant: "critical", text: "Save failed. Please try again." });
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTestFailure(null);
    let payload: { accountUuid?: string; vaultCredentialId?: string } = {};
    if (fieldsEditable) {
      const values = validate();
      if (!values) return;
      payload = values;
    }
    setTesting(true);
    try {
      const result = await callFunction<TestRateCardConnectionResult>("testRateCardConnection", payload);
      setTestResult(result);
      setLastTestAt(new Date().toISOString());
      if (result?.ok && (result.bootstrapped || firstAdminViaTestConnection)) {
        onAdminAccessChanged();
        refetchRateCard();
      }
    } catch {
      setTestResult(null);
      setTestFailure("Test connection failed. Please try again.");
    } finally {
      setTesting(false);
    }
  };

  const handleFetch = async () => {
    setFetchMessage(null);
    setFetchDetail(null);
    setFetching(true);
    try {
      const result = await callFunction<FetchRateCardResult>("fetchRateCard", {});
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

  const busy = saving || testing || fetching;

  return (
    <Flex flexDirection="column" gap={16}>
      <Flex justifyContent="space-between" alignItems="center" gap={8} flexWrap="wrap">
        <Heading level={4}>Connection</Heading>
        <Button
          onClick={() => {
            setGuideStep(0);
            setGuideOpen(true);
            writeGuideSeen();
          }}
        >
          How to set this up
        </Button>
      </Flex>

      {firstAdminViaTestConnection && !isAdmin && (
        <MessageContainer variant="primary">
          <MessageContainer.Description>
            No admins yet. The first person to pass Test connection becomes the app&apos;s first admin.
          </MessageContainer.Description>
        </MessageContainer>
      )}

      <Paragraph>
        The app reads your contracted prices for Logs, Events, Traces and Metrics from the current
        licence period of your account&apos;s rate card. It needs two values: your account UUID and
        the ID of a credential vault entry that holds your OAuth client secret.
      </Paragraph>

      {guideOpen && (
        <RateCardSetupGuide step={guideStep} onStepChange={setGuideStep} onClose={() => setGuideOpen(false)} />
      )}

      {!rateCard?.connectionConfigured && (
        <Paragraph>No connection is saved yet, so public list prices are in use.</Paragraph>
      )}

      <Flex flexDirection="column" gap={12} style={{ maxWidth: 560 }}>
        <ConnectionField
          id="rate-card-account-uuid"
          label="Account UUID"
          helper="From Account Management, or the urn:dtaccount:… value on the OAuth client page"
          editable={fieldsEditable}
          value={fieldsEditable ? uuidInput : maskTail(connection?.accountUuid ?? "")}
          placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
          error={uuidError}
          onChange={(v) => {
            setUuidInput(v);
            setUuidError(null);
          }}
          disabled={busy}
        />
        <ConnectionField
          id="rate-card-vault-id"
          label="Credential vault ID"
          helper="Token entry · AppEngine scope · holds the OAuth client secret"
          editable={fieldsEditable}
          value={fieldsEditable ? vaultInput : maskTail(connection?.vaultCredentialId ?? "")}
          placeholder="CREDENTIALS_VAULT-…"
          error={vaultError}
          onChange={(v) => {
            setVaultInput(v);
            setVaultError(null);
          }}
          disabled={busy}
        />
        {hasSaved && connection?.updatedAt && !fieldsEditable && (
          <Text textStyle="small" style={{ color: Colors.Text.Neutral.Subdued }}>
            Saved {formatDateTime(connection.updatedAt)}
          </Text>
        )}
      </Flex>

      {saveMessage && (
        <MessageContainer variant={saveMessage.variant}>
          <MessageContainer.Description>{saveMessage.text}</MessageContainer.Description>
        </MessageContainer>
      )}

      <Flex gap={8} flexWrap="wrap">
        {isAdmin && !fieldsEditable && (
          <Button onClick={startEdit} disabled={busy}>
            Edit connection
          </Button>
        )}
        {isAdmin && fieldsEditable && (
          <>
            <Button variant="emphasized" onClick={() => void handleSave()} disabled={busy} loading={saving}>
              Save
            </Button>
            {hasSaved && (
              <Button onClick={cancelEdit} disabled={busy}>
                Cancel
              </Button>
            )}
          </>
        )}
        <Button onClick={() => void handleTest()} disabled={busy} loading={testing}>
          Test connection
        </Button>
        {showFetch && (
          <Button
            variant="accent"
            onClick={() => void handleFetch()}
            disabled={busy || !isAdmin || !hasSaved}
            loading={fetching}
          >
            Fetch now
          </Button>
        )}
      </Flex>

      {testFailure && (
        <MessageContainer variant="critical">
          <MessageContainer.Description>{testFailure}</MessageContainer.Description>
        </MessageContainer>
      )}
      {testResult && <TestResultList result={testResult} lastTestAt={lastTestAt} />}

      {fetchMessage && (
        <MessageContainer variant={fetchMessage.variant}>
          <MessageContainer.Description>{fetchMessage.text}</MessageContainer.Description>
        </MessageContainer>
      )}
      {fetchMessage?.variant === "critical" && fetchDetail && <StepFailureDetail detail={fetchDetail} id="fetch-failure" />}

      {showFetch && api && (
        <Paragraph>
          Last fetched {formatDateTime(api.fetchedAt) ?? "–"}
          {formatPeriod(api.validFrom, api.validTo) && <> · quote period {formatPeriod(api.validFrom, api.validTo)}</>}
        </Paragraph>
      )}

      <MessageContainer variant="primary">
        <MessageContainer.Description>
          The app calls sso.dynatrace.com and api.dynatrace.com. These are normally allowed. If Test
          connection says outbound requests are blocked, add both under Settings → External requests.{" "}
          <ExternalLink href="https://developer.dynatrace.com/develop/app-functions/allow-outbound-connections/">
            How to allow them
          </ExternalLink>
        </MessageContainer.Description>
      </MessageContainer>

      <Text textStyle="small" style={{ color: Colors.Text.Neutral.Subdued }}>
        Only admins see this section. The app stores the account UUID and the vault ID, never the
        secret. On each test or fetch, its server function reads the client secret from the vault,
        requests a short-lived access token from Dynatrace SSO, uses it once and discards it. The admin
        who clicks Test connection or Fetch now must have access to the vault entry.
      </Text>
    </Flex>
  );
}

interface ConnectionFieldProps {
  id: string;
  label: string;
  helper: string;
  editable: boolean;
  value: string;
  placeholder: string;
  error: string | null;
  onChange: (value: string) => void;
  disabled: boolean;
}

function ConnectionField({ id, label, helper, editable, value, placeholder, error, onChange, disabled }: ConnectionFieldProps) {
  const helperId = `${id}-helper`;
  const errorId = `${id}-error`;
  return (
    <FormField>
      <Label>{label}</Label>
      <TextInput
        value={value}
        onChange={(v) => onChange(v)}
        readOnly={!editable}
        disabled={disabled && editable}
        placeholder={editable ? placeholder : undefined}
        aria-describedby={error ? `${helperId} ${errorId}` : helperId}
        aria-invalid={error ? true : undefined}
        autoComplete="off"
      />
      <Text id={helperId} textStyle="small" style={{ color: Colors.Text.Neutral.Subdued }}>
        {helper}
      </Text>
      {error && (
        <Text id={errorId} textStyle="small" style={{ color: Colors.Text.Critical.Default }}>
          {error}
        </Text>
      )}
    </FormField>
  );
}

const STEP_ROWS: { key: keyof TestRateCardConnectionResult["steps"]; label: string }[] = [
  { key: "vault", label: "Read the vault entry" },
  { key: "token", label: "Get an access token" },
  { key: "rateCard", label: "Read the rate card" },
  { key: "currentQuote", label: "Current licence period" },
  { key: "rates", label: "Rates for Logs, Events, Traces, Metrics" },
];

function StepIcon({ status }: { status: ChainStep["status"] }) {
  if (status === "pass") {
    return (
      <span style={{ color: Colors.Text.Success.Default, display: "inline-flex" }} aria-label="Passed" role="img">
        <CheckmarkIcon />
      </span>
    );
  }
  if (status === "fail") {
    return (
      <span style={{ color: Colors.Text.Critical.Default, display: "inline-flex" }} aria-label="Failed" role="img">
        <XmarkIcon />
      </span>
    );
  }
  return (
    <span style={{ color: Colors.Text.Neutral.Subdued, display: "inline-flex" }} aria-label="Skipped" role="img">
      <MinusIcon />
    </span>
  );
}

function stepDetail(result: TestRateCardConnectionResult, key: (typeof STEP_ROWS)[number]["key"]): string | null {
  if (key === "currentQuote") {
    const quote = result.steps.currentQuote.quote;
    if (!quote) return null;
    const period = formatPeriod(quote.startTime, quote.endTime);
    return [quote.quoteNumber, period].filter(Boolean).join(" · ") || null;
  }
  if (key === "rates") {
    const r = result.steps.rates;
    if (r.status === "skipped") return null;
    return `${r.found} of ${r.expected} found`;
  }
  return null;
}

function TestResultList({ result, lastTestAt }: { result: TestRateCardConnectionResult; lastTestAt: string | null }) {
  const steps = result.steps;
  const anyStepFailed = STEP_ROWS.some((row) => steps?.[row.key]?.status === "fail");
  return (
    <Flex flexDirection="column" gap={8} aria-live="polite">
      {!result.ok && !anyStepFailed && result.message && (
        <MessageContainer variant="critical">
          <MessageContainer.Description>{result.message}</MessageContainer.Description>
        </MessageContainer>
      )}
      {result.ok && result.bootstrapped && (
        <MessageContainer variant="success">
          <MessageContainer.Description>You are now the app&apos;s first admin.</MessageContainer.Description>
        </MessageContainer>
      )}
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 8 }}>
        {STEP_ROWS.map((row) => {
          const step = steps?.[row.key];
          const status = step?.status ?? "skipped";
          const detail = stepDetail(result, row.key);
          return (
            <li key={row.key}>
              <Flex gap={8} alignItems="flex-start">
                <StepIcon status={status} />
                <Flex flexDirection="column" gap={2} style={{ flex: 1, minWidth: 0 }}>
                  <Text>
                    {row.label}
                    {detail && <span style={{ color: Colors.Text.Neutral.Subdued }}> · {detail}</span>}
                    {status === "skipped" && <span style={{ color: Colors.Text.Neutral.Subdued }}> · skipped</span>}
                  </Text>
                  {status === "fail" && result.message && (
                    <Text textStyle="small" style={{ color: Colors.Text.Critical.Default }}>
                      {result.message}
                    </Text>
                  )}
                  {status === "fail" && step?.detail && <StepFailureDetail detail={step.detail} id={`test-${row.key}`} />}
                </Flex>
              </Flex>
            </li>
          );
        })}
      </ul>
      {lastTestAt && (
        <Text textStyle="small" style={{ color: Colors.Text.Neutral.Subdued }}>
          Last test · {formatDateTime(lastTestAt)}
        </Text>
      )}
    </Flex>
  );
}

/** "HTTP 401 · POST sso.dynatrace.com/sso/oauth2/token · 312 ms" */
function detailSummary(detail: StepDetail): string {
  const status = detail.httpStatus === null ? "No HTTP response" : `HTTP ${detail.httpStatus}`;
  return `${status} · ${detail.method} ${detail.endpoint} · ${detail.durationMs.toLocaleString()} ms`;
}

/** A failing step's call and its (server-sanitised) upstream response, expandable. */
export function StepFailureDetail({ detail, id }: { detail: StepDetail; id: string }) {
  const hasResponse = Boolean(detail.responseBody) || Boolean(detail.errorName);
  const body = detail.responseBody ?? "";
  const looksJson = /^\s*[[{]/.test(body);
  return (
    <Flex flexDirection="column" gap={4} style={{ minWidth: 0, maxWidth: "100%" }}>
      <Text textStyle="small" style={{ color: Colors.Text.Neutral.Subdued, overflowWrap: "anywhere" }}>
        {detailSummary(detail)}
      </Text>
      {hasResponse && (
        <Accordion>
          <Accordion.Section id={`${id}-response`}>
            <Accordion.SectionLabel>Show response</Accordion.SectionLabel>
            <Accordion.SectionContent>
              <Flex flexDirection="column" gap={4} style={{ minWidth: 0 }}>
                {detail.errorName && (
                  <Text textStyle="small">
                    Error: <code>{detail.errorName}</code>
                  </Text>
                )}
                {body ? (
                  <CodeSnippet
                    language={looksJson ? "json" : undefined}
                    showLineNumbers={false}
                    lineBreaks
                    maxHeight={320}
                    size="condensed"
                    aria-label="Upstream response"
                  >
                    {body}
                  </CodeSnippet>
                ) : (
                  <Text textStyle="small" style={{ color: Colors.Text.Neutral.Subdued }}>
                    No response body.
                  </Text>
                )}
                {detail.responseTruncated && (
                  <Text textStyle="small" style={{ color: Colors.Text.Neutral.Subdued }}>
                    Response truncated to 4,000 characters
                  </Text>
                )}
              </Flex>
            </Accordion.SectionContent>
          </Accordion.Section>
        </Accordion>
      )}
    </Flex>
  );
}
