# Mini-Project 1: Spec → Risk → Self-Refining QA Matrix Pipeline

**Stack:** Node.js, TypeScript (`tsx`, strict mode), `openai` SDK, `zod`, `dotenv`, Groq API (`openai/gpt-oss-120b`)  
**Folder:** `src/mini-project-1/`  
**Patterns Combined:** Prompt Chaining + Deterministic Validation Gate (Day 3), Parallel Execution via `Promise.all` (Day 4), Evaluator-Optimizer Loop (Day 5), Structured Outputs with Zod (Day 2)

---

## 1. Big Picture: What This Project Does

Given a short one-line feature brief from the command line, the pipeline automatically produces a polished **Markdown engineering report** containing:

1. A structured **Feature Spec** (title, summary, user stories, testable edge cases)
2. **Risk & Dependency Flags** (security, data-integrity, UI-edge, performance, permissions)
3. A prioritized, normalized **QA Test Matrix** (`TC-01`, `TC-02`, ...)
4. An **Evaluator Summary** (score out of 100, pass/fail, missing coverage, fixes)
5. **Telemetry** (elapsed time per stage and iteration in milliseconds)

### Architecture Flowchart

```mermaid
flowchart TD
    A["CLI Args (brief, --out)"] --> B["parseArgs() in index.ts"]
    B --> C["Stage 1: runSpecStage(brief)"]
    C --> D["LLM: FeatureSpecSchema"]
    D --> E{"validateFeatureSpec()"}
    E -- "ok: false (1 retry)" --> F["LLM: Repair FeatureSpecSchema"]
    F --> G{"validateFeatureSpec()"}
    G -- "ok: false" --> H["throw Error (exitCode = 1)"]
    E -- "ok: true" --> I["Stage 2: runParallelAnalysis(spec)"]
    G -- "ok: true (sum elapsedTime)" --> I
    I --> J["Promise.all"]
    J --> K["LLM: RiskItemReportSchema"]
    J --> L["LLM: QaMatirxSchema"]
    L --> M["normalizeTestIDs() -> TC-01..TC-N"]
    M --> N["validateTestMatrixRefs() (warn if invalid)"]
    K --> O["Stage 3: optimizerLoop(spec, risks, tests)"]
    N --> O
    O --> P["Loop i = 1..MAX_ITERATIONS (3)"]
    P --> Q["LLM: EvaluationSchema"]
    Q --> R["Force passed = llmPassed && score >= 85"]
    R --> S{"isBetter?"}
    S -- "Yes" --> T["Update best snapshot"]
    S -- "No" --> U{"evaluation.passed?"}
    T --> U
    U -- "Yes" --> V["break loop"]
    U -- "No" --> W["LLM: QaMatirxSchema (optimizer)"]
    W --> X["normalizeTestIDs() -> next currentTests"]
    X --> P
    V --> Y["renderReport() -> Markdown string"]
    P -- "max iterations reached" --> Y
    Y --> Z["console.log(markdown) -> stdout"]
    Y --> AA{"outPath provided?"}
    AA -- "Yes" --> AB["writeReportFile(outPath, markdown) + stderr notice"]
    AA -- "No" --> AC["Done"]
```

---

## 2. File Map

| File | Responsibility | Key Exports |
| --- | --- | --- |
| `src/mini-project-1/llm.ts` | Loads `.env`, creates OpenAI-compatible Groq client, calls LLM with Zod JSON schema, parses & times response | `MODEL`, `createClient`, `stageResult`, `generateStructured` |
| `src/mini-project-1/schema.ts` | All Zod schemas, inferred TS types, deterministic validation gates, and test ID normalizer | `StorySchema`, `FeatureSpecSchema`, `RiskItemSchema`, `RiskItemReportSchema`, `QaTestCaseSchema`, `QaMatirxSchema`, `EvaluationSchema`, `GateReport`, `validateFeatureSpec`, `validateTestMatrixRefs`, `normalizeTestIDs` |
| `src/mini-project-1/stages.ts` | System prompts and the 3 orchestration stages (Chain + Gate, Parallel Fan-out, Evaluator-Optimizer Loop) | `runSpecStage`, `runParallelAnalysis`, `optimizerLoop` |
| `src/mini-project-1/render.ts` | Converts final pipeline data into a Markdown report string and optionally saves it to disk | `ReportInput`, `renderReport`, `writeReportFile` |
| `src/mini-project-1/index.ts` | CLI entry point: parses flags, runs Stages 1–3, renders Markdown, prints to `stdout`, writes file if `--out` given | *(entry point — no exports)* |

