import crypto from 'node:crypto';
import { expect } from 'vitest';
import { AppError } from '@/lib/errors';
import { createUserWithProfile } from '@/lib/service';

export interface TestUserOptions {
  diet: string;
  allergens?: string[];
  city?: string;
  budget?: number;
}

/** Creates a brand-new eval user with its own empty cart. */
export async function makeUser(opts: TestUserOptions): Promise<{ userId: string; email: string }> {
  const unique = crypto.randomUUID().slice(0, 12);
  const email = `test+${unique}@eval.twiggygenie.local`;
  const { user } = await createUserWithProfile({
    email,
    password: 'TestPass#2026',
    name: `Test ${opts.city ?? 'Pune'}`,
    diet: opts.diet,
    allergens: opts.allergens ?? [],
    city: opts.city ?? 'Pune',
    budget: opts.budget ?? 800,
  });
  return { userId: user.id, email };
}

/** Runs fn and asserts it throws an AppError with the given contract error code. */
export async function expectAppError(fn: () => Promise<unknown>, code: string): Promise<AppError> {
  try {
    await fn();
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe(code);
    return err as AppError;
  }
  throw new Error(`Expected AppError ${code}, but the call succeeded.`);
}
