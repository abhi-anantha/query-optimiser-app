import React, { Component, type ErrorInfo, type ReactNode } from "react";
import { Flex } from "@dynatrace/strato-components/layouts";
import { MessageContainer } from "@dynatrace/strato-components/content";

interface ErrorBoundaryProps {
  /** Human-readable name of the section this boundary guards, shown in the fallback UI. */
  label: string;
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
  errorInfo: ErrorInfo | null;
}

/**
 * Diagnostic error boundary — added during the Phase 2 "blank Overview" investigation
 * (build plan Bug Log) specifically so a render crash produces a visible, labeled
 * message in the UI itself, instead of a silent blank area that's indistinguishable
 * from "still loading" or "nothing to show" without DevTools. Keep this in place
 * permanently as a safety net, not just while debugging this bug.
 *
 * Phase 8 security-hardening fix: this previously also rendered the raw
 * `error.stack`/`componentStack` in the fallback UI — real component file paths and
 * call stacks shown to any user who hits a render crash. Removed; `console.error`
 * still logs the full error/stack for real debugging (visible in DevTools to whoever
 * is actually debugging), and the on-screen message is now just the labeled section
 * name + `error.message`, consistent with every other error display in this app
 * (e.g. the `firstError.message` pattern used for backend errors on every tab).
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null, errorInfo: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    this.setState({ error, errorInfo });
    console.error(`[ErrorBoundary: ${this.props.label}]`, error, errorInfo);
  }

  render() {
    if (this.state.error) {
      return (
        <Flex flexDirection="column" gap={8} padding={16}>
          <MessageContainer variant="critical">
            <MessageContainer.Title>
              {this.props.label} failed to render
            </MessageContainer.Title>
            <MessageContainer.Description>{this.state.error.message}</MessageContainer.Description>
          </MessageContainer>
        </Flex>
      );
    }
    return this.props.children;
  }
}