### TypeScript Config Gotchas (`tsconfig.json`)
Two strict compiler options directly shape the code in `index.ts`:
- **`noUncheckedIndexedAccess: true`** — `argv[i]` has type `string | undefined`, so `parseArgs` needs `if (arg === undefined) continue;`.
- **`exactOptionalPropertyTypes: true`** — `{ brief, outPath: undefined }` is not assignable to `{ brief: string; outPath?: string }`, so `parseArgs` uses `return outPath !== undefined ? { brief, outPath } : { brief };`.

---

## 3. Function-by-Function Reference

### A. `src/mini-project-1/llm.ts`

#### Module-level setup
- `dotenv.config({ override: true })` loads `.env` immediately when the file is imported, overriding any pre-existing shell variables with the same name.
- `MODEL = "openai/gpt-oss-120b"`.

#### 1. `createClient()`
- **Input:** none
- **What it does:** Creates a new `OpenAI` SDK client pointing at Groq's OpenAI-compatible API:
  - `baseURL`: `process.env.BASE_URL || "https://api.groq.com/v1"`
  - `apiKey`: `process.env.GROQ_API_KEY`
- **Output:** `OpenAI` client instance.

#### 2. `generateStructured<T>(schema, schemaName, systemPrompt, userPrompt)`
- **Inputs:**
  - `schema: z.ZodType<T>` — Zod schema defining the exact shape expected
  - `schemaName: string` — name passed to `zodResponseFormat` (e.g. `"feature_spec_schema"`)
  - `systemPrompt: string` — role/rules instructions
  - `userPrompt: string` — task payload
- **Step-by-step:**
  1. Records `startTime = performance.now()`.
  2. Calls `createClient()`.
  3. Calls `client.chat.completions.create(...)` with `temperature: 0.2`, `model: "openai/gpt-oss-120b"`, `response_format: zodResponseFormat(schema, schemaName)`, and the `[system, user]` messages.
  4. Extracts `rawResponse = response.choices[0]?.message.content`. Throws `Error("Response not found / Invalid response")` if empty/missing.
  5. Parses JSON and validates at runtime: `data = schema.parse(JSON.parse(rawResponse))`.
  6. Computes `elapsedTime = Math.round(performance.now() - startTime)`.
- **Output:** `Promise<{ data: T; elapsedTime: number }>`
  - Note: `T` is automatically inferred from `schema` (e.g. passing `FeatureSpecSchema` gives `data: FeatureSpec`).

---

### B. `src/mini-project-1/schema.ts`

#### Zod Schemas & Inferred Types

| Schema | Inferred Type | Exact Fields & Constraints |
| --- | --- | --- |
| `StorySchema` | `Story` | `id: string (min 1)`, `role: string (min 1)`, `goal: string (min 1)`, `edgeCases: string[]` |
| `FeatureSpecSchema` | `FeatureSpec` | `title: string (min 2)`, `summary: string (min 2)`, `stories: Story[] (min 2)` |
| `RiskItemSchema` | `RiskItem` | `id: string (min 1)`, `category: "auth" \| "data-integrity" \| "ui-edge" \| "performance" \| "permissions"`, `severity: "low" \| "medium" \| "high"`, `affectedStoryIds: string[] (min 1)`, `mitigation: string (min 1)` |
| `RiskItemReportSchema` | `RiskReport` | `risks: RiskItem[] (min 1)` |
| `QaTestCaseSchema` | `QaTestCase` | `id: string (min 1)`, `storyId: string (min 1)`, `type: "happy-path" \| "negative" \| "boundary"`, `title: string (min 1)`, `expected: string (min 1)` |
| `QaMatirxSchema` | `QaMatrix` | `qaTestCases: QaTestCase[] (min 1)` |
| `EvaluationSchema` | `Evaluation` | `score: number (min 0, max 100)`, `passed: boolean`, `missingCoverage: string[]`, `fixes: string[] (min 1)` |

