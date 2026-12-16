# Day 5: Evaluator-Optimizer Loop — Self-Refining QA Test Case Generator

**Date Completed:** Day 5 of 21  
**Stack:** Node.js, TypeScript (`tsx`), `openai` SDK, `zod`, Groq API (`openai/gpt-oss-120b`)  
**Code File:** `src/day5.ts`

---

## 1. Big Picture: Why the Evaluator-Optimizer Pattern Matters for Agents

In Day 3 we chained sequential steps, and in Day 4 we routed tickets and ran independent analyses concurrently with `Promise.all`. In Day 5, we implement the **Evaluator-Optimizer (Self-Refining) Loop** inside a **Self-Refining QA Test Case Generator**:

1. **Generator (`generator`):** Produces a structured `testSuite` from a feature/endpoint specification. On iteration 1, it starts fresh (`priorDraft = null`, `feedback = null`). On iterations 2+, it receives the previous draft plus the evaluator's critique and produces an improved draft.
2. **Evaluator (`evaluator`):** Grades the current `testSuite` against the original specification (`ticket`) and strict QA coverage criteria, returning a numerical `score` (1–10), a `passed` boolean, `missingEdgeCases`, and `actionableFeedback`.
3. **Bounded Loop (`MAX_ITERATIONS = 3`):** Repeats `generate → evaluate` until the suite meets the quality bar (`currentEval.passed && currentEval.score >= 8`) or the iteration budget is exhausted.

**Why no `Promise.all` here?** Unlike Day 4's independent branches, every step in a refinement loop depends on the previous step's output: `evaluator` cannot grade a draft until `generator` creates it, and iteration `n + 1` of `generator` cannot refine what iteration `n` hasn't evaluated yet.

---

## 2. Core Concepts Explained in Depth

### A. Explicit Categorization & Grading Schemas (`testSuiteSchema` & `evaluationSchema`)
Using Zod enums and typed evaluation fields forces both LLM roles to produce machine-verifiable structures:
```ts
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
});

const evaluationSchema = z.object({
    score: z.number().min(1).max(10),
    passed: z.boolean(),
    missingEdgeCases: z.array(z.string()),
    actionableFeedback: z.string()
});
```
* `z.enum([...])` prevents vague or invented categories and guarantees every test case is explicitly tagged across the five QA dimensions.
* `evaluationSchema` separates **quantitative gating** (`score`, `passed`) from **qualitative guidance** (`missingEdgeCases`, `actionableFeedback`) used by the next generator pass.

### B. Keeping `runStructured<T>` Generic and Decoupled
Just like in Day 4, `runStructured<T>` should only handle the LLM call, `zodResponseFormat`, empty-content guard, `JSON.parse`, and `schema.parse`:
```ts
async function runStructured<T>(
    schema: z.ZodType<T>,
    schemaName: string,
    sysPrompt: string,
    userPrompt: string
): Promise<T> {
    const response = await client.chat.completions.create({
        model: "openai/gpt-oss-120b",
        response_format: zodResponseFormat(schema, schemaName),
        messages: [
            { role: "system", content: sysPrompt },
            { role: "user", content: userPrompt }
        ]
    });
    const rawResponse = response.choices[0]?.message.content;
    if (!rawResponse) {
        throw new Error(`No response received from ${schemaName}`);
    }
    return schema.parse(JSON.parse(rawResponse));
}
```
* **Why `userPrompt: string` matters:** Initially coupling `runStructured` to `(ticket, priorDraft, feedback)` broke reusability for `evaluator`, which takes `(ticket, draft)` and has no `feedback`. Building the prompt string inside `generator` and `evaluator` keeps `runStructured` cleanly reusable across any number of LLM roles.

