# Day 3: Prompt Chaining & Deterministic Validation Gates

**Date Completed:** Day 3 of 21  
**Stack:** Node.js, TypeScript (`tsx`), `openai` SDK, `zod`, Groq API (`openai/gpt-oss-120b`)  
**Code File:** `src/day3.ts`

---

## 1. Big Picture: Why Prompt Chaining & Guardrails Matter for Agents

Single-shot prompts struggle when a task requires **both** high-level product design and detailed, strictly linked execution. Asking an LLM in one step to invent user stories, edge cases, *and* complete Given/When/Then acceptance criteria often produces shallow output or inconsistent IDs.

Day 3 breaks a complex task into a **two-stage sequential pipeline (Prompt Chaining)** with **deterministic TypeScript guardrails** between and after LLM calls:

1. **Stage 1 (Generate `FeatureSpec`):** Convert the CLI feature request into structured user stories (`userStories`) and boundary scenarios (`edgeCases`).
2. **Validation Gate 1 (`validateFeatureSpec`):** Inspect Stage 1's output in plain TypeScript before spending tokens on Stage 2—rejecting thin specs, duplicate/empty IDs, or vague placeholders like `"TBD"` / `"N/A"`.
3. **Stage 2 (Generate `AcceptanceCriteria`):** Serialize the validated `feature` object (`JSON.stringify(feature)`) and pass it directly as the user prompt to generate sequential Given/When/Then acceptance criteria (`AC-1`, `AC-2`, ...).
4. **Validation Gate 2 (Referential Integrity Check):** Verify in TypeScript that every generated criterion's `storyID` actually exists in Stage 1's `userStories` (catching hallucinated or orphaned IDs).

---

## 2. Core Concepts Explained in Depth

### A. Prompt Chaining (`Stage 1 JSON → Stage 2 Input`)
In Day 3, Stage 2's `user` message isn't raw user text—it is the validated, structured JSON produced by Stage 1:
```ts
const response2 = await client.chat.completions.create({
    model: "openai/gpt-oss-120b",
    response_format: zodResponseFormat(acceptanceCriteria, "acceptanceCriteria"),
    temperature: 0.1,
    messages: [
        { role: "system", content: prompt2 },
        { role: "user", content: JSON.stringify(feature) }
    ]
});
```
* **Why serialize with `JSON.stringify(feature)`?** Chat message `content` must be a string, and passing compact, schema-validated JSON gives Stage 2 unambiguous field names (`userStoryId`, `edgeCases`) to reference.
* **Separation of concerns:** Stage 1 focuses purely on product/requirements breakdown; Stage 2 focuses purely on QA test-case coverage.

### B. Why Schema Validation Alone Isn't Enough (Business-Rule Gates)
`featureSpecSchema.parse(...)` guarantees *shape and types* (e.g., `userStories` is an array of objects with string fields), **not quality or cross-field consistency**. Even a schema-valid JSON response can contain:
* Only 1 trivial user story
* Duplicate `userStoryId` values (e.g., two `"US-1"` entries) or empty strings
* Lazy edge-case entries like `"TBD"`, `"TODO"`, or `"N/A"`
* Acceptance criteria referencing a `storyID` that Stage 1 never created

Deterministic TypeScript gates catch these cheap, structural failures immediately.

### C. Gate 1: `validateFeatureSpec(spec)` (Fail Fast Between Stages)
```ts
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
* **Using `Set` for uniqueness:** Mapping trimmed `userStoryId` values into a `Set` automatically deduplicates them—if `uniqueUserStories.size < spec.userStories.length`, at least two stories shared the same ID.
* **Normalized checks:** Calling `.trim()` and `.toLowerCase()` prevents `" TBD "` or `"n/a"` from slipping past the placeholder check.
* **Fail fast:** Throwing an `Error` here aborts the pipeline *before* making the Stage 2 API call.

### D. Gate 2: Cross-Stage Referential Integrity (Orphaned ID Check)
Even when instructed *"never invent new IDs"*, LLMs can still hallucinate or mistype foreign keys across stages. Gate 2 enforces a strict join between Stage 1 and Stage 2 in TypeScript:
```ts
const storyID1 = new Set(feature.userStories.map(e => e.userStoryId.trim().toUpperCase()))
for (const criterion of acceptanceObject.criteria) {
    if (!(storyID1.has(criterion.storyID.trim().toUpperCase()))) {
        throw new Error(`Orphaned story ID found: ${criterion.storyID}`)
    }
}
```
Normalizing with `.trim().toUpperCase()` avoids false negatives on minor casing/whitespace differences (e.g., `"us-1"` vs `"US-1"`), while catching any `criterion.storyID` that doesn't exist in Stage 1's `userStories`.

### E. Strict CLI Precondition & Pipeline Timing
* **Mandatory CLI input:** Unlike Day 4's fallback ticket, `day3.ts` treats missing CLI input as an error (`if (!cliInput) throw new Error("Empty CLI input");`) so the pipeline never runs on an empty prompt.
* **End-to-end timing:** `const startTime = performance.now();` at the start and `(performance.now() - startTime).toFixed(0)` after Stage 2 tracks total multi-call latency in milliseconds.

---

## 3. Common Gotchas & Lessons Learned Today

1. **Always validate *between* chained LLM calls:** Never blindly feed Stage 1's output into Stage 2. Garbage in Stage 1 compounds into wasted tokens and broken Stage 2 output.
2. **Don't trust prompt instructions alone for foreign-key IDs:** Telling the model *"never invent new IDs"* helps, but checking `Set.has(...)` in TypeScript is the only way to *guarantee* zero orphaned references.
3. **Top-level `await main()` + `try / catch`:** Wrapping `await main()` in a top-level `try / catch` that logs `err instanceof Error ? err.message : String(err)` and sets `process.exitCode = 1` keeps both Zod errors, guardrail throws, and API failures clean and script-friendly.
4. **Keep `temperature: 0.1` across every chained stage:** Low temperature keeps both Stage 1 extraction and Stage 2 ID matching deterministic and faithful to the input JSON.

---

## 4. Working Implementation (`src/day3.ts`)

```ts
import OpenAI from "openai";
import z from "zod";
import { zodResponseFormat } from "openai/helpers/zod";
import dotenv from 'dotenv';

