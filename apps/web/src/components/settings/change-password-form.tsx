'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { Loader2 } from 'lucide-react';
import * as React from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { PasswordInput } from '@/components/ui/password-input';
import { showPasswordUpdatedToast } from '@/lib/auth/password-updated-toast';
import { isControlFlow } from '@/lib/control-flow';
import { requestUnconfirmedMessage } from '@/lib/request-failure';
import { changePasswordAction } from '@/server/actions/auth';

import { changePasswordSchema, type ChangePasswordInput } from '@stockpilot/core';

export function ChangePasswordForm() {
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<ChangePasswordInput>({
    resolver: zodResolver(changePasswordSchema),
    mode: 'onBlur',
    reValidateMode: 'onChange',
    defaultValues: { currentPassword: '', newPassword: '', confirmPassword: '' },
  });

  const onSubmit = handleSubmit(async (values) => {
    let res: Awaited<ReturnType<typeof changePasswordAction>>;
    try {
      res = await changePasswordAction(values);
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, so the password may have been changed. The form
      // does not say which password the account holds now: the person is
      // told to find out before sending it again. The form library ends its
      // own submitting state.
      toast.error(
        requestUnconfirmedMessage(e, 'your password was changed', 'which password signs you in'),
      );
      return;
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    showPasswordUpdatedToast(res.data.emailChangeCancelled);
    reset({ currentPassword: '', newPassword: '', confirmPassword: '' });
  });

  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate>
      <div className="space-y-2">
        <Label htmlFor="currentPassword">Current password</Label>
        <PasswordInput
          id="currentPassword"
          autoComplete="current-password"
          {...register('currentPassword')}
          aria-invalid={!!errors.currentPassword}
        />
        {errors.currentPassword && (
          <p className="text-destructive text-[12.5px]">{errors.currentPassword.message}</p>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="newPassword">New password</Label>
        <PasswordInput
          id="newPassword"
          autoComplete="new-password"
          {...register('newPassword')}
          aria-invalid={!!errors.newPassword}
        />
        {errors.newPassword && (
          <p className="text-destructive text-[12.5px]">{errors.newPassword.message}</p>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="confirmPassword">Confirm password</Label>
        <PasswordInput
          id="confirmPassword"
          autoComplete="new-password"
          {...register('confirmPassword')}
          aria-invalid={!!errors.confirmPassword}
        />
        {errors.confirmPassword && (
          <p className="text-destructive text-[12.5px]">{errors.confirmPassword.message}</p>
        )}
      </div>

      <Button type="submit" variant="gradient" disabled={isSubmitting}>
        {isSubmitting ? <Loader2 aria-hidden className="animate-spin" /> : null}
        Update password
      </Button>
    </form>
  );
}