- `GateReport`: `{ ok: boolean; reasons: string[] }`
- `BANNED_PLACEHOLDERS`: `["tbd", "lorem", "placeholder", "todo", "coming soon"]`

#### 3. `validateFeatureSpec(spec: FeatureSpec): GateReport`
Deterministic **hard gate** for Stage 1. Checks rules that JSON Schema alone cannot guarantee:
1. `spec.stories.length < 2` → pushes `"Number of stories should be more than 2"`.
2. Loops through each `story`:
   - Trims & lowercases `story.id` (`normalizedId`):
     - Empty → pushes `"ID should not be empty"`.
     - Already in `seenIDs` `Set` → pushes `"Duplicate ID has been found"`.
     - Otherwise adds to `seenIDs`.
   - `story.edgeCases.length === 0` → pushes `` `Story: ${story.id} must include at least one edge case` ``.
   - Checks combined lowercased text (`title`, `summary`, plus story fields) for any substring in `BANNED_PLACEHOLDERS`. If found → pushes `` `Banned Placeholder included: ${bannedWord}` ``.
- **Output:** `{ ok: reasons.length === 0, reasons }`
  - Example pass: `{ ok: true, reasons: [] }`
  - Example fail: `{ ok: false, reasons: ["Duplicate ID has been found", "Story: US-2 must include at least one edge case"] }`

#### 4. `validateTestMatrixRefs(spec: FeatureSpec, testCases: QaTestCase[]): GateReport`
Deterministic **soft gate** for Stage 2 (warns, does not throw):
1. Builds `validIds = new Set(spec.stories.map(s => s.id.trim().toLowerCase()))`.
2. For each `test`, checks whether `test.storyId.trim().toLowerCase()` is in `validIds`.
3. If missing → pushes `` `Test ${test.id} references unknown story id ${test.storyId}` ``.
- **Output:** `{ ok: reasons.length === 0, reasons }`

#### 5. `normalizeTestIDs(tests: QaTestCase[]): QaTestCase[]`
Rewrites every test case's `id` sequentially regardless of what the LLM returned:
- Index `0` → `"TC-01"`
- Index `1` → `"TC-02"`
- Index `9` → `"TC-10"`
- **Uses:** `String(index + 1).padStart(2, "0")`, leaving all other fields (`storyId`, `type`, `title`, `expected`) untouched via object spread `{ ...test, id: ... }`.
- **Output:** New `QaTestCase[]` array (does not mutate the input array).

---

### C. `src/mini-project-1/stages.ts`

Constants:
- `MAX_ITERATIONS = 3`
- `PASS_SCORE = 85`
- Prompts: `SPEC_SYSTEM_PROMPT`, `RISK_SYSTEM_PROMPT`, `QA_SYSTEM_PROMPT`, `EVAL_SYSTEM_PROMPT`, `OPTIMIZER_SYSTEM_PROMPT`

#### 6. `runSpecStage(brief: string)` (Stage 1: Prompt Chain + Validation Gate)
1. Calls `generateStructured(FeatureSpecSchema, "feature_spec_schema", SPEC_SYSTEM_PROMPT, brief)`.
2. Calls `validateFeatureSpec(featureSpec.data)`.
3. If `ok === true`: immediately returns `featureSpec` (`{ data: FeatureSpec, elapsedTime: number }`).
4. If `ok === false`: builds `UPDATED_USER_PROMPT` containing the original brief, failure reasons, and previous draft JSON, then makes **1 repair retry** call to `generateStructured`.
5. Validates the retry result:
   - Still `ok === false` → throws `Error("Feature file could not be generated due to the following reasons ...")`.
   - `ok === true` → adds original attempt time (`regenFeatureSpec.elapsedTime += featureSpec.elapsedTime`) and returns `regenFeatureSpec`.
