'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { Loader2 } from 'lucide-react';
import * as React from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { requestPasswordResetAction } from '@/server/actions/auth';
import { isControlFlow } from '@/lib/control-flow';

import { requestPasswordResetSchema, type RequestPasswordResetInput } from '@stockpilot/core';

const NO_ANSWER_COPY = 'Could not reach the server. Try again.';

export function ResetForm() {
  const [submitted, setSubmitted] = React.useState(false);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<RequestPasswordResetInput>({
    resolver: zodResolver(requestPasswordResetSchema),
    mode: 'onBlur',
    reValidateMode: 'onChange',
    defaultValues: { email: '' },
  });

  const onSubmit = handleSubmit(async (values) => {
    try {
      await requestPasswordResetAction(values);
    } catch (e) {
      // The request itself failed, so no link was asked for: say so instead of
      // leaving the form looking as if nothing happened. A redirect means the
      // router is already on its way.
      if (isControlFlow(e)) return;
      toast.error(NO_ANSWER_COPY);
      return;
    }
    setSubmitted(true);
    toast.success('Reset link sent. Check your inbox.');
  });

  if (submitted) {
    return (
      <p className="bg-sunk text-ink-2 rounded-md px-3 py-3 text-center text-[13.5px]">
        Check your inbox for a password reset link.
      </p>
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate>
      <div className="space-y-2">
        <Label htmlFor="email">Email</Label>
        <Input
          id="email"
          type="email"
          autoComplete="email"
          className="sm:h-10"
          {...register('email')}
          aria-invalid={!!errors.email}
        />
        {errors.email && <p className="text-destructive text-xs">{errors.email.message}</p>}
      </div>
      <Button
        type="submit"
        className="h-11 w-full text-[14px]"
        variant="gradient"
        size="lg"
        disabled={isSubmitting}
      >
        {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Send reset link'}
      </Button>
    </form>
  );
}
