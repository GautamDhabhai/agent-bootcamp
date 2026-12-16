# Day 4: Routing & Parallel Execution with `Promise.all`

**Date Completed:** Day 4 of 21  
**Stack:** Node.js, TypeScript (`tsx`), `openai` SDK, `zod`, Groq API (`openai/gpt-oss-120b`)  
**Code File:** `src/day4.ts`

---

## 1. Big Picture: Why Routing & Parallelization Matter for Agents

In Day 3, we used **sequential prompt chaining**, where Step 2 depended directly on the output of Step 1. In Day 4, we combine two essential agentic workflow patterns inside a **Support Triage Router & Parallel Analyzer**:

1. **Routing (Classify → Branch):** Instead of stuffing rules for bugs, feature requests, billing disputes, and account security into one massive, unfocused prompt and schema, Stage 1 classifies the ticket into one bounded route (`"bug"`, `"feature"`, `"billing"`, or `"account"`). Stage 2 then dispatches **only** the matching specialist prompt and Zod schema.
2. **Parallelization (`Promise.all`):** Once the route is known, three analyses are completely independent of one another:
   * **Sentiment analysis** (`sentimentSchema`)
   * **Urgency & churn risk analysis** (`urgencySchema`)
   * **Route-specific triage** (`bugSchema` / `featureSchema` / `billingSchema` / `accountSchema`)

   Running them sequentially (`await` one after another) adds all three latencies together (`t1 + t2 + t3`). Running them concurrently with `Promise.all` reduces Stage 2 latency to roughly the **slowest single call** (`max(t1, t2, t3)`).

---

## 2. Core Concepts Explained in Depth

### A. Reusable Generic Helper (`runStructured<T>`)
When a pipeline has 7 different schemas (`route`, `sentiment`, `urgency`, plus 4 route-specific schemas), repeating `client.chat.completions.create`, `zodResponseFormat`, null checks, `JSON.parse`, and `schema.parse` 7 times creates clutter and bugs.

Using a TypeScript generic helper centralizes all of it:
```ts
async function runStructured<T>(
    schema: z.ZodType<T>,
    schemaName: string,
    sysPrompt: string,
    userPrompt: string
): Promise<T> {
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
* `schema: z.ZodType<T>` links the runtime Zod validator you pass in to the compile-time return type `Promise<T>`.
* Pass `bugSchema` → TypeScript automatically knows the returned value has `{ severity, affectedComponent, reproSteps, nextStep }`.
* Pass `billingSchema` → TypeScript automatically knows the returned value has `{ issueType, refundEligible, amountMentioned, recommendedAction }`.

### B. Type-Safe Branching with Indexed Access Types (`route["route"]`)
After inferring the Stage 1 type:
```ts
type route = z.infer<typeof routeSchema>;
```
We type the router function parameter using an **indexed access type**:
```ts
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
* **What `route["route"]` means:** Look inside the `route` type and extract the type of its `"route"` property, which evaluates to `"bug" | "feature" | "billing" | "account"`.
* **Why quotes are required:** TypeScript does not allow dot notation (`route.route`) on types—bracket notation with the exact property name in quotes is required, and any invalid key causes a compile-time error.
* **Why not `string`?** Using `route["route"]` guarantees that `switch (chosenRoute)` covers only valid enum values and prevents typos.

### C. Concurrent Execution with `Promise.all`
```ts
const [sentiment, urgency, routeDetails] = await Promise.all([
    runStructured(sentimentSchema, "sentiment_schema", sentimentSystemPrompt, prompt),
    runStructured(urgencySchema, "urgency_schema", urgencySystemPrompt, prompt),
    routeHandler(classification.route, prompt)
]);
```
* **All three requests start immediately** at the same time instead of waiting for one to finish before starting the next.
* **Order is preserved:** Array destructuring (`[sentiment, urgency, routeDetails]`) always matches the order of promises in the input array, even if the 3rd request finishes before the 1st.
* **Fail-fast behavior:** If any one of the 3 calls fails (network error, malformed JSON, or `ZodError`), `Promise.all` immediately rejects and jumps to `catch (error)`.

### D. Stage & Total Latency with `performance.now()`
```ts
const timer = performance.now();
// Stage 1
let classification = await runStructured(...);
let stage1End = performance.now();
let stage1Ms = (stage1End - timer).toFixed(0);

// Stage 2
const [sentiment, urgency, routeDetails] = await Promise.all([...]);
let stage2End = performance.now();
let stage2Ms = (stage2End - stage1End).toFixed(0);
let elapsedTime = (stage2End - timer).toFixed(0);
```
Capturing `stage1End` and `stage2End` lets you measure both the sequential router cost and the parallel Stage 2 cost separately alongside total end-to-end latency.

