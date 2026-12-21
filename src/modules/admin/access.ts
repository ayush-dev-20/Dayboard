// Who may open the operator page (V3 feature 13 §5). An environment list, never a database role: there is no way to
// become an operator from inside the app, and removing an address from the list takes effect on the next request.

/** True when this account is on the list AND its email is verified. Case does not matter; the list is already lowercased. */
export function isOperator(
  user: { email: string; emailVerified: boolean },
  adminEmails: readonly string[],
): boolean {
  return user.emailVerified && adminEmails.includes(user.email.trim().toLowerCase());
}
