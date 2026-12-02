// Security Fix Prompt S2, Part B — S1 (Security_Findings.md, S-06) live-confirmed real,
// unmasked employee emails reach the browser raw from at least 13 server-side files,
// because ui/app/lib/format.ts's `maskEmail()` is a UI-only, purely cosmetic transform:
// the real value is already in the network response by the time any component chooses
// how to render it, readable via DevTools/network tab regardless. Ported here
// (identical algorithm, kept as a separate copy rather than imported — this app's
// existing convention: the UI bundle and the App Function sandbox are different
// runtimes/tsconfigs, see ui/app/types/*.ts's own header comments for the same reason)
// so masking can be applied where it actually matters: at the API boundary, before a
// row ever leaves the server.
//
// One deliberate, disclosed exception (user-confirmed): the Overview "Cost by User"
// chart's click-through into Query Inventory (a real, intended feature, not a backdoor)
// needs an exact real email to filter by — `overviewCostByUser.function.ts` and
// `inventoryEnriched.function.ts`'s existing user-exact-match fast path are the only
// two functions in this app that still pass a real, unmasked email, and only between
// each other for that one purpose. Every other function that ever touched a real email
// masks it here before returning.
export function maskEmail(email: string): string {
  const at = email.indexOf("@");
  if (at < 0) return email;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const firstToken = local.split(".")[0] || local;
  const domainParts = domain.split(".");
  const domainSuffix = domainParts.length > 1 ? domainParts.slice(-2).join(".") : domain;
  return `${firstToken}.***@***.${domainSuffix}`;
}