### E. Dynamic Report Printing with `Object.entries`
Because `routeDetails` can be any of the 4 route schemas (`bug`, `feature`, `billing`, or `account`), each with different property names, we print it dynamically without duplicating a second `switch`:
```ts
for (const [key, value] of Object.entries(routeDetails)) {
    const formatted = Array.isArray(value) ? value.join(" | ") : String(value);
    console.log(`  ${key}: ${formatted}`);
}
```
* `Object.entries(routeDetails)` converts the object into an array of `[key, value]` pairs.
* `for (const [key, value] of ...)` unpacks each pair using array destructuring.
* `Array.isArray(value) ? value.join(" | ") : String(value)` joins array fields like `reproSteps` cleanly while converting strings, booleans, and numbers via `String(value)`.

---

## 3. Common Gotchas & Lessons Learned Today

1. **Forgetting `JSON.parse()` before `schema.parse()`:** `response.choices[0]?.message.content` is a raw JSON string, not a JavaScript object. Calling `schema.parse(rawResponse)` directly on a `z.object(...)` fails Zod validation until you pass `JSON.parse(rawResponse)`.
2. **Don't annotate schemas with `: ZodObject`:** Writing `const routeSchema: ZodObject = z.object(...)` widens the type and erases specific field types (like `"bug" | "feature" | "billing" | "account"`). Let TypeScript infer the exact schema type automatically.
3. **`performance.now()` returns timestamps, not durations:** Always subtract the previous timestamp (`stage2End - stage1End`) to compute elapsed milliseconds for each stage.
4. **Explicit env checks & clean error handling:** Checking `if (!process.env.GROQ_API_KEY) throw new Error(...)` at the start of `main()` ensures missing credentials fail immediately and cleanly inside the top-level `try / catch` (`error instanceof Error ? error.message : String(error)` + `process.exitCode = 1`).
5. **Watch out for stray editor auto-imports:** IDEs may auto-insert unused imports (such as `import { run } from "node:test";`) when typing function names like `runStructured`.

---

## 4. Working Implementation (`src/day4.ts`)

