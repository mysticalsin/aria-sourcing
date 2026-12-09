import { z } from "zod";

// Runs before the app becomes interactive (Next.js instrumentation-client).
// Zod 4 compiles object schemas with `new Function` when it may; under the
// page CSP (no 'unsafe-eval', src/lib/csp.ts) its probe is refused and
// reported as a violation. Validate without code generation in the browser.
z.config({ jitless: true });
