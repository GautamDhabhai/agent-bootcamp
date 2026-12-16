# Agentic AI -- Day 5 Revision Notes

## Evaluator-Optimizer Loop, Feedback Forwarding, and Bounded Refinement

These notes summarize the code walkthrough of `src/day5.ts` and the
questions and fixes discussed in this chat.

------------------------------------------------------------------------

## 1. Imports and environment setup

``` typescript
import OpenAI from "openai";
import z from "zod";
import dotenv from "dotenv";
import { zodResponseFormat } from "openai/helpers/zod.mjs";

dotenv.config({ override: true });
```

  -----------------------------------------------------------------------
  Import                              What it does
  ----------------------------------- -----------------------------------
  `OpenAI`                            The OpenAI SDK class used to
                                      communicate with Groq's API.

  `z`                                 The Zod library, used to define
                                      schemas and validate LLM JSON at
                                      runtime.

  `dotenv`                            Loads `.env` values (`override:
                                      true` ensures `.env` overrides any
                                      stale shell variables).

  `zodResponseFormat`                 Converts a Zod schema into a
                                      structured output format that the
                                      model enforces.
  -----------------------------------------------------------------------

------------------------------------------------------------------------

## 2. Creating the LLM client

``` typescript
const client = new OpenAI({
    baseURL: process.env.BASE_URL || "https://api.groq.com/openai/v1",
    apiKey: process.env.GROQ_API_KEY
});
```

This creates an OpenAI SDK client configured to talk to **Groq's API**
(`openai/gpt-oss-120b`) using `process.env.BASE_URL` (with Groq as the
fallback) and `process.env.GROQ_API_KEY`.

------------------------------------------------------------------------

## 3. Schemas & inferred TypeScript types

``` typescript
const testSuiteSchema = z.object({
    testCases: z.array(z.object({
        id: z.number(),
        scenario: z.string().describe("Detailed test case scenario"),
        preConditionsAndInput: z.string().describe("Explain the preconditions and input required to execute test case"),
        expectedResult: z.string().describe("The expected outcome of the test"),
        edgeCaseCategory: z.enum([
            "boundary values", "auth/permission",
            "malformed input", "concurrency/idempotency", "happy path"
        ])
    }))
})

type testSuite = z.infer<typeof testSuiteSchema>;

const evaluationSchema = z.object({
    score: z.number().min(1).max(10),
    passed: z.boolean(),
    missingEdgeCases: z.array(z.string()),
    actionableFeedback: z.string()
})

type evaluation = z.infer<typeof evaluationSchema>
```

### Why these two schemas work together

-   **`testSuiteSchema`:** Uses `z.enum([...])` on `edgeCaseCategory` so
    every generated test case is explicitly tagged (`"boundary values"`,
    `"auth/permission"`, `"malformed input"`,
    `"concurrency/idempotency"`, or `"happy path"`).
-   **`evaluationSchema`:** Separates **loop control** (`score`,
    `passed`) from **refinement instructions** (`missingEdgeCases`,
    `actionableFeedback`) passed back to the generator.
-   **Root object vs. wrapped array:** `evaluationSchema` puts `score`,
    `passed`, `missingEdgeCases`, and `actionableFeedback` directly on
    the root object (rather than inside a `testCases` array) because an
    evaluation grades the *entire suite* as one report.

------------------------------------------------------------------------

## 4. System prompts & prompt-schema alignment

`src/day5.ts` defines two distinct personas:

-   **`generatorSystemPrompt`:** Instructs the LLM to act as a senior QA
    engineer producing concrete, high-signal test cases (10–16 cases,
    under 18 total) with specific preconditions, inputs, and verifiable
    expected results—and when a prior draft and evaluator feedback are
    provided, to refine and merge weak/overlapping cases without
    duplicating IDs.
-   **`evaluatorSystemPrompt`:** Instructs the LLM to act as a strict
    principal QA reviewer auditing against 6 criteria (happy path,
    boundary inputs, malformed payloads, auth/error states,
    concurrency/idempotency, and realism/specificity), setting `passed`
    to `true` at score `>= 8` with no critical gaps.

