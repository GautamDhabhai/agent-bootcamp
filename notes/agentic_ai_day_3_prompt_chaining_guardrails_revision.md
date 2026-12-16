# Agentic AI -- Day 3 Revision Notes

## Prompt Chaining, Structured Pipelines, and Validation Gates

These notes summarize the code walkthrough of `src/day3.ts` and the key
concepts behind two-stage prompt chaining and deterministic guardrails.

------------------------------------------------------------------------

## 1. Imports and environment setup

``` typescript
import OpenAI from "openai";
import z from "zod";
import { zodResponseFormat } from "openai/helpers/zod";
import dotenv from 'dotenv';

dotenv.config({ override: true });
```

  -----------------------------------------------------------------------
  Import                              What it does
  ----------------------------------- -----------------------------------
  `OpenAI`                            The OpenAI SDK class used to
                                      communicate with LLM APIs.

  `z`                                 The Zod library, used to define
                                      schemas and validate data at
                                      runtime.

  `zodResponseFormat`                 Converts a Zod schema into a
                                      structured output format that the
                                      model can follow.

  `dotenv`                            Loads environment variables from
                                      `.env` (`override: true` ensures
                                      `.env` values overwrite any stale
                                      shell variables).
  -----------------------------------------------------------------------

------------------------------------------------------------------------

## 2. Creating the LLM client

``` typescript
const client = new OpenAI({
    baseURL: process.env.BASE_URL || "https://api.groq.com/openai/v1",
    apiKey: process.env.GROQ_API_KEY,
});
```

This creates an OpenAI SDK client configured to communicate with
**Groq's API**.

-   `baseURL`: Reads `process.env.BASE_URL` if set, or falls back to
    `https://api.groq.com/openai/v1` so it never hits `api.openai.com`
    by accident.
-   `apiKey`: Supplies `process.env.GROQ_API_KEY` for authentication.

------------------------------------------------------------------------

## 3. Defining the two chained Zod schemas

Day 3 uses **two separate schemas** because the pipeline runs in two
stages: Stage 1 produces a feature specification, and Stage 2 turns that
specification into acceptance criteria.

### Schema 1: `featureSpecSchema`

``` typescript
const featureSpecSchema = z.object({
    featureName: z.string(),
    summary: z.string(),
    userStories: z.array(z.object({
        userStoryId: z.string(),
        goal: z.string().describe("What user story is trying to achieve"),
        role: z.string(),
        benefit: z.string()
    })),
    edgeCases: z.array(z.string().min(1))
});

type featureSpec = z.infer<typeof featureSpecSchema>;
```

-   `userStories` is an array of nested objects, each with
    `userStoryId`, `goal`, `role`, and `benefit`.
-   `edgeCases: z.array(z.string().min(1))` requires every edge case to
    be a non-empty string.
-   `type featureSpec = z.infer<typeof featureSpecSchema>` derives the
    TypeScript type so helper functions like `validateFeatureSpec` can
    accept a strongly typed parameter.

### Schema 2: `acceptanceCriteria`

``` typescript
const acceptanceCriteria = z.object({
    featureName: z.string(),
    criteria: z.array(z.object({
        id: z.string(),
        storyID: z.string().describe("Corresponding user Story Id"),
        given: z.string(),
        when: z.string(),
        then: z.string(),
        priority: z.enum(["P0", "P1", "P2", "P3"])
            .describe("P0 being most critical and P3 being least critical")
    })),
});
```

-   Each item in `criteria` represents one Given/When/Then test case
    linked back to a Stage 1 story via `storyID`.
-   `priority` uses `z.enum(["P0", "P1", "P2", "P3"])` to restrict
    priority values to four exact choices.

------------------------------------------------------------------------

## 4. Guardrail 1 -- Validating Stage 1 output (`validateFeatureSpec`)

``` typescript
function validateFeatureSpec(spec: featureSpec) {
    if ((spec.userStories.length < 3) || (spec.edgeCases.length < 3)) {
        throw new Error("User stories or Edge cases are shorter than expected")
    }
    const uniqueUserStories = new Set(spec.userStories.map(elem => elem.userStoryId.trim()));
    if (uniqueUserStories.size < spec.userStories.length) {
        throw new Error("Duplicate user story id's found")
    }
    if (uniqueUserStories.has("")) {
        throw new Error("Empt user story");
    }

    const vaguePlaceholders = new Set(["tbd", "todo", "n/a"])
    for (let edgeCase of spec.edgeCases) {
        const trimmedEdgeCase = edgeCase.trim()
        if (vaguePlaceholders.has(trimmedEdgeCase.toLowerCase())) {
            throw new Error("VAGUE PLACEHOLDER FOUND");
        }
        if (trimmedEdgeCase.length < 12) {
            throw new Error("Short description of edge case")
        }
    }
}
```

### Why do we need this function if Zod already validated `feature`?

