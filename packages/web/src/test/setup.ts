import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/react';

// A page behind a lazy route can take more than Testing Library's 1 s default to appear on a slow CI runner (a decision
// page did, at 1.1 to 1.4 s, on Windows). `findBy` and `waitFor` wait this long instead; a test still fails as soon as
// its own timeout or an assertion says so, and an absence is checked with `queryBy`, which never waits.
configure({ asyncUtilTimeout: 5_000 });