### Key prompt lesson: match enum strings & bound suite size

-   **Exact enum wording:** Earlier, `generatorSystemPrompt` wrote
    `"auth/permissions"` (plural) while `testSuiteSchema` expected
    `"auth/permission"` (singular), which can cause Groq strict JSON
    validation (`400 Failed to validate JSON`) if the model copies the
    plural string.
-   **Token budget & JSON limits:** Guiding the generator to stay
    focused (10–16 cases, under 18 max, merging weak cases instead of
    endlessly appending) prevents drafts from ballooning past Groq's
    `8000` TPM `on_demand` limit (`429`) or overflowing JSON generation
    (`400 Failed to generate JSON`).

------------------------------------------------------------------------

## 5. Generic helper: `runStructured<T>()`

``` typescript
async function runStructured<T>(
    schema: z.ZodType<T>,
    schemaName: string,
    sysPrompt: string,
    userPrompt: string,): Promise<T> {
    const response = await client.chat.completions.create({
        model: "openai/gpt-oss-120b",
        response_format: zodResponseFormat(schema, schemaName),
        messages: [
            { role: "system", content: sysPrompt },
            { role: "user", content: userPrompt }
        ]
    })
    const rawResponse = await response.choices[0]?.message.content;
    if (!rawResponse) {
        throw new Error(`No response received from ${schemaName}`);
    }
    return schema.parse(JSON.parse(rawResponse));
}
```

### Design lessons from building `runStructured<T>`

-   **Keep `runStructured` decoupled from domain inputs:** Earlier,
    `runStructured` accepted `(ticket, priorDraft, feedback)` and built
    the user prompt inside itself. That broke reusability for
    `evaluator`, which takes `(ticket, draft)` and has no `feedback`.
    Passing a plain `userPrompt: string` lets both `generator` and
    `evaluator` share the same helper cleanly.
-   **`JSON.parse` vs. `JSON.stringify`:** `rawResponse` is already a
    JSON string from the API. Calling `JSON.stringify(rawResponse)`
    double-encodes it into a string literal, causing `schema.parse(...)`
    to always fail; it must be `schema.parse(JSON.parse(rawResponse))`.
-   **Null guard:** Checking `if (!rawResponse)` before `JSON.parse`
    avoids crashing with a cryptic `SyntaxError` and names `schemaName`
    in the error message.

------------------------------------------------------------------------

## 6. `generator` and `evaluator` functions

``` typescript
async function generator(
    ticket: string,
    priorDraft: testSuite | null,
    feedback: evaluation | null): Promise<testSuite> {
    const userPrompt = priorDraft && feedback
        ? `Requirement:\n${ticket}\n\nPrevious Draft:\n${JSON.stringify(priorDraft)}\n\nMissing Edge Cases:\n${JSON.stringify(feedback.missingEdgeCases)}\n\nActionable Feedback:\n${feedback.actionableFeedback}`
        : `Requirement:\n${ticket}`;
    let testSuite = await runStructured(testSuiteSchema, "test_suite", generatorSystemPrompt, userPrompt);
    return testSuite;
}

async function evaluator(
    ticket: string,
    draft: testSuite
): Promise<evaluation> {
    const userPrompt = `Requirement:\n${ticket}\n\nDraft:\n${JSON.stringify(draft)}`;
    let evaluationResult = await runStructured(evaluationSchema, "evaluation", evaluatorSystemPrompt, userPrompt);
    return evaluationResult;
}
```

### How state flows through the `user` message

-   **System prompt stays fixed; dynamic state goes in `userPrompt`:**
    On iteration 1, `priorDraft` and `feedback` are both `null`, so
    `generator` receives only `Requirement:\n${ticket}`. On iterations
    2+, `priorDraft && feedback` is truthy, so `generator` receives the
    serialized `priorDraft` alongside `feedback.missingEdgeCases` and
    `feedback.actionableFeedback`.
