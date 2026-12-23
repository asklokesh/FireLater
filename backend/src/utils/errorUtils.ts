const MAX_SAFE_MESSAGE_LENGTH = 200;

export const getSafeErrorMessage = (error: any, defaultMsg = 'An error occurred'): string => {
  if (error instanceof Error) {
    // Allow specific validation errors to pass through, limited to the first
    // line and 200 characters so SQL statements or stack traces never leak.
    const firstLine = error.message.split(/\r\n|[\r\n\u2028\u2029]/, 1)[0].slice(0, MAX_SAFE_MESSAGE_LENGTH);
    if (firstLine.includes('Invalid') || firstLine.includes('required')) {
      return firstLine;
    }
  }
  return defaultMsg;
};
