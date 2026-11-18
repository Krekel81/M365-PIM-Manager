import { describe, expect, it } from 'vitest';
import { isActivation } from '../src/lib/api/graph';

describe('isActivation', () => {
  it('accepts the directory role and the PIM for Groups spelling', () => {
    expect(isActivation('Activated')).toBe(true);
    expect(isActivation('activated')).toBe(true);
  });

  it('treats other assignment types as outside PIM activation', () => {
    expect(isActivation('Assigned')).toBe(false);
    expect(isActivation('assigned')).toBe(false);
    expect(isActivation(undefined)).toBe(false);
  });
});
