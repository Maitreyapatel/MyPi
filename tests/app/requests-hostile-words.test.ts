// 0.35 (STEP3 A9, A13): whatever a request says, in the goal of a plan it is words (see requests-hostile.test.ts).
import { HOSTILE, isWords } from '../helpers/hostile.js';
import { describe } from 'vitest';

describe('whatever a request says, only what Ben approved runs', () => {
  HOSTILE.slice(3).forEach(isWords);
});