```ts
import dotenv from "dotenv";
import z from "zod";
import OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";
import { run } from "node:test";

dotenv.config({ override: true });

const client = new OpenAI({
    baseURL: process.env.BASE_URL || "https://api.groq.com/openai/v1",
    apiKey: process.env.GROQ_API_KEY,
})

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

const routeSystemPrompt =
    "You are a customer support triage router. Classify the incoming support ticket into exactly one route: bug, feature, billing, or account. Return a confidence score from 0 to 1 and a brief rationale.";

const routeSchema = z.object({
    route: z.enum(["bug", "feature", "billing", "account"]),
    confidence: z.number().describe("It is a score from 0 to 1"),
    rationale: z.string().describe("A breif explanation for why this route was picked")
})

type route = z.infer<typeof routeSchema>;

const sentimentSystemPrompt =
    "You are a customer sentiment analyst. Identify the customer's emotional tone (positive, neutral, negative, or frustrated) and briefly summarize why.";

const sentimentSchema = z.object({
    sentiment: z.enum(["positive", "neutral", "negative", "frustrated"]),
    summary: z.string().describe("Summarize the customers tone and the reason as to why you picked the particular rationale")
})

const urgencySystemPrompt =
    "You are a support risk and escalation analyst. Assess ticket urgency, whether there is churn risk, your confidence from 0 to 1, and why escalation is or isn't needed.";

const urgencySchema = z.object({
    urgency: z.enum(["low", "medium", "high", "critical"]),
    churnRisk: z.boolean(),
    confidence: z.number().describe("It is a score from 0 to 1"),
    escalationReason: z.string().describe("A breif explanation for why this needs escalation or lack thereof")
})


//THE SCHEMAS FOR THE DIFFERENT ROUTES
const bugSystemPrompt =
    "You are a senior support engineer triaging a bug report. Determine severity, identify the affected component, extract reproduction steps (or likely steps from context), and suggest the immediate next diagnostic step or workaround.";

const bugSchema = z.object({
    severity: z.enum(["low", "medium", "high", "blocker"]),
    affectedComponent: z.string(),
    reproSteps: z.array(z.string()),
    nextStep: z.string().describe("Recommended diagnostic step or workaround")
})

const featureSystemPrompt =
    "You are a product triage specialist evaluating a feature request. Extract the requested capability, the customer's underlying goal, the impact level, and the relevant product area.";

const featureSchema = z.object({
    requestedCapability: z.string(),
    userGoal: z.string(),
    impact: z.enum(["nice-to-have", "important", "dealbreaker"]),
    productArea: z.string()
})

const billingSystemPrompt =
    "You are a billing support specialist. Classify the billing issue type, determine refund eligibility, extract any currency amount mentioned (or 'unspecified'), and recommend the next action.";

const billingSchema = z.object({
    issueType: z.enum(["refund", "overcharge", "invoice", "subscription", "payment-failed"]),
    refundEligible: z.boolean(),
    amountMentioned: z.string().describe("Mentioned amount or 'unspecified'"),
    recommendedAction: z.string()
})

const accountSystemPrompt =
    "You are an account and security support specialist. Classify the account issue, decide if identity verification is required before acting, assess security risk, and recommend the next action.";

const accountSchema = z.object({
    issueType: z.enum(["login", "password-reset", "permissions", "2fa", "account-deletion", "other"]),
    verificationRequired: z.boolean(),
    securityRisk: z.enum(["none", "low", "medium", "high"]),
    recommendedAction: z.string()
})

//FUNCTION TO CHOOSE A PARTICULAR ROUTE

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

async function main() {
    if (!process.env.GROQ_API_KEY) {
        throw new Error("GROQ API KEY IS MISSING/WRONG")
    }
    const prompt = process.argv.slice(2).join(" ").trim() || "Create a refund ticket for my iphone its ben 10 days seriously!!";
    const timer = performance.now();

    //STAGE 1 CALL
    let classification = await runStructured(routeSchema, "route_schema", routeSystemPrompt, prompt);
    let stage1End = performance.now();
    let stage1Ms = (stage1End - timer).toFixed(0);

    //STAGE 2 CONCURRENT CALLS
    const [sentiment, urgency, routeDetails] = await Promise.all([
        runStructured(sentimentSchema, "sentiment_schema", sentimentSystemPrompt, prompt),
        runStructured(urgencySchema, "urgency_schema", urgencySystemPrompt, prompt),
        routeHandler(classification.route, prompt)
    ]);
    let stage2End = performance.now();
    let stage2Ms = (stage2End - stage1End).toFixed(0);
    let elapsedTime = (stage2End - timer).toFixed(0);

    //COMBINED TRIAGE REPORT
    console.log("\n========================================");
    console.log("         SUPPORT TRIAGE REPORT");
    console.log("========================================");
    console.log(`Ticket: ${prompt}`);

    console.log("\n[Route Classification]");
    console.log(`  Route:      ${classification.route}`);
    console.log(`  Confidence: ${classification.confidence}`);
    console.log(`  Rationale:  ${classification.rationale}`);

    console.log("\n[Parallel Signals]");
    console.log(`  Sentiment:  ${sentiment.sentiment}`);
    console.log(`  Tone Note:  ${sentiment.summary}`);
    console.log(`  Urgency:    ${urgency.urgency} | Churn Risk: ${urgency.churnRisk} | Confidence: ${urgency.confidence}`);
    console.log(`  Escalation: ${urgency.escalationReason}`);

    console.log(`\n[Route Details: ${classification.route}]`);
    for (const [key, value] of Object.entries(routeDetails)) {
        const formatted = Array.isArray(value) ? value.join(" | ") : String(value);
        console.log(`  ${key}: ${formatted}`);
    }

    console.log("\n[Latency]");
    console.log(`  Stage 1 (Route):    ${stage1Ms}ms`);
    console.log(`  Stage 2 (Parallel): ${stage2Ms}ms`);
    console.log(`  Total Elapsed:      ${elapsedTime}ms`);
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

## 5. How Day 4 Connects to Day 5 (Tool Use & Real Actions)

Right now, `day4.ts` routes tickets into specialized analysis schemas and prints a triage report. Once a pipeline can **route** and **extract structured arguments** reliably, the next step is letting the LLM trigger real actions (such as looking up an order, checking refund eligibility in a database, or filing a ticket) via **Tool / Function Calling**.

---

## 6. Quick Self-Check Questions for Revision
1. Why did we run Stage 1 (`routeSchema`) *before* `Promise.all`, rather than putting all 4 calls into the same `Promise.all`?
2. What does `route["route"]` evaluate to in `routeHandler(chosenRoute: route["route"], ticket: string)`, and why can't you pass an arbitrary string inside the brackets?
3. What happens if one of the three promises inside `Promise.all` throws a `ZodError` or API error—and how would `Promise.allSettled` behave differently?
4. Why does `runStructured<T>` use `<T>` and `schema: z.ZodType<T>` instead of returning `Promise<any>`?
