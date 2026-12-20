import { limitSafeMessage } from '../lib/errors.js';

export const getSafeErrorMessage = (error: any, defaultMsg = 'An error occurred'): string => {
  if (error instanceof Error) {
    // Allow specific validation errors to pass through (first line only, length-capped)
    if (error.message.includes('Invalid') || error.message.includes('required')) {
      return limitSafeMessage(error.message);
    }
  }
  return defaultMsg;
};