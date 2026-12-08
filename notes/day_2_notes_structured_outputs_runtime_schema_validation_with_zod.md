# Day 2: Structured Outputs & Runtime Schema Validation with Zod

**Date Completed:** Day 2 of 21  
**Stack:** Node.js, TypeScript (`tsx`), `openai` SDK, `zod`, Groq API (`openai/gpt-oss-120b`)  
**Code File:** `src/day2.ts`

---

## 1. Big Picture: Why Structured Outputs Are Essential for Agents

Free-form text works when a human reads the terminal, but **workflows and agents require machine-readable data**. If Step 1 of an agent pipeline needs to pass a bug's priority (`"P0"`–`"P3"`) or category (`"auth"`, `"api"`, `"ui"`) into a database or conditional `if/else` branch, free prose breaks down.

Asking an LLM *"Please reply in JSON"* in plain English is unreliable because:
1. The model may wrap JSON in markdown fences (` ```json ... ``` `) or add conversational filler before/after the JSON, causing `JSON.parse()` to throw a `SyntaxError`.
2. Even with valid JSON syntax, the model might invent keys (`"urgency"` instead of `"priority"`), return wrong types (`"true"` as a string instead of `true` as a boolean), or pick invalid values (`"urgent"` instead of `"P0"`).

Day 2 solves both halves of this problem:
* **Generation constraint (`response_format` + `zodResponseFormat`):** Forces the API/model to constrain its output to match a JSON Schema derived from our Zod definition.
* **Runtime verification (`schema.parse(...)`):** Validates the parsed JSON at runtime in TypeScript so downstream code is guaranteed to receive the exact shape and types expected.

---

## 2. Core Concepts Explained in Depth

### A. Compile-Time Types vs. Runtime Validation (Why Zod Exists)
* **TypeScript `type` and `interface` only exist at compile time.** Once TypeScript runs via `tsx` or compiles to JavaScript, all type annotations are stripped away. TypeScript cannot inspect JSON coming back from an external API over the network.
* **Zod executes at runtime.** A Zod schema is a real JavaScript object that inspects live data, verifies types, enforces enum constraints, and either returns strongly typed data or throws a detailed `ZodError`.
* **Mental Model:** Zod acts as a **bouncer** between unpredictable LLM outputs and strict TypeScript application logic.

### B. Building Schemas with `z`
After importing `import { z } from "zod";`, you map each expected JavaScript value type to its matching Zod builder method:

| Data Shape | Zod Method | Example |
|---|---|---|
| Text / String | `z.string()` | `title: z.string()` |
| Number | `z.number()` | `confidence: z.number()` |
| Boolean | `z.boolean()` | `needsMoreInfo: z.boolean()` |
| Strict allowed choices | `z.enum([...])` | `priority: z.enum(["P0", "P1", "P2", "P3"])` |
| Array / List of items | `z.array(...)` | `reproducingSteps: z.array(z.string())` |
| Nested object | `z.object({ ... })` | `metadata: z.object({ browser: z.string() })` |

#### Why `.describe("...")` Matters
Chaining `.describe("...")` onto schema fields embeds field-level instructions directly into the JSON Schema sent to the LLM:
```ts
priority: z.enum(["P0", "P1", "P2", "P3"]).describe("P0 Most critical to P3 least critical")
```
This guides the model's classification accuracy without bloating the system prompt.

### C. Single Source of Truth with `z.infer<typeof schema>`
Instead of maintaining a Zod schema *and* manually writing a separate TypeScript `type` (which can drift out of sync), `z.infer` derives the TypeScript type automatically:
```ts
const ticketSchema = z.object({
  title: z.string(),
  priority: z.enum(["P0", "P1", "P2", "P3"]),
});

type Ticket = z.infer<typeof ticketSchema>;
```
* `ticketSchema` is the **runtime value** used to validate JSON.
* `typeof ticketSchema` gets the TypeScript type of that schema object.
* `z.infer<...>` extracts the clean TypeScript object type (`{ title: string; priority: "P0" | "P1" | "P2" | "P3" }`).

### D. How `zodResponseFormat` + `JSON.parse` + `schema.parse` Work Together
```ts
response_format: zodResponseFormat(ticketSchema, "ticket")
```
1. **`zodResponseFormat(ticketSchema, "ticket")`** (from `openai/helpers/zod`) translates your Zod schema into standard JSON Schema format with the name `"ticket"` and attaches it to the request's `response_format`.
2. **`const rawResponse = response.choices[0]?.message.content ?? "{}";`** extracts the raw JSON string returned by the model.
3. **`JSON.parse(rawResponse)`** converts the raw JSON string into an untyped JavaScript object (`any`).
4. **`ticketSchema.parse(...)`** validates that object against every rule in `ticketSchema` and returns a fully typed `Ticket` object.