- **Output:** `Promise<{ data: FeatureSpec; elapsedTime: number }>`

#### 7. `runParallelAnalysis(spec: FeatureSpec)` (Stage 2: Parallel Fan-out)
1. Starts `startTime = performance.now()`.
2. Launches **both LLM calls simultaneously** via `Promise.all`:
   - Risk analysis (`RiskItemReportSchema`, `RISK_SYSTEM_PROMPT`)
   - Initial QA matrix (`QaMatirxSchema`, `QA_SYSTEM_PROMPT`)
3. Because they run in parallel, total Stage 2 latency is `~max(riskMs, qaMs)` instead of `riskMs + qaMs`.
4. Normalizes QA test IDs with `normalizeTestIDs(qaResult.data.qaTestCases)`.
5. Runs `validateTestMatrixRefs(spec, normalizedTests)`. If `!refCheck.ok`, logs warnings via `console.warn` (does **not** throw or retry).
- **Output:**
  ```ts
  {
    risks: RiskReport["risks"],     // RiskItem[]
    tests: QaTestCase[],            // normalized TC-01..TC-N
    elapsedTime: number             // total wall-clock ms of Stage 2
  }
  ```

#### 8. `optimizerLoop(spec, risks, initialTests)` (Stage 3: Evaluator-Optimizer Loop)
1. Normalizes `initialTests` into `currentTests`.
2. Initializes `iterationTimes = []`, `best = null`, `iterationRun = 0`.
3. Runs `for (let i = 1; i <= MAX_ITERATIONS; i++)`:
   1. Sets `iterationRun = i` and records `iterStartTime = performance.now()`.
   2. Calls Evaluator LLM (`EvaluationSchema`, `EVAL_SYSTEM_PROMPT`) with `spec`, `risks`, and `currentTests`.
   3. **Enforces deterministic pass gate:**
      ```ts
      const evaluation: Evaluation = {
        ...evalResult.data,
        passed: evalResult.data.passed && evalResult.data.score >= PASS_SCORE,
      };
      ```
      So a run only passes when **both** the LLM returns `passed: true` **and** `score >= 85`.
   4. Checks if this draft is the new best (`isBetter`):
      - `!best` (iteration 1 always sets `best`), **OR**
      - `evaluation.score > best.evaluation.score`, **OR**
      - Same score **and** strictly fewer `missingCoverage` items (`evaluation.missingCoverage.length < best.evaluation.missingCoverage.length`).
   5. If `isBetter`, snapshots `{ tests: currentTests, evaluation, iteration: i }` into `best`.
   6. If `evaluation.passed` is `true`, pushes `Math.round(performance.now() - iterStartTime)` into `iterationTimes` and **`break`s** (skips calling the optimizer LLM).
   7. Otherwise calls Optimizer LLM (`QaMatirxSchema`, `OPTIMIZER_SYSTEM_PROMPT`) with valid story IDs, `currentTests`, `missingCoverage`, and `fixes`.
   8. Replaces `currentTests = normalizeTestIDs(optResult.data.qaTestCases)` and pushes iteration time into `iterationTimes`.
4. After loop: if `!best`, throws `Error("QA optimizer loop didnt produce an evaluation")`.
- **Output:**
  ```ts
  {
    tests: QaTestCase[],            // best draft seen (not necessarily last)
    evaluation: Evaluation,         // evaluation matching best draft
    iterationRun: number,           // total iterations executed (1..3)
    bestIteration: number,          // which iteration produced `best`
    iterationTimes: number[]        // elapsed ms per iteration
  }
  ```

---

### D. `src/mini-project-1/render.ts`

