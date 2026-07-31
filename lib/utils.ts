import { clsx, type ClassValue } from 'clsx';
import { differenceInCalendarDays, parseISO } from 'date-fns';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Whole days between today and a DATE column, negative once it is past.
 * @param endDate - A YYYY-MM-DD value, or null when no deadline is set
 * @returns Day count, or null when there is no deadline
 */
export function daysUntilDeadline(endDate: string | null): number | null {
  if (!endDate) return null;
  // parseISO reads a DATE column as local midnight; new Date() would treat it as UTC and drift a day
  return differenceInCalendarDays(parseISO(endDate), new Date());
}

/**
 * Format a Date as YYYY-MM-DD in local timezone.
 * Avoids the UTC off-by-one bug caused by toISOString().
 */
export function formatLocalDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// Error handling utilities for catch blocks with unknown type
export interface AppError {
  message: string;
  name?: string;
  status?: number;
  stack?: string;
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === 'string') {
    return error;
  }
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message: unknown }).message);
  }
  return 'An unknown error occurred';
}

export function getErrorDetails(error: unknown): AppError {
  if (error instanceof Error) {
    return {
      message: error.message,
      name: error.name,
      stack: error.stack,
    };
  }
  if (error && typeof error === 'object') {
    const err = error as Record<string, unknown>;
    return {
      message: typeof err.message === 'string' ? err.message : 'Unknown error',
      name: typeof err.name === 'string' ? err.name : undefined,
      status: typeof err.status === 'number' ? err.status : undefined,
      stack: typeof err.stack === 'string' ? err.stack : undefined,
    };
  }
  return { message: String(error) };
}