-   **Compact `JSON.stringify(...)`:** Using `JSON.stringify(priorDraft)`
    without `null, 2` indentation avoids wasting hundreds of whitespace
    tokens on every refinement pass.
-   **Why `evaluator` always receives `ticket`:** Grading a test suite
    without the original specification makes it impossible to check
    domain-specific rules (expiry, minimum order value, single-use
    constraints). `evaluator` also does not take `previousFeedback`, so
    each round is graded objectively without anchoring on prior scores.

------------------------------------------------------------------------

## 7. Bounded refinement loop inside `main()`

``` typescript
if (!process.env.GROQ_API_KEY) {
    throw new Error("GROQ_API_KEY is missing in environment");
}

const prompt = process.argv.slice(2).join(" ").trim() || "POST /api/v1/coupons/redeem - applies a discount code to a cart, enforces single-use per user, expiry dates, minimum order value, and concurrent redemption safety";
const MAX_ITERATIONS = 3;
const startTime = performance.now();

let currentTestSuite: testSuite | null = null;
let currentEval: evaluation | null = null;
```

``` typescript
for (let attempts = 1; attempts <= MAX_ITERATIONS; attempts++) {
    currentTestSuite = await generator(prompt, currentTestSuite, currentEval);
    currentEval = await evaluator(prompt, currentTestSuite);

    console.log(`\n[Iteration ${attempts}/${MAX_ITERATIONS}]`);
    console.log(`  Score:  ${currentEval.score}/10`);
    console.log(`  Passed: ${currentEval.passed}`);
    console.log(`  Missing Edge Cases: ${currentEval.missingEdgeCases.length ? currentEval.missingEdgeCases.join(" | ") : "None"}`);
    console.log(`  Actionable Feedback: ${currentEval.actionableFeedback}`);

    if (currentEval.passed && currentEval.score >= 8) {
        console.log(`\nApproved on iteration ${attempts}!`);
        break;
    }
}
```

### Key loop mechanics

1.  **Variables declared outside the loop:** `currentTestSuite` and
    `currentEval` live *outside* the `for` loop so:
    -   Iteration 1 passes `(prompt, null, null)` to `generator`.
    -   Iterations 2 and 3 pass the previous `(currentTestSuite, currentEval)` forward instead of resetting from scratch.
    -   The final suite remains accessible after the loop ends.
2.  **One generate + one evaluate per iteration:** Putting a second
    `generator` + `evaluator` inside an `else` block doubles LLM calls
    per iteration and skips the `break` check. One cycle per iteration
    keeps the flow clean and predictable.
3.  **Observability per iteration:** Logging the iteration number,
    `score`, `passed`, `missingEdgeCases`, and `actionableFeedback`
    lets you watch the draft converge (e.g., `7/10` → `8/10`).
4.  **Early exit (`break`):** Stops immediately once
    `currentEval.passed && currentEval.score >= 8` so you don't pay for
    unnecessary extra iterations.

------------------------------------------------------------------------

## 8. Final output & latency tracking (`performance.now()`)

``` typescript
const totalMs = (performance.now() - startTime).toFixed(0);
const statusLabel = currentEval?.passed && currentEval.score >= 8
    ? "FINAL APPROVED TEST SUITE"
    : "BEST LATEST TEST SUITE (MAX ITERATIONS REACHED)";
```

``` typescript
if (currentTestSuite) {
    for (const tc of currentTestSuite.testCases) {
        console.log(`\n#${tc.id} [${tc.edgeCaseCategory}] ${tc.scenario}`);
        console.log(`  Preconditions/Input: ${tc.preConditionsAndInput}`);
        console.log(`  Expected Result:     ${tc.expectedResult}`);
    }
}

