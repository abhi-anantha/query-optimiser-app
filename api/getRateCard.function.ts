import { resolveAdminContext } from "./adminAccess";
import { resolveRateCardForCaller } from "./rateCard";

// Every user gets the same resolved rates (U20). R2: admins additionally get the connection
// identifiers (`connection`) and `api.fetchedBy`; for everyone else `connection` is absent
// and `api.fetchedBy` is null. The admin check is server-side, by user ID, fail closed.
export default async function () {
  // R3 speed check: the rate card is read while the admin check runs (fail closed: any error
  // in the check means not admin).
  const isAdmin = resolveAdminContext().then(
    (context) => context.isAdmin,
    () => false
  );
  return resolveRateCardForCaller(isAdmin);
}