*(Note: If you ever use a model that doesn't support strict `zodResponseFormat`, you can fall back to `response_format: { type: "json_object" }`, instruct the keys in the system prompt, and still run `ticketSchema.parse(JSON.parse(rawResponse))` for runtime safety.)*

---

## 3. Common Gotchas & Lessons Learned Today

1. **Forgetting to invoke `main()`:** Defining `async function main() { ... }` only declares the function in memory. Without `main();` at the bottom of the file, `npx tsx src/day2.ts` exits immediately with zero output and no error.
2. **Environment variables (`BASE_URL` vs. hardcoded URL):** If using `baseURL: process.env.BASE_URL`, ensure `BASE_URL=https://api.groq.com/openai/v1` exists in `.env`—otherwise `baseURL` is `undefined` and the OpenAI SDK attempts to hit `api.openai.com` with your Groq key.
3. **Low temperature for structured extraction:** Keep `temperature` at `0.1` or `0.2` when extracting structured JSON so the model adheres strictly to schema constraints rather than improvising.
4. **Type naming convention:** In TypeScript, use PascalCase for inferred types (`type Ticket = z.infer<typeof ticketSchema>;`) and camelCase for runtime schema instances (`ticketSchema`).

---

## 4. Working Implementation (`src/day2.ts`)

```ts
import dotenv from "dotenv";
import OpenAI from "openai";
import { z } from "zod";
import { zodResponseFormat } from "openai/helpers/zod";

dotenv.config({ override: true });

const client = new OpenAI({
  baseURL: process.env.BASE_URL || "https://api.groq.com/openai/v1",
  apiKey: process.env.GROQ_API_KEY,
});

const ticketSchema = z.object({
  title: z.string().describe("Title of the bug"),
  summary: z.string().describe("Short summary of the bug"),
  category: z.enum(["ui", "api", "auth", "performance", "other"]).describe("Category of the bug"),
  priority: z.enum(["P0", "P1", "P2", "P3"]).describe("P0 Most critical to P3 least critical"),
  reproducingSteps: z.array(z.string()).describe("Steps to reproduce the failure"),
  needsMoreInfo: z.boolean().describe("If you need more info to further understand the bug"),
});

type Ticket = z.infer<typeof ticketSchema>;

async function main() {
  const cliInput = process.argv.slice(2).join(" ").trim();
  const prompt =
    cliInput ||
    "Login button freezes on Chrome after entering valid credentials and shows a 500 error in the console.";

  try {
    const response = await client.chat.completions.create({
      model: "openai/gpt-oss-120b",
      temperature: 0.1,
      response_format: zodResponseFormat(ticketSchema, "ticket"),
      messages: [
        {
          role: "system",
          content: "You are a senior automation expert with 24+ years of experience.",
        },
        {
          role: "user",
          content: prompt,
        },
      ],
    });

    const rawResponse = response.choices[0]?.message.content ?? "{}";
    const ticketObject: Ticket = ticketSchema.parse(JSON.parse(rawResponse));

    console.log("\nValidated Ticket Object:\n", ticketObject);
    console.log(`\nTitle: ${ticketObject.title}`);
    console.log(`Category: ${ticketObject.category}`);
    console.log(`Priority: ${ticketObject.priority}`);
    console.log(`Summary: ${ticketObject.summary}`);
  } catch (error) {
    const errMessage = error instanceof Error ? error.message : String(error);
    console.error("Error parsing ticket:", errMessage);
    process.exitCode = 1;
  }
}

main();
```

---

## 5. How Day 2 Connects to Day 3 (Prompt Chaining)

Now that your TypeScript code can receive **guaranteed, strongly typed objects** from an LLM call instead of raw strings, you can feed the validated output of Step 1 directly into Step 2 (for example: only generating reproduction test scripts if `ticketObject.needsMoreInfo === false`, or escalating immediately if `ticketObject.priority === "P0"`). That is the foundation of **Day 3: Prompt Chaining**.

---

## 6. Quick Self-Check Questions for Revision
1. Why isn't a TypeScript `interface` alone enough to validate JSON coming back from an LLM API?
2. What does `z.infer<typeof ticketSchema>` do, and why is it better than writing a separate `type` manually?
3. What is the difference between `.parse()` and `.safeParse()` in Zod? *(Bonus to explore: `.safeParse()` returns `{ success: true, data }` or `{ success: false, error }` without throwing an exception.)*