console.log(`\nTotal Elapsed Time: ${totalMs}ms`);
```

-   **Graceful fallback label:** Whether the loop passed early or hit
    `MAX_ITERATIONS`, the user still receives the latest refined test
    suite clearly labeled with its approval status.
-   **Total elapsed time:** Subtracting `startTime` from
    `performance.now()` after the loop finishes captures the total
    runtime across all refinement rounds in milliseconds.

------------------------------------------------------------------------

## 9. Top-level error handling (`try / catch`)

``` typescript
try {
    await main();
} catch (error) {
    console.error(`Pipeline failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
}
```

Any missing `GROQ_API_KEY`, rate limit (`429`), malformed JSON (`400`),
`ZodError`, or network error bubbles up here, prints a clean message via
`instanceof Error`, and sets `process.exitCode = 1` so the process exits
with a failure status.

------------------------------------------------------------------------

## 10. Day 4 (`Promise.all`) vs. Day 5 (Sequential Refinement Loop)

  -----------------------------------------------------------------------
  Day 4: Parallel (`Promise.all`)     Day 5: Evaluator-Optimizer Loop
  ----------------------------------- -----------------------------------
  Tasks are **independent**           Each step **depends on** the
  (sentiment, urgency, route          previous step (`draft → eval →
  details).                           refined draft`).

  Runs concurrently; total time ≈     Runs sequentially; total time = sum
  `max(t1, t2, t3)`.                  of iterations until `break`.

  Single pass per ticket.             Iterative (`1..MAX_ITERATIONS`)
                                      with quality-gated early exit.
  -----------------------------------------------------------------------

------------------------------------------------------------------------

## 11. Key terms -- quick revision

  -----------------------------------------------------------------------
  Term                                One-line meaning
  ----------------------------------- -----------------------------------
  Evaluator-Optimizer Loop            A pattern where one LLM call
                                      generates output and another grades
                                      it, feeding critiques back into
                                      subsequent drafts.

  `MAX_ITERATIONS`                    A hard upper bound on refinement
                                      rounds to prevent infinite loops
                                      and runaway API costs.

  Early exit (`break`)                Stopping the refinement loop as
                                      soon as `passed && score >= 8` is
                                      satisfied.

  Feedback forwarding                 Serializing `priorDraft`,
                                      `missingEdgeCases`, and
                                      `actionableFeedback` into the next
                                      generator `userPrompt`.

  `z.enum([...])`                     Restricts a string field to a fixed
                                      set of allowed categories at both
                                      compile time and runtime.

  `JSON.parse` vs. `JSON.stringify`   `JSON.parse` turns a raw JSON
                                      string into an object for Zod;
                                      `JSON.stringify` serializes an
                                      object into text for the LLM
                                      prompt.

  TPM rate limit (`429`)              Tokens-per-minute quota enforced by
                                      the API provider (e.g., `8000` TPM
                                      on Groq `on_demand`), controlled by
                                      keeping drafts compact.

  `performance.now()`                 Returns a millisecond timestamp used
                                      to compute total elapsed runtime.
  -----------------------------------------------------------------------

------------------------------------------------------------------------

## 12. The overall flow

1.  Load `.env` and initialize the Groq-backed OpenAI client.
2.  Define `testSuiteSchema` (with `edgeCaseCategory` enum) and
    `evaluationSchema` (`score`, `passed`, `missingEdgeCases`,
    `actionableFeedback`), plus matching system prompts.
3.  Build generic `runStructured<T>` and thin wrappers `generator` (builds
    initial or refinement prompt) and `evaluator` (grades `draft`
    against `ticket`).
4.  Verify `GROQ_API_KEY` exists, read the specification from CLI args
    (or fall back to the default coupon-redemption endpoint), and start
    `performance.now()`.
5.  Loop from `1` to `MAX_ITERATIONS` (`3`): call `generator`, call
    `evaluator`, log iteration metrics, and `break` early if
    `currentEval.passed && currentEval.score >= 8`.
6.  Print the final approved (or best latest) test suite cleanly along
    with total elapsed time in milliseconds.
7.  Wrap `main()` in top-level `try / catch` using `instanceof Error`
    and `process.exitCode = 1`.

**Core takeaway:** An **Evaluator-Optimizer loop** turns single-shot LLM
generation into a measurable, self-correcting pipeline—keep loop state
outside the `for` block, forward concise drafts and structured feedback,
align prompt wording with your Zod enums, and always enforce a
`MAX_ITERATIONS` ceiling.