Zod only checks **shape and types** (e.g., *"is `edgeCases` an array of
non-empty strings?"*). It does not know whether the content is actually
good enough for Stage 2.

`validateFeatureSpec` enforces four deterministic quality checks before
Stage 2 runs:

1.  **Minimum coverage:** Requires at least `3` user stories and at
    least `3` edge cases.
2.  **Unique story IDs (`Set`):** Trims each `userStoryId` and puts them
    into a `Set`. Since a `Set` only keeps unique values,
    `uniqueUserStories.size < spec.userStories.length` proves there was
    a duplicate ID.
3.  **No blank story IDs:** `uniqueUserStories.has("")` catches empty or
    whitespace-only IDs.
4.  **Useful edge cases:** Rejects vague placeholders (`"tbd"`,
    `"todo"`, `"n/a"`, checked case-insensitively) and rejects edge
    cases shorter than `12` characters.

**Important:** Throwing an `Error` here stops the pipeline immediately
so we don't waste a second LLM call on weak Stage 1 data.

------------------------------------------------------------------------

## 5. CLI input check and timing inside `main()`

``` typescript
const cliInput = process.argv.slice(2).join(" ").trim()
if (!cliInput) {
    throw new Error("Empty CLI input");
}

const startTime = performance.now();
const prompt = cliInput;
```

-   `process.argv.slice(2)` grabs all command-line arguments passed
    after `npx tsx src/day3.ts`.
-   `.join(" ").trim()` turns those words into one clean string.
-   If no feature description was passed, it throws `"Empty CLI input"`
    right away instead of calling the API.
-   `performance.now()` records a high-resolution start timestamp in
    milliseconds so total runtime can be measured at the end.

------------------------------------------------------------------------

## 6. Stage 1 -- Generating and validating the `FeatureSpec`

``` typescript
console.log("Stage 1: Generating structured feature spec... \n");
const response1 = await client.chat.completions.create({
    model: "openai/gpt-oss-120b",
    response_format: zodResponseFormat(featureSpecSchema, "features"),
    temperature: 0.1,
    messages: [
        { role: "system", content: "You are a senior test case designer with 24+ years of experience" },
        { role: "user", content: prompt }
    ]
})
const rawResponse1 = response1.choices[0]?.message.content || "{}";
const feature = featureSpecSchema.parse(JSON.parse(rawResponse1));

//validation of feature json
validateFeatureSpec(feature);
```

Stage 1 runs in three distinct layers:

1.  **Model request:** Sends the user's feature prompt with
    `zodResponseFormat(featureSpecSchema, "features")` and
    `temperature: 0.1`.
2.  **JSON + Zod validation:** Extracts `rawResponse1`, parses it with
    `JSON.parse(rawResponse1)`, and validates the shape with
    `featureSpecSchema.parse(...)`.
3.  **Business-rule gate:** Passes the typed `feature` object into
    `validateFeatureSpec(feature)`. Only if this gate passes does the
    program log `"Gate check passed..."` and proceed to Stage 2.

------------------------------------------------------------------------

## 7. Stage 2 -- Chaining Stage 1 JSON into Acceptance Criteria

``` typescript
console.log("Stage 2: Generating acceptance criteria...");

const response2 = await client.chat.completions.create({
    model: "openai/gpt-oss-120b",
    response_format: zodResponseFormat(acceptanceCriteria, "acceptanceCriteria"),
    temperature: 0.1,
    messages: [
        { role: "system", content: prompt2 },
        { role: "user", content: JSON.stringify(feature) }
    ]
})
const rawResponse2 = response2.choices[0]?.message.content || "{}";
const acceptanceObject = acceptanceCriteria.parse(JSON.parse(rawResponse2));
```

### What makes this "Prompt Chaining"?

Notice what Stage 2 receives as its `user` message:

``` typescript
{ role: "user", content: JSON.stringify(feature) }
```

Instead of passing the original raw CLI text, Stage 2 receives the
**validated JSON output from Stage 1** serialized back into a string via
`JSON.stringify(feature)`.

-   `prompt2` (the `system` prompt) acts as a QA engineer prompt telling
    the model to generate sequential IDs (`AC-1`, `AC-2`, ...) and match
    every `storyID` strictly to a `userStoryId` from the input JSON.
-   `acceptanceCriteria.parse(JSON.parse(rawResponse2))` validates the
    Stage 2 output at runtime.

------------------------------------------------------------------------

## 8. Guardrail 2 -- Checking for orphaned `storyID`s

``` typescript
const storyID1 = new Set(feature.userStories.map(e => e.userStoryId.trim().toUpperCase()))
for (const criterion of acceptanceObject.criteria) {
    if (!(storyID1.has(criterion.storyID.trim().toUpperCase()))) {
        throw new Error(`Orphaned story ID found: ${criterion.storyID}`)
    }
}
```

Even when `prompt2` tells the model *"never invent new IDs"*, an LLM can
still hallucinate or mistype a `storyID` (for example, outputting
`"US-99"` when Stage 1 only created `"US-1"`, `"US-2"`, `"US-3"`).

-   `storyID1` builds a `Set` of every valid `userStoryId` from Stage 1,
    normalized with `.trim().toUpperCase()`.
-   The `for...of` loop checks every criterion from Stage 2 against
    `storyID1.has(...)`.
-   If any criterion points to a non-existent story ID, it throws an
    error immediately instead of printing inconsistent output.

### Timing and final output

``` typescript
const elapsedMs = (performance.now() - startTime).toFixed(0);
console.log(`Stage 2 complete: ${acceptanceObject.criteria.length} criteria validated.`);
console.log(`Total elapsed time: ${elapsedMs}ms`);
console.log("\nFinal Acceptance Criteria:");
console.log(JSON.stringify(acceptanceObject, null, 2));
```

`JSON.stringify(acceptanceObject, null, 2)` pretty-prints the final
validated object with 2-space indentation.

------------------------------------------------------------------------

## 9. Top-level error handling (`try / catch`)

``` typescript
try {
    await main();
} catch (err) {
    console.error("Pipeline failed:", err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
}
```

-   **`await main()`** runs the async pipeline inside a top-level
    `try / catch` block.
-   **`err instanceof Error ? err.message : String(err)`** safely reads
    `.message` when `err` is an `Error` object (such as a `ZodError`,
    network error, or guardrail error), and falls back to `String(err)`
    otherwise.
-   **`process.exitCode = 1`** tells the terminal/shell that the script
    failed without abruptly killing Node before logs finish flushing.

------------------------------------------------------------------------

## 10. Zod validation vs. Deterministic guardrails

  -----------------------------------------------------------------------
  Zod Schema Validation               Deterministic Guardrail Gates
  ----------------------------------- -----------------------------------
  Checks **structure and types**      Checks **business rules and logic**
  (strings, enums, arrays, objects).  (counts, uniqueness, placeholders).

  Validates one LLM response in       Validates **across stages** (such
  isolation.                          as matching Stage 2 `storyID` to
                                      Stage 1 `userStoryId`).

  Catches malformed JSON or wrong     Catches lazy, duplicate, or
  field types.                        hallucinated references.
  -----------------------------------------------------------------------

**Easy way to remember:** Zod checks *what shape* the data has; your
guardrail functions check *whether the data makes sense*.

------------------------------------------------------------------------

## 11. Key terms -- quick revision

  -----------------------------------------------------------------------
  Term                                One-line meaning
  ----------------------------------- -----------------------------------
  Prompt chaining                     Passing the structured output of
                                      one LLM call as the input to the
                                      next LLM call.

  Validation gate / guardrail         Deterministic TypeScript code that
                                      verifies LLM output rules before
                                      proceeding.

  `JSON.stringify(obj)`               Converts a JavaScript object into a
                                      JSON string so it can be sent in a
                                      chat message or printed.

  `Set`                               A built-in JavaScript collection
                                      that stores unique values with fast
                                      `.has(...)` lookups.

  Orphaned ID                         A reference (`storyID`) that points
                                      to a parent ID (`userStoryId`) that
                                      does not exist.

  `performance.now()`                 Returns a high-precision timestamp
                                      in milliseconds for measuring
                                      latency.

  `process.argv.slice(2)`             Extracts the user's command-line
                                      arguments passed to the script.

  `process.exitCode = 1`              Marks the Node.js process as failed
                                      when exiting after an error.
  -----------------------------------------------------------------------

------------------------------------------------------------------------

## 12. The overall flow

1.  Load `.env` and initialize the Groq-backed OpenAI client.
2.  Define `featureSpecSchema` (Stage 1) and `acceptanceCriteria` (Stage 2).
3.  Read CLI arguments and throw an error if empty.
4.  Record `startTime = performance.now()`.
5.  Run Stage 1 (`client.chat.completions.create`) with `featureSpecSchema`.
6.  Parse and validate Stage 1 output with `featureSpecSchema.parse(JSON.parse(...))`.
7.  Run Gate 1 (`validateFeatureSpec`) to verify story/edge-case counts, unique IDs, and quality.
8.  Serialize `feature` with `JSON.stringify(feature)` and send it as the `user` message for Stage 2.
9.  Parse and validate Stage 2 output with `acceptanceCriteria.parse(JSON.parse(...))`.
10. Run Gate 2 to confirm every criterion's `storyID` exists in Stage 1's `userStories`.
11. Print total elapsed milliseconds and pretty-printed `acceptanceObject`.
12. Catch any error at the top level, log cleanly, and set `process.exitCode = 1`.

**Core takeaway:** Prompt chaining splits a complex task into focused
steps, while deterministic TypeScript gates between and after LLM calls
prevent bad data or hallucinated IDs from propagating downstream.
