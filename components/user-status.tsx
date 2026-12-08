import type { ManagedUser } from "@/lib/manage-users";
import { StatusBadge } from "@/components/status-badge";

/**
 * A user's one status pill on Manage Users, and the "Never signed in" line
 * under it.
 *
 * Deactivated is grey rather than red: it is an inert state, not a danger, and
 * red would read as "something is wrong with this account" on every row an
 * admin has deliberately switched off.
 *
 * "Never signed in" is profiles.must_change_password, the flag the old "temp
 * password" pill showed: set when an account is created (and again when an
 * admin resets the password), cleared when the user chooses their own password
 * at sign-in. The title says so, because after a reset it means "has not signed
 * in since".
 */
export function UserStatus({ user }: { user: ManagedUser }) {
  return (
    <div className="flex flex-col items-start gap-1">
      <StatusBadge intent={user.is_active ? "success" : "neutral"}>
        {user.is_active ? "Active" : "Deactivated"}
      </StatusBadge>
      {user.must_change_password && (
        <span
          className="text-sm text-muted-foreground"
          title="Still on the temporary password from account creation or an admin reset"
        >
          Never signed in
        </span>
      )}
    </div>
  );
}