dotenv.config({ override: true });

const client = new OpenAI({
    baseURL: process.env.BASE_URL || "https://api.groq.com/openai/v1",
    apiKey: process.env.GROQ_API_KEY,
});

//Feature schema for describing the features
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

//Acceptace criteria schema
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

type featureSpec = z.infer<typeof featureSpecSchema>;

//Gaurdrail to validate feature spec is fine to be fed to the 2nd LLM call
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

async function main() {

    //prompt for the llm call
    const cliInput = process.argv.slice(2).join(" ").trim()
    if (!cliInput) {
        throw new Error("Empty CLI input");
    }

    const startTime = performance.now();
    const prompt = cliInput;

    const prompt2 = `You are a senior QA engineer. You will receive a JSON FeatureSpec containing:
        - featureName and summary
        - userStories: list of stories, each with userStoryId, role, goal, and benefit
        - edgeCases: list of failure/boundary scenarios to cover

        Generate Given/When/Then acceptance criteria covering every user story and edge case.
        - Use sequential IDs (AC-1, AC-2, ...).
        - Each criterion's storyID must exactly match a userStoryId from the input—never invent new IDs.
        - Set priority to "P0" (critical), "P1" (important), or "P2" (minor/edge).`;
    //LLM call 1 that gives use the feature json\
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
    const rawResponse1 = response1.choices[0]?.message?.content || "{}";
    const feature = featureSpecSchema.parse(JSON.parse(rawResponse1));

    //validation of feature json
    validateFeatureSpec(feature);

    console.log(
        `Gate check passed (${feature.userStories.length} user stories, ${feature.edgeCases.length} edge cases\n).`);

    console.log("Stage 2: Generating acceptance criteria...");

    //LLM call 2 that gives feature json as prompts and gets Acceptance criteria as o/p
    const response2 = await client.chat.completions.create({
        model: "openai/gpt-oss-120b",
        response_format: zodResponseFormat(acceptanceCriteria, "acceptanceCriteria"),
        temperature: 0.1,
        messages: [
            { role: "system", content: prompt2 },
            { role: "user", content: JSON.stringify(feature) }
        ]
    })
    const rawResponse2 = response2.choices[0]?.message?.content || "{}";
    const acceptanceObject = acceptanceCriteria.parse(JSON.parse(rawResponse2));

    //orphaned story id check
    const storyID1 = new Set(feature.userStories.map(e => e.userStoryId.trim().toUpperCase()))
    for (const criterion of acceptanceObject.criteria) {
        if (!(storyID1.has(criterion.storyID.trim().toUpperCase()))) {
            throw new Error(`Orphaned story ID found: ${criterion.storyID}`)
        }
    }

    const elapsedMs = (performance.now() - startTime).toFixed(0);
    console.log(`Stage 2 complete: ${acceptanceObject.criteria.length} criteria validated.`);
    console.log(`Total elapsed time: ${elapsedMs}ms`);
    console.log("\nFinal Acceptance Criteria:");
    console.log(JSON.stringify(acceptanceObject, null, 2));

}

try {
    await main();
} catch (err) {
    console.error("Pipeline failed:", err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
}
```

---

## 5. How Day 3 Connects to Day 4 (Routing & Parallel Execution)

Day 3 runs a **linear chain** (`Stage 1 → Gate 1 → Stage 2 → Gate 2`) where every call waits for the previous step. In **Day 4**, you move beyond linear chains to **branching (routing)** so Stage 1 chooses *which* specialized schema/prompt runs next, and **parallelization (`Promise.all`)** so independent LLM analyses execute concurrently instead of sequentially.

---

## 6. Quick Self-Check Questions for Revision
1. Why isn't `featureSpecSchema.parse(...)` alone enough before feeding Stage 1's output into Stage 2?
2. How does `validateFeatureSpec` detect duplicate `userStoryId` values using a `Set`?
3. What problem does the post-Stage 2 `storyID1` check catch, and why do we normalize IDs with `.trim().toUpperCase()`?
4. Why does Day 3 pass `JSON.stringify(feature)` as Stage 2's `user` message instead of the original `cliInput` alone?