#### 9. `escapePipes(value: string): string` (private helper)
- Replaces `|` with `\|` (so text never breaks Markdown table columns).
- Collapses any whitespace/newlines (`/\s+/g`) into a single space.
- Trims leading/trailing spaces.
- **Example:** `"a | b\n  c "` → `"a \\| b c"`

#### 10. `renderReport(input: ReportInput): string`
Pure function — no side effects or I/O. Builds an array of Markdown lines covering:
1. `# ${spec.title}`, `**Brief:** ...`, `**Summary:** ...`
2. `## User Stories & Edge Cases` (`### US-1: As a ..., I want to ...` + `- Edge case: ...`)
3. `## Risk & Dependency Flags` (or `"No risk flags reported."` if empty)
4. `## Prioritized QA Test Matrix` (Markdown table, every cell passed through `escapePipes`)
5. `## Evaluator Summary` (Best Score `X/100`, Passed `Yes`/`No`, Missing Coverage or `None`, Fixes Noted or `None`)
6. `## Telemetry` (rounded ms for Stage 1, Stage 2, each Stage 3 iteration, and Total)
- **Output:** Single Markdown `string` joined with `"\n"`.

#### 11. `writeReportFile(outPath: string, markdown: string): void`
1. Gets parent directory via `dirname(outPath)`.
2. If `dir && dir !== "."`, creates missing directories with `mkdirSync(dir, { recursive: true })`.
3. Writes `markdown` as UTF-8 via `writeFileSync(outPath, markdown, "utf8")`.
- **Output:** `void` (creates/overwrites file on disk).

---

### E. `src/mini-project-1/index.ts`

#### 12. `parseArgs(argv: string[]): CliArgs`
Parses `process.argv.slice(2)`:
- `--out path/to/file.md` → sets `outPath`, skips next element (`i++`). Throws if no next arg.
- `--out=path/to/file.md` → slices after `"--out="`, trims. Throws if empty.
- Anything else → pushed into `briefParts`.
- `brief = briefParts.join(" ").trim() || DEFAULT_BRIEF`.
- **Output:** `{ brief, outPath }` if `outPath !== undefined`, else `{ brief }`.

#### 13. `main(): Promise<void>`
1. Captures `totalStart = performance.now()`.
2. Calls `parseArgs(process.argv.slice(2))`.
3. Runs `runSpecStage(brief)` → `runParallelAnalysis(specResult.data)` → `optimizerLoop(specResult.data, analysisResult.risks, analysisResult.tests)`.
4. Computes `totalMs = performance.now() - totalStart`.
5. Calls `renderReport(...)`.
6. Prints Markdown to **`stdout`** (`console.log(markdown)`).
7. If `outPath` is defined, calls `writeReportFile(outPath, markdown)` and prints `Saved report to ${outPath}` to **`stderr`** (`console.error`) so `stdout` stays pure Markdown (safe for piping `> report.md`).

#### Error Handling
`main().catch(...)` extracts `err instanceof Error ? err.message : String(err)`, logs `Error: ${message}` to `stderr`, and sets `process.exitCode = 1`.

---

## 4. Complete End-to-End Dry Run

Suppose we run:

```bash
npx tsx src/mini-project-1/index.ts --out out/login.md "Email and password login with lockout after 5 failed attempts and a forgot-password reset link"
```

### Step 0: `parseArgs(process.argv.slice(2))`
- **Input `argv`:**
  ```js
  ["--out", "out/login.md", "Email and password login with lockout after 5 failed attempts and a forgot-password reset link"]
  ```
- Loop trace:
  - `i = 0`: `arg === "--out"` → `next = "out/login.md"` → `outPath = "out/login.md"`, `i++` (now `1`).
  - `i = 2`: `arg = "Email and password ..."` → pushed to `briefParts`.
- **Output:**
  ```js
  {
    brief: "Email and password login with lockout after 5 failed attempts and a forgot-password reset link",
    outPath: "out/login.md"
  }
  ```

---