### C. Stateful Prompt Construction in `generator` vs. Fresh Grading in `evaluator`
* **Generator (`generator`):** Uses a ternary on `priorDraft && feedback` to inject both the serialized previous draft and the evaluator's targeted feedback into the `user` message:
  ```ts
  const userPrompt = priorDraft && feedback
      ? `Requirement:\n${ticket}\n\nPrevious Draft:\n${JSON.stringify(priorDraft)}\n\nMissing Edge Cases:\n${JSON.stringify(feedback.missingEdgeCases)}\n\nActionable Feedback:\n${feedback.actionableFeedback}`
      : `Requirement:\n${ticket}`;
  ```
* **Evaluator (`evaluator`):** Always receives **both** the original `ticket` and the `draft` (`Requirement` + `Draft`), without its own previous evaluation, so every iteration is graded objectively against the specification rather than anchored to an old score.

### D. Bounded Refinement Loop, Observability & Early Exit
```ts
let currentTestSuite: testSuite | null = null;
let currentEval: evaluation | null = null;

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
* **State outside the loop:** `currentTestSuite` and `currentEval` are declared *outside* the `for` loop so each iteration carries forward the previous iteration's output—and so the final suite remains accessible after the loop exits.
* **Bounded cost & latency:** `MAX_ITERATIONS = 3` guarantees the loop cannot spin forever if an evaluator stays picky, while `break` saves unnecessary LLM calls as soon as `passed && score >= 8` is met.
* **Fallback behavior:** If iteration 3 still doesn't pass, `main()` prints `BEST LATEST TEST SUITE (MAX ITERATIONS REACHED)` instead of discarding the work.

### E. Prompt-Schema Alignment & Token Budgeting
Running the loop against Groq (`openai/gpt-oss-120b`, `8000` TPM `on_demand` limit) surfaced two important production considerations:
1. **Exact prompt-to-schema wording:** `generatorSystemPrompt` must use the exact enum spelling (`"auth/permission"`, not `"auth/permissions"`), otherwise the model can emit a non-matching enum value and trigger a `400 Failed to validate JSON` error.
2. **Compact serialization & bounded output size:** Using compact `JSON.stringify(draft)` (instead of pretty-printed `JSON.stringify(draft, null, 2)`) and instructing the generator to keep suites focused (10–16 cases, under 18 total, merging overlapping cases) prevents prompt bloat across iterations, avoiding both `429` TPM rate limits and `400 Failed to generate JSON` output truncation.

---

## 3. Common Gotchas & Lessons Learned Today

1. **Calling `JSON.stringify(rawResponse)` instead of `JSON.parse(rawResponse)`:** `rawResponse` from the API is already a JSON string; calling `JSON.stringify` double-encodes it into a string literal, causing `schema.parse` to always fail.
2. **Resetting state inside the loop:** Declaring `let testSuite` inside the `for` loop or calling `generator(prompt, null, null)` on every iteration discards prior work and turns the loop into independent retries instead of iterative refinement.
3. **Omitting the original requirement in `evaluator`:** Evaluating a `draft` without passing `ticket` leaves the evaluator unable to verify requirement-specific rules (e.g., single-use per user, expiry, minimum order value).
4. **Contradictory prompt instructions:** Asking for a strict cap (e.g., `"8-12 test cases"`) while simultaneously demanding `"adding every missing edge case and preserving all existing tests"` creates conflicting constraints; instructing the model to merge/replace weak cases keeps the suite cohesive and within token limits.
5. **Unbounded growth across iterations:** Passing pretty-printed drafts that double in size each round quickly hits rate-limit TPM caps (`429`) and JSON generation limits (`400`).

---

## 4. Working Implementation (`src/day5.ts`)

```ts
import OpenAI from "openai";
import z from "zod";
import dotenv from "dotenv";
import { zodResponseFormat } from "openai/helpers/zod.mjs";

dotenv.config({ override: true });

const client = new OpenAI({
    baseURL: process.env.BASE_URL || "https://api.groq.com/openai/v1",
    apiKey: process.env.GROQ_API_KEY
});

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

