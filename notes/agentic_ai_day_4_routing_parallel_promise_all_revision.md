# Agentic AI -- Day 4 Revision Notes

## Routing, Generic Helpers, and Parallel Execution with `Promise.all`

These notes summarize the code walkthrough of `src/day4.ts` and the
questions discussed in this chat.

------------------------------------------------------------------------

## 1. Imports and environment setup

``` typescript
import dotenv from "dotenv";
import z from "zod";
import OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";

dotenv.config({ override: true });
```

  -----------------------------------------------------------------------
  Import                              What it does
  ----------------------------------- -----------------------------------
  `dotenv`                            Loads `.env` values (`override:
                                      true` ensures `.env` overrides any
                                      stale shell variables).

  `z`                                 The Zod library, used to define
                                      schemas and validate LLM JSON at
                                      runtime.

  `OpenAI`                            The OpenAI SDK class used to
                                      communicate with Groq's API.

  `zodResponseFormat`                 Converts a Zod schema into a
                                      structured output format that the
                                      model can follow.
  -----------------------------------------------------------------------

*(Note: Line 5 in `src/day4.ts` has an unused
`import { run } from "node:test";` auto-import from the editor that can
be safely removed.)*

------------------------------------------------------------------------

## 2. Creating the LLM client

``` typescript
const client = new OpenAI({
    baseURL: process.env.BASE_URL || "https://api.groq.com/openai/v1",
    apiKey: process.env.GROQ_API_KEY,
})
```