### Step 1: `runSpecStage(brief)` (Stage 1)
- Calls `generateStructured(FeatureSpecSchema, "feature_spec_schema", SPEC_SYSTEM_PROMPT, brief)`.
- **Raw return from `generateStructured`:**
  ```js
  {
    data: {
      title: "Email and Password Authentication with Lockout and Password Reset",
      summary: "Implement login using email/password with a lockout after five consecutive failed attempts and provide a secure forgot-password reset workflow.",
      stories: [
        {
          id: "US-1",
          role: "User",
          goal: "Log in with email and password, and be temporarily locked out after five consecutive failed attempts to protect the account.",
          edgeCases: [
            "Submit empty email and password fields",
            "Use an invalid email format",
            "Enter incorrect password five times and verify lockout"
          ]
        },
        {
          id: "US-2",
          role: "User",
          goal: "Request a password reset via a forgot-password link and successfully set a new password.",
          edgeCases: [
            "Submit empty email for reset request",
            "Use an email not associated with any account",
            "Click an expired reset token link"
          ]
        }
      ]
    },
    elapsedTime: 1186
  }
  ```
- Calls `validateFeatureSpec(featureSpec.data)`:
  - `stories.length` is `2` (not `< 2`) ✅
  - `US-1` unique & non-empty, `edgeCases.length = 3` ✅
  - `US-2` unique & non-empty, `edgeCases.length = 3` ✅
  - No banned placeholders (`tbd`, `lorem`, `placeholder`, `todo`, `coming soon`) ✅
  - **Gate output:** `{ ok: true, reasons: [] }`
- *(What if it had failed? Suppose `US-2` had `edgeCases: []` and duplicate id `"US-1"`:)*
  - `validateFeatureSpec` returns `{ ok: false, reasons: ["Duplicate ID has been found", "Story: US-2 must include at least one edge case"] }`.
  - `runSpecStage` builds `UPDATED_USER_PROMPT` with the original brief, those reasons, and `JSON.stringify(featureSpec.data, null, 2)`.
  - Calls `generateStructured` a second time, re-validates. If `ok === true`, sets `regenFeatureSpec.elapsedTime += featureSpec.elapsedTime` and returns it. If still `ok === false`, throws `Error` and exits with code `1`.
- **Stage 1 Output (`specResult`):** `{ data: FeatureSpec, elapsedTime: 1186 }`

---

### Step 2: `runParallelAnalysis(specResult.data)` (Stage 2)
Both calls start **at the same time** inside `Promise.all`:

- **Branch A (`riskResult`):**
  ```js
  {
    data: {
      risks: [
        {
          id: "R-1",
          category: "auth",
          severity: "high",
          affectedStoryIds: ["US-1"],
          mitigation: "Enforce server-side lockout counters with atomic updates and store timestamps..."
        },
        {
          id: "R-2",
          category: "auth",
          severity: "high",
          affectedStoryIds: ["US-2"],
          mitigation: "Generate single-use, cryptographically random reset tokens with short TTL..."
        }
      ]
    },
    elapsedTime: 1420
  }
  ```
- **Branch B (`qaResult`):** LLM returned arbitrary IDs like `"T1"`, `"T2"`, `"T3"`, ...
  ```js
  {
    data: {
      qaTestCases: [
        { id: "T1", storyId: "US-1", type: "happy-path", title: "Login with valid email and password", expected: "User is authenticated..." },
        { id: "T2", storyId: "US-1", type: "negative", title: "Submit empty email and password fields", expected: "Validation errors..." },
        { id: "T3", storyId: "US-2", type: "happy-path", title: "Request reset and set new password", expected: "User can log in with new password" }
      ]
    },
    elapsedTime: 1587
  }
  ```
- `normalizeTestIDs(qaResult.data.qaTestCases)` rewrites IDs:
  - `"T1"` → `"TC-01"`, `"T2"` → `"TC-02"`, `"T3"` → `"TC-03"`.
