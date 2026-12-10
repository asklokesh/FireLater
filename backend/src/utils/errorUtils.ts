const MAX_MESSAGE_LENGTH = 200;

export const getSafeErrorMessage = (error: any, defaultMsg = 'An error occurred'): string => {
  if (error instanceof Error) {
    // Allow specific validation errors to pass through
    if (error.message.includes('Invalid') || error.message.includes('required')) {
      // Later lines can carry SQL or stack traces, so only the first one is returned
      const firstLine = error.message.split(/[\r\n\u2028\u2029]/, 1)[0];
      return firstLine.slice(0, MAX_MESSAGE_LENGTH) || defaultMsg;
    }
  }
  return defaultMsg;
};
