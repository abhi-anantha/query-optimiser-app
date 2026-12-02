import React from "react";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Heading, Text, ExternalLink, List } from "@dynatrace/strato-components/typography";
import { Button } from "@dynatrace/strato-components/buttons";
import { XmarkIcon } from "@dynatrace/strato-icons";

interface GuideStep {
  title: string;
  bullets: string[];
  links: { label: string; href: string }[];
}

const OAUTH_CLIENTS_DOC =
  "https://docs.dynatrace.com/docs/manage/identity-access-management/access-tokens-and-oauth-clients/oauth-clients";

const STEPS: GuideStep[] = [
  {
    title: "Create an OAuth client",
    bullets: [
      "In Account Management, open Identity & access management → OAuth clients → Create client.",
      "Choose a service user (or a user with account management rights) as the subject.",
      'Under Account, select only "View usage and consumption" (account-uac-read).',
      "Create it and copy the client ID and secret. The secret is shown only once.",
    ],
    links: [
      { label: "OAuth clients", href: OAUTH_CLIENTS_DOC },
      {
        label: "Account API permissions",
        href: "https://docs.dynatrace.com/docs/dynatrace-api/basics/dynatrace-api-authentication/account-api-authentication",
      },
    ],
  },
  {
    title: "Store the client secret in the Credential Vault",
    bullets: [
      "In this environment, open Credential Vault → Add new credential.",
      "Type: Token. Value: the OAuth client secret (it starts with dt0s02.).",
      "Credential scope: AppEngine. Share it with the app admins who will test or fetch.",
      "Save, then copy the entry ID (CREDENTIALS_VAULT-…).",
      "Don't store an access token: it expires after 5 minutes. The app requests a new one on every call.",
    ],
    links: [
      { label: "Credential vault", href: "https://docs.dynatrace.com/docs/manage/credential-vault" },
      { label: "Secrets in apps", href: "https://developer.dynatrace.com/develop/security/manage-secrets/" },
    ],
  },
  {
    title: "Find your account UUID",
    bullets: [
      "It is part of the account URN, urn:dtaccount:<UUID>, shown when you create the OAuth client.",
      "It is also in the browser address bar in Account Management.",
      "It is an identifier, not a secret.",
    ],
    links: [{ label: "OAuth clients", href: OAUTH_CLIENTS_DOC }],
  },
  {
    title: "Enter both values and test",
    bullets: [
      "Click Edit connection, paste the account UUID and the vault ID, and save.",
      "Click Test connection. Every step should show a tick.",
      "Click Fetch now. The app uses the current licence period only, and only the Logs, Events, Traces and Metrics rates.",
      "Fetch again whenever your contract changes; the app reminds you after 30 days.",
    ],
    links: [
      {
        label: "Rate card API",
        href: "https://docs.dynatrace.com/docs/dynatrace-api/account-management-api/dynatrace-platform-subscription-api",
      },
    ],
  },
];

export interface RateCardSetupGuideProps {
  step: number;
  onStepChange: (step: number) => void;
  onClose: () => void;
}

/** R2: the inline 4-step "How to set this up" guide inside the Connection section. */
export function RateCardSetupGuide({ step, onStepChange, onClose }: RateCardSetupGuideProps) {
  const index = Math.min(Math.max(step, 0), STEPS.length - 1);
  const current = STEPS[index];
  const isLast = index === STEPS.length - 1;

  return (
    <section
      aria-label="Setup guide"
      style={{
        border: `1px solid ${Colors.Border.Neutral.Default}`,
        borderRadius: 8,
        padding: 16,
        backgroundColor: Colors.Background.Container.Neutral.Default,
      }}
    >
      <Flex flexDirection="column" gap={12}>
        <Flex justifyContent="space-between" alignItems="center" gap={8}>
          <Text>
            Step {index + 1} of {STEPS.length}
          </Text>
          <Button aria-label="Close setup guide" onClick={onClose}>
            <Button.Prefix>
              <XmarkIcon />
            </Button.Prefix>
          </Button>
        </Flex>
        <div
          role="progressbar"
          aria-label="Setup guide progress"
          aria-valuemin={1}
          aria-valuemax={STEPS.length}
          aria-valuenow={index + 1}
          style={{ display: "flex", gap: 4 }}
        >
          {STEPS.map((s, i) => (
            <div
              key={s.title}
              style={{
                flex: 1,
                height: 4,
                borderRadius: 2,
                backgroundColor: i <= index ? Colors.Border.Primary.Accent : Colors.Border.Neutral.Default,
              }}
            />
          ))}
        </div>
        <Heading level={5}>{current.title}</Heading>
        <List>
          {current.bullets.map((b) => (
            <Text key={b}>{b}</Text>
          ))}
        </List>
        <Flex gap={16} flexWrap="wrap">
          {current.links.map((l) => (
            <ExternalLink key={l.href + l.label} href={l.href}>
              {l.label}
            </ExternalLink>
          ))}
        </Flex>
        <Flex gap={8} justifyContent="flex-end">
          <Button onClick={() => onStepChange(index - 1)} disabled={index === 0}>
            Back
          </Button>
          <Button variant="emphasized" onClick={() => (isLast ? onClose() : onStepChange(index + 1))}>
            {isLast ? "Done" : "Next"}
          </Button>
        </Flex>
      </Flex>
    </section>
  );
}