- `validateTestMatrixRefs(spec, normalizedTests)`:
  - `validIds = Set { "us-1", "us-2" }`.
  - All `storyId`s match → returns `{ ok: true, reasons: [] }`.
  - *(If a test had `storyId: "US-99"`, it would return `{ ok: false, reasons: ["Test TC-03 references unknown story id US-99"] }` and print a `console.warn`, continuing execution.)*
- **Stage 2 Output (`analysisResult`):**
  ```js
  {
    risks: [ /* R-1, R-2, ... */ ],
    tests: [ /* TC-01, TC-02, TC-03, ... */ ],
    elapsedTime: 1587   // ~max(1420, 1587), NOT 1420 + 1587 = 3007!
  }
  ```

---

### Step 3: `optimizerLoop(spec, risks, initialTests)` (Stage 3)
`MAX_ITERATIONS = 3`, `PASS_SCORE = 85`.  
Starts with `currentTests = [TC-01, TC-02, TC-03, ...]`, `best = null`, `iterationTimes = []`.

#### Iteration 1 (`i = 1`, `iterationRun = 1`)
1. Evaluator LLM scores `currentTests`:
   ```js
   evalResult.data = {
     score: 72,
     passed: false,
     missingCoverage: [
       "No test for concurrent failed login attempts racing on lockout counter",
       "No test for reusing an already-used password reset token"
     ],
     fixes: [
       "Add a boundary test for concurrent failed logins",
       "Add a negative test for reset token reuse"
     ]
   }
   ```
2. Deterministic pass check:
   - `passed = false && (72 >= 85)` → **`false`**.
3. `isBetter` check:
   - `!best` is `true` → saves `best = { tests: currentTests, evaluation, iteration: 1 }`.
4. `if (evaluation.passed)` → `false` (does **not** break).
5. Calls Optimizer LLM with `Valid Story IDs: US-1, US-2`, `currentTests`, `missingCoverage`, and `fixes`.
   - Returns expanded array of tests including the two missing cases.
6. `currentTests = normalizeTestIDs(optResult.data.qaTestCases)` → `TC-01` .. `TC-17`.
7. Pushes duration into `iterationTimes` (e.g. `[5598]`).

#### Iteration 2 (`i = 2`, `iterationRun = 2`)
1. Evaluator LLM scores the refined 17 tests:
   ```js
   evalResult.data = {
     score: 92,
     passed: true,
     missingCoverage: [],
     fixes: ["Add a test case for admin-initiated unlock of a locked account to ensure manual reset works"]
   }
   ```
2. Deterministic pass check:
   - `passed = true && (92 >= 85)` → **`true`**.
   - *(Compare with the old bug: before fixing `EvaluationSchema` and line 114, `score` was clamped to `1–10`, so the model returned `9` with `passed: true`, and `evaluation.passed || evaluation.score >= 85` broke early and printed `9/100` with `Passed: Yes`!)*
3. `isBetter` check:
   - `92 > 72` → `true` → updates `best = { tests: currentTests (17 tests), evaluation, iteration: 2 }`.
4. `if (evaluation.passed)` → `true`!
   - Pushes `Math.round(performance.now() - iterStartTime)` into `iterationTimes`.
   - Executes **`break`** (skips Iteration 3 and skips calling Optimizer LLM again).

- **Stage 3 Output (`loopResult`):**
  ```js
  {
    tests: [ /* 17 normalized tests from Iteration 2 */ ],
    evaluation: {
      score: 92,
      passed: true,
      missingCoverage: [],
      fixes: ["Add a test case for admin-initiated unlock of a locked account to ensure manual reset works"]
    },
    iterationRun: 2,
    bestIteration: 2,
    iterationTimes: [5598, 26607]
  }
  ```

---

