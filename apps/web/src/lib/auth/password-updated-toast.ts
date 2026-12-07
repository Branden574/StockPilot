import { toast } from 'sonner';

/**
 * "Password updated." for the Settings Change password form and the reset
 * page. A new password cancels a pending email change (docket S121 N2,
 * cancelEmailChangeAfterPasswordSet); when the action says one was, the
 * confirmation says so on a line under it.
 */
export const PASSWORD_UPDATED = 'Password updated.';

export const PENDING_EMAIL_CHANGE_CANCELLED = 'Your pending email change was cancelled.';

/** The confirmation after a new password is set. */
export function showPasswordUpdatedToast(emailChangeCancelled: boolean | undefined): void {
  if (emailChangeCancelled) {
    toast.success(PASSWORD_UPDATED, { description: PENDING_EMAIL_CHANGE_CANCELLED });
  } else {
    toast.success(PASSWORD_UPDATED);
  }
}