This creates an OpenAI SDK client configured to talk to **Groq's API**
using `process.env.BASE_URL` (falling back to Groq's URL) and
`process.env.GROQ_API_KEY`.

------------------------------------------------------------------------

## 3. Generic helper: `runStructured<T>()`

Instead of repeating `client.chat.completions.create`,
`zodResponseFormat`, null checks, `JSON.parse`, and `schema.parse` for
all 7 schemas, `src/day4.ts` wraps them into one reusable generic
function:

``` typescript
async function runStructured<T>(schema: z.ZodType<T>, schemaName: string, sysPrompt: string, userPrompt: string): Promise<T> {
    let response = await client.chat.completions.create({
        model: "openai/gpt-oss-120b",
        messages: [
            { role: "system", content: sysPrompt },
            { role: "user", content: userPrompt }
        ],
        response_format: zodResponseFormat(schema, schemaName)
    });
    let rawResponse = response.choices[0]?.message.content;
    if (!rawResponse) {
        throw new Error(`No response given from ${schemaName}`);
    }
    return schema.parse(JSON.parse(rawResponse));
}
```

### How `<T>` works here

-   `<T>` is a **type placeholder** filled in automatically from whichever
    `schema` you pass in (`z.ZodType<T>`).
-   If you pass `routeSchema`, `T` becomes `{ route: ...; confidence: number; rationale: string }` and the function returns `Promise<T>`.
-   If `!rawResponse`, it throws a clear error naming `schemaName`
    instead of silently passing `"{}"`.
-   `schema.parse(JSON.parse(rawResponse))` **must** call `JSON.parse`
    first because `rawResponse` is a JSON string, not a JavaScript
    object yet.

------------------------------------------------------------------------

## 4. Stage 1 schema & inferred `route` type

``` typescript
const routeSchema = z.object({
    route: z.enum(["bug", "feature", "billing", "account"]),
    confidence: z.number().describe("It is a score from 0 to 1"),
    rationale: z.string().describe("A breif explanation for why this route was picked")
})

type route = z.infer<typeof routeSchema>;
```

### Important TypeScript lesson: don't over-annotate `z.object(...)`

-   If you write `const routeSchema: ZodObject = z.object(...)`, that
    explicit `: ZodObject` annotation widens the type and **erases** the
    specific property types (`"bug" | "feature" | "billing" | "account"`).
-   Leaving off `: ZodObject` lets TypeScript infer the exact fields so
    `z.infer<typeof routeSchema>` preserves the strict route enum.

------------------------------------------------------------------------

## 5. Stage 2 signal & route-specific schemas

Day 4 splits Stage 2 schemas into two groups, each paired with its own
dedicated system prompt constant right above it:

### Parallel signal schemas (always run for every ticket)

-   `sentimentSchema` --- extracts `sentiment` (`"positive"`, `"neutral"`,
    `"negative"`, `"frustrated"`) and `summary`.
-   `urgencySchema` --- extracts `urgency` (`"low"`, `"medium"`,
    `"high"`, `"critical"`), `churnRisk` (`boolean`), `confidence`, and
    `escalationReason`.

### Route-specific schemas (only the matching one runs)

-   `bugSchema` --- `severity`, `affectedComponent`, `reproSteps`
    (`string[]`), `nextStep`.
-   `featureSchema` --- `requestedCapability`, `userGoal`, `impact`,
    `productArea`.
-   `billingSchema` --- `issueType`, `refundEligible`,
    `amountMentioned`, `recommendedAction`.
-   `accountSchema` --- `issueType`, `verificationRequired`,
    `securityRisk`, `recommendedAction`.

------------------------------------------------------------------------

## 6. Routing with `routeHandler` & indexed access types (`route["route"]`)

``` typescript
async function routeHandler(chosenRoute: route["route"], ticket: string) {
    switch (chosenRoute) {
        case "bug":
            return runStructured(bugSchema, "bug_schema", bugSystemPrompt, ticket)
        case "account":
            return runStructured(accountSchema, "account_schema", accountSystemPrompt, ticket)
        case "billing":
            return runStructured(billingSchema, "billing_schema", billingSystemPrompt, ticket)
        case "feature":
            return runStructured(featureSchema, "feature_schema", featureSystemPrompt, ticket)
    }
}
```

### What does `chosenRoute: route["route"]` mean?

Look at line 39: `type route = z.infer<typeof routeSchema>;` produces:

``` typescript
{
    route: "bug" | "feature" | "billing" | "account";
    confidence: number;
    rationale: string;
}
```

Writing `route["route"]` is an **indexed access type**. It tells
TypeScript: *"Look inside the `route` type and give me the type of its
`route` property."* So `route["route"]` equals:

``` typescript
"bug" | "feature" | "billing" | "account"
```

### Why is `"route"` in quotes, and can you write anything there?

-   **No, you cannot write anything there** --- it must be an **exact
    property key** on `route` (`"route"`, `"confidence"`, or
    `"rationale"`). Writing `route["hello"]` causes a TypeScript error.
-   **Why quotes?** TypeScript does not allow dot notation
    (`route.route`) on a *type*; it requires bracket notation with the
    property name in quotes so it knows you mean that literal key.

### Why return `runStructured(...)` from each `case`?

Because `runStructured` returns a `Promise`, returning it directly lets
us pass `routeHandler(classification.route, prompt)` straight into
`Promise.all([...])`.

------------------------------------------------------------------------

## 7. Env check, CLI fallback, and Stage 1 inside `main()`

``` typescript
if (!process.env.GROQ_API_KEY) {
    throw new Error("GROQ API KEY IS MISSING/WRONG")
}
const prompt = process.argv.slice(2).join(" ").trim() || "Create a refund ticket for my iphone its ben 10 days seriously!!";
const timer = performance.now();

//STAGE 1 CALL
let classification = await runStructured(routeSchema, "route_schema", routeSystemPrompt, prompt);
let stage1End = performance.now();
let stage1Ms = (stage1End - timer).toFixed(0);
```

-   **Missing env guard:** Explicitly throws if `GROQ_API_KEY` is missing
    so the script fails immediately before making network requests.
-   **CLI fallback (`||`):** If no CLI argument is provided,
    `process.argv.slice(2).join(" ").trim()` is `""` (falsy), so `||`
    falls back to the default sample ticket.
-   **Timestamps vs. durations:** `performance.now()` returns a
    timestamp, not a duration. Subtracting `timer` from `stage1End` gives
    Stage 1's actual elapsed time in milliseconds.

------------------------------------------------------------------------

## 8. Stage 2 -- Concurrent execution with `Promise.all`

``` typescript
const [sentiment, urgency, routeDetails] = await Promise.all([
    runStructured(sentimentSchema, "sentiment_schema", sentimentSystemPrompt, prompt),
    runStructured(urgencySchema, "urgency_schema", urgencySystemPrompt, prompt),
    routeHandler(classification.route, prompt)
]);
let stage2End = performance.now();
let stage2Ms = (stage2End - stage1End).toFixed(0);
let elapsedTime = (stage2End - timer).toFixed(0);
```

-   **Concurrent execution:** All three LLM calls (sentiment, urgency,
    and the routed handler) start at the same time instead of waiting
    one-by-one.
-   **Order is preserved:** `sentiment` always receives result 0,
    `urgency` receives result 1, and `routeDetails` receives result 2,
    even if `routeHandler` finishes before `sentiment`.
-   **Fail-fast:** If any of the 3 promises fails (API error, bad JSON,
    or `ZodError`), `Promise.all` rejects immediately and jumps to the
    `catch` block.

------------------------------------------------------------------------

## 9. Printing `routeDetails` with `Object.entries` and `for...of`

``` typescript
console.log(`\n[Route Details: ${classification.route}]`);
for (const [key, value] of Object.entries(routeDetails)) {
    const formatted = Array.isArray(value) ? value.join(" | ") : String(value);
    console.log(`  ${key}: ${formatted}`);
}
```

### Step-by-step breakdown

1.  **Why a loop instead of `routeDetails.severity`?** Because
    `routeDetails` can be any of 4 different schemas (`bug`, `feature`,
    `billing`, or `account`), each with different fields.
2.  **`Object.entries(routeDetails)`:** Converts the object into an array
    of `[key, value]` pairs:
    ``` typescript
    [
      ["issueType", "refund"],
      ["refundEligible", true],
      ["amountMentioned", "unspecified"],
      ["recommendedAction", "Create a refund ticket..."]
    ]
    ```
3.  **`for (const [key, value] of ...)`:** Loops over each pair and uses
    **array destructuring** to assign the first item to `key` and the
    second item to `value`.
4.  **`Array.isArray(value) ? value.join(" | ") : String(value)`:**
    -   If `value` is an array (like `reproSteps` in `bugSchema`),
        `.join(" | ")` turns it into a readable single string.
    -   Otherwise, `String(value)` safely converts strings, booleans, or
        numbers into text.

------------------------------------------------------------------------

## 10. Top-level error handling (`try / catch`)

``` typescript
try {
    await main();
} catch (error) {
    console.error(`Pipeline failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
}
```

Any missing env variable, malformed JSON, `ZodError`, or API/network
failure inside `main()` (including inside `Promise.all`) bubbles up here,
logs a clean message via `instanceof Error`, and sets
`process.exitCode = 1`.

------------------------------------------------------------------------

## 11. Sequential `await` vs. `Promise.all`

  -----------------------------------------------------------------------
  Sequential `await`                  `Promise.all([...])`
  ----------------------------------- -----------------------------------
  Runs one call after another.        Runs all independent calls
                                      simultaneously.

  Total time = `t1 + t2 + t3`.        Total time ≈ `max(t1, t2, t3)`.

  Use when Step 2 **depends on**      Use when calls are **independent**
  Step 1's output (Stage 1 → Stage    (sentiment, urgency, and
  2).                                 `routeHandler` in Stage 2).
  -----------------------------------------------------------------------

------------------------------------------------------------------------

## 12. Key terms -- quick revision

  -----------------------------------------------------------------------
  Term                                One-line meaning
  ----------------------------------- -----------------------------------
  Generic `<T>`                       A type placeholder that adapts a
                                      helper function to whichever schema
                                      is passed in.

  Indexed access type (`T["key"]`)    Extracts the TypeScript type of one
                                      specific property on type `T`.

  Routing (`switch`)                  Classifying an input first, then
                                      running only the matching handler
                                      and schema.

  `Promise.all([...])`                Runs multiple async operations
                                      concurrently and resolves when all
                                      succeed (or rejects if one fails).

  `Object.entries(obj)`               Converts an object into an array of
                                      `[key, value]` pairs for looping.

  Array destructuring                 Unpacks array items directly into
                                      named variables (e.g.,
                                      `[sentiment, urgency, routeDetails]`).

  `Array.isArray(val)`                Checks at runtime whether `val` is
                                      an array.

  `performance.now()`                 Returns a millisecond timestamp for
                                      measuring stage and total latency.
  -----------------------------------------------------------------------

------------------------------------------------------------------------

## 13. The overall flow

1.  Load `.env` and initialize the Groq-backed OpenAI client.
2.  Build `runStructured<T>` to centralize API calls, `zodResponseFormat`,
    `JSON.parse`, and `schema.parse`.
3.  Define Stage 1 `routeSchema`, Stage 2 signal schemas
    (`sentimentSchema`, `urgencySchema`), and the 4 route-specific
    schemas (`bugSchema`, `featureSchema`, `billingSchema`,
    `accountSchema`) with dedicated system prompts.
4.  Verify `GROQ_API_KEY` exists and read the ticket from CLI args (or
    use the default ticket).
5.  Run Stage 1 (`routeSchema`) to classify the ticket route and record
    `stage1Ms`.
6.  Run Stage 2 with `Promise.all` to execute sentiment analysis, urgency
    analysis, and `routeHandler(classification.route, prompt)`
    concurrently, recording `stage2Ms` and `elapsedTime`.
7.  Print the combined triage report using `Object.entries(routeDetails)`
    for the dynamic route section.
8.  Catch any error at the top level, log cleanly, and set
    `process.exitCode = 1`.

**Core takeaway:** Combine **routing** (classify first, then branch to a
focused schema/prompt) with **`Promise.all`** (run independent analyses
concurrently) to build fast, modular, type-safe agent pipelines.