### Step 4: `renderReport(...)`
- Receives all outputs plus telemetry (`stage1Ms`, `stage2Ms`, `stage3IterationMs`, `totalMs`).
- **Output (`markdown`):** Complete Markdown string with:
  - `# Email and Password Authentication with Lockout and Password Reset`
  - `## User Stories & Edge Cases` (`US-1`, `US-2`)
  - `## Risk & Dependency Flags` (`R-1`, `R-2`, ...)
  - `## Prioritized QA Test Matrix` (table `TC-01` .. `TC-17`)
  - `## Evaluator Summary` (`Best Score: 92/100 (iteration 2 of 2)`, `Passed: Yes`, `Missing Coverage: None`, `Fixes Noted: ...`)
  - `## Telemetry` table

---

### Step 5: Output & File Write
1. `console.log(markdown)` writes the full Markdown report to **`stdout`**.
2. Because `outPath` is `"out/login.md"`, calls `writeReportFile("out/login.md", markdown)`:
   - `dirname("out/login.md")` → `"out"`
   - `mkdirSync("out", { recursive: true })` (ensures `out/` exists)
   - `writeFileSync("out/login.md", markdown, "utf8")`
3. `console.error("Saved report to out/login.md")` prints status to **`stderr`**.

---

## 5. One-Glance Data Flow Table

| Step | Function | Key Input | Key Output | LLM Calls |
| --- | --- | --- | --- | --- |
| 0 | `parseArgs` | `process.argv.slice(2)` | `{ brief, outPath? }` | 0 |
| 1 | `runSpecStage` | `brief: string` | `{ data: FeatureSpec, elapsedTime }` | 1 (or 2 on retry) |
| 2 | `runParallelAnalysis` | `spec: FeatureSpec` | `{ risks, tests (TC-01..), elapsedTime }` | 2 (parallel) |
| 3 | `optimizerLoop` | `spec, risks, initialTests` | `{ tests, evaluation, iterationRun, bestIteration, iterationTimes }` | 1–6 (eval + optional opt × up to 3) |
| 4 | `renderReport` | `ReportInput` | `markdown: string` | 0 |
| 5 | `writeReportFile` | `outPath, markdown` | `void` (writes file) | 0 |

---

## 6. Subtle Bugs & Cleanup Ideas Spotted in the Current Code

These don't stop the project from running, but are worth knowing when reviewing or extending it:

1. **Double-counted optimizer time (`stages.ts`, line 142):**
   ```ts
   iterationTimes.push(Math.round(performance.now() - iterStartTime) + optResult.elapsedTime)
   ```
   `performance.now() - iterStartTime` **already includes** `optResult.elapsedTime`, so adding it again inflates non-passing iteration times. You can actually see this in `out/login.md`: `1186 + 1587 + 5598 + 26607 = 34978 ms`, which is *higher* than the reported `Total: 33081 ms`!
   - **Fix:** Remove `+ optResult.elapsedTime`.

2. **Last optimizer draft is never evaluated (`stages.ts`, lines 130–141):**
   On iteration `i === MAX_ITERATIONS` (`3`), if it hasn't passed, the loop still pays for an optimizer LLM call whose output overwrites `currentTests` — and then the loop exits without ever evaluating it or updating `best`.
   - **Fix:** Add `if (i === MAX_ITERATIONS) break;` right before calling `optResult`.

3. **Duplicate placeholder warnings (`schema.ts`, lines 96–102):**
   `bannedPlaceholdersCheckArray` accumulates across stories and runs *inside* the `for (let story of spec.stories)` loop, so a banned word in `spec.title` or `US-1` gets reported once per remaining story.
   - **Fix:** Build the combined text array inside the loop and run the `BANNED_PLACEHOLDERS` check once **after** the loop. Also change line 77's message from `"more than 2"` to `"at least 2"`.

4. **Unused/typoed minor details:**
   - `stages.ts`: unused imports `functionTool` (line 1), `RiskItemSchema` (line 11), `QaTestCaseSchema` (line 12).
   - `schema.ts`: `QaMatirxSchema` typo (`Matirx` → `Matrix`).
   - `llm.ts`: unused `stageResult<T>` interface (line 20); `MODEL` constant (line 8) isn't reused on line 31; `createClient()` is called on every request instead of once.