const generatorSystemPrompt =
    "You are a senior QA engineer designing a thorough, realistic test suite for a feature or API endpoint specification. Generate concise, high-signal test cases (keep each field to 1-2 short sentences and aim for 10-16 total cases) with concrete preconditions, exact input payloads or parameters, and verifiable expected results across all relevant categories: happy path, boundary values, auth/permission, malformed input, and concurrency/idempotency. When a prior draft and evaluator feedback (missingEdgeCases and actionableFeedback) are provided, refine the suite by fixing weaknesses, adding missing edge cases, and merging or replacing weak/overlapping tests so the suite stays focused and under 18 test cases with unique sequential IDs.";

const evaluatorSystemPrompt =
    "You are a strict principal QA reviewer auditing a generated test suite against the original feature or endpoint specification. Grade the suite on: (1) happy path coverage, (2) boundary inputs and limits, (3) invalid or malformed payloads, (4) authentication, authorization, and error states, (5) concurrency/idempotency where applicable, and (6) realism and specificity (concrete inputs and verifiable expected outcomes rather than generic placeholders). Focus on gaps directly implied by the specification rather than unrelated infrastructure features. Assign a strict integer score from 1 to 10, set passed to true when core coverage and specificity meet production QA standards (8 or higher with no critical gaps), list any missing critical edge cases in missingEdgeCases, and give concise, actionableFeedback for improving the next draft.";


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

async function main() {
    if (!process.env.GROQ_API_KEY) {
        throw new Error("GROQ_API_KEY is missing in environment");
    }

    const prompt = process.argv.slice(2).join(" ").trim() || "POST /api/v1/coupons/redeem - applies a discount code to a cart, enforces single-use per user, expiry dates, minimum order value, and concurrent redemption safety";
    const MAX_ITERATIONS = 3;
    const startTime = performance.now();

    let currentTestSuite: testSuite | null = null;
    let currentEval: evaluation | null = null;

    console.log("\n========================================");
    console.log("   SELF-REFINING QA TEST GENERATOR");
    console.log("========================================");
    console.log(`Requirement: ${prompt}`);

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

    const totalMs = (performance.now() - startTime).toFixed(0);
    const statusLabel = currentEval?.passed && currentEval.score >= 8
        ? "FINAL APPROVED TEST SUITE"
        : "BEST LATEST TEST SUITE (MAX ITERATIONS REACHED)";

    console.log("\n========================================");
    console.log(`   ${statusLabel}`);
    console.log("========================================");

    if (currentTestSuite) {
        for (const tc of currentTestSuite.testCases) {
            console.log(`\n#${tc.id} [${tc.edgeCaseCategory}] ${tc.scenario}`);
            console.log(`  Preconditions/Input: ${tc.preConditionsAndInput}`);
            console.log(`  Expected Result:     ${tc.expectedResult}`);
        }
    }

    console.log(`\nTotal Elapsed Time: ${totalMs}ms`);
    console.log("========================================\n");
}

try {
    await main();
} catch (error) {
    console.error(`Pipeline failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
}
```

---

## 5. How Day 5 Connects to Day 6 (Tool Use & Agents)

So far, all of our workflows (Days 1–5) have used fixed control flow written in TypeScript (`chain`, `route + Promise.all`, `evaluator-optimizer loop`). Next, we move toward **Tool / Function Calling**, where the model itself decides *when* to invoke external functions (reading files, querying APIs, running checks) and feeds real tool results back into its reasoning loop.

---

## 6. Quick Self-Check Questions for Revision
1. Why is `currentTestSuite` and `currentEval` declared *outside* the `for` loop in `main()`, rather than inside?
2. Why does `runStructured<T>` take `userPrompt: string` instead of `(ticket, priorDraft, feedback)`?
3. Why should `evaluator` always receive the original `ticket` alongside `draft`, and why don't we pass `previousFeedback` to it?
4. What two risks happen if a self-refining loop keeps appending pretty-printed JSON objects across iterations without a size cap or `MAX_ITERATIONS` bound?
