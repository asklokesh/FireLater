import { describe, it, expect } from 'vitest';
import { parsePagination, getOffset } from '../../src/utils/pagination.js';

describe('pagination accepts whole numbers only', () => {
  it('rejects a fractional page', () => {
    expect(() => parsePagination({ page: '1.5' })).toThrow();
  });
  it('rejects a fractional per_page', () => {
    expect(() => parsePagination({ per_page: '2.5' })).toThrow();
  });
  it('still accepts whole numbers', () => {
    expect(getOffset(parsePagination({ page: '3', per_page: '10' }))).toBe(20);
  });
});
