import type React from "react";
import Typography from "@dynatrace/strato-design-tokens/typography";

// Strato type styles as inline-style objects, for elements that cannot use the Strato
// typography components' `textStyle` (spans, chips, table cells, code blocks). Every
// size, weight, family and line height comes from the design tokens, so text follows
// the Strato scale: small 12px, base 14px, heading 5 16px, heading 4 20px.

interface TypeToken {
  Family: string;
  Weight: string;
  Size: string;
  LineHeight: string;
}

function toStyle(token: TypeToken): React.CSSProperties {
  return {
    fontFamily: token.Family,
    fontWeight: token.Weight,
    fontSize: token.Size,
    lineHeight: token.LineHeight,
  };
}

export const TYPE = {
  small: toStyle(Typography.Text.Small.Default),
  smallEmphasized: toStyle(Typography.Text.Small.Emphasized),
  base: toStyle(Typography.Text.Base.Default),
  baseEmphasized: toStyle(Typography.Text.Base.Emphasized),
  codeSmall: toStyle(Typography.Code.Small.Default),
  codeBase: toStyle(Typography.Code.Base.Default),
  heading5: toStyle(Typography.Heading.Level5),
  heading4: toStyle(Typography.Heading.Level4),
  /** The emphasized text weight, for text that keeps its inherited size. */
  emphasisWeight: Typography.Text.Base.Emphasized.Weight as React.CSSProperties["fontWeight"],
} as const;
