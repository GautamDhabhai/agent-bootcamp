# Day 1: Raw LLM Calls, Streaming, Token Metrics & CLI Setup

**Date Completed:** Day 1 of 21  
**Stack:** Node.js, TypeScript (`tsx`), `openai` SDK, Groq API (`openai/gpt-oss-120b`), `dotenv`  
**Code File:** `src/day1.ts`

---

## 1. Big Picture: What We Built & Why It Matters

Before building autonomous agents or multi-step workflows, you need complete control over a single LLM call without framework magic hiding what happens over the network.

In Day 1, we built a **CLI LLM Benchmark & Streamer** that:
1. Accepts a dynamic prompt from the terminal (with a safe fallback if none is passed).
2. Streams tokens live to the terminal as the model generates them (instead of freezing until the full paragraph completes).
3. Tracks end-to-end latency in milliseconds and captures exact input/output token usage from the final stream chunk.
4. Handles network/API failures cleanly without crashing with an unhandled promise rejection.

---

## 2. Project & Environment Setup

### Folder Structure
```text
ts-agent-bootcamp/
├── .env              # Stores GROQ_API_KEY and BASE_URL (never commit to Git)
├── .gitignore        # Ignores node_modules and .env
├── package.json      # Dependencies and scripts
├── tsconfig.json     # TypeScript compiler configuration
├── notes/
│   └── day-01.md     # Revision notes
└── src/
    └── day1.ts       # Day 1 implementation
```

### Key Packages Installed
* `openai`: Official OpenAI Node/TypeScript SDK. Because Groq exposes an OpenAI-compatible REST interface, pointing `baseURL` to `https://api.groq.com/openai/v1` lets us use the exact same SDK across the entire bootcamp.
* `dotenv`: Loads environment variables from `.env` into `process.env` at runtime.
* `tsx` (devDependency): Executes `.ts` files directly (`npx tsx src/day1.ts`) without requiring a manual `tsc` build step first.

---

## 3. Core Concepts Explained in Depth

### A. Message Roles (`system`, `user`, `assistant`)
Every chat completion request takes an ordered `messages` array:
* **`system`**: Sets the model's persona, rules, formatting boundaries, and behavioral constraints. It carries the highest priority.
* **`user`**: The actual task, question, or input provided by the user or calling application.
* **`assistant`**: Previous responses from the model (used when maintaining multi-turn conversation history or few-shot examples).

### B. Temperature (`0.0` to `2.0`)
`temperature` controls randomness in token selection:
* **Low (`0.0` – `0.2`)**: Deterministic, focused, factual, and consistent. Essential for extraction, classification, routing, and tool calling.
* **High (`0.7` – `1.0+`)**: More varied and creative phrasing. Useful for brainstorming or writing, but risky when code expects predictable structure.

### C. Streaming (`stream: true`) vs. Non-Streaming
* **Non-streaming (`stream: false`, default):** The server generates the entire response before sending a single HTTP payload back. Good for background data processing, slow UX for humans waiting on long text.
* **Streaming (`stream: true`):** The server sends Server-Sent Events (SSE) incrementally as tokens are generated.
  * In a non-streaming response, text lives at `response.choices[0]?.message.content`.
  * In a **streaming** response, incremental text lives at `chunk.choices[0]?.delta?.content` (*delta* = the new text fragment since the previous chunk).

### D. Capturing Token Usage in a Stream (`stream_options`)
By default, streaming chunks only carry text deltas and omit token metrics. Passing:
```ts
stream_options: { include_usage: true }
```
instructs the API to emit a final summary chunk at the end of the stream containing `chunk.usage` (`prompt_tokens`, `completion_tokens`, `total_tokens`).

Why track tokens from Day 1?
* **Cost & Latency:** Input tokens (`prompt_tokens`) and output tokens (`completion_tokens`) directly determine latency and API billing.
* **Context Engineering (Week 2):** Knowing how fast `prompt_tokens` grow across multi-step agent loops is how you detect "context bloat" and decide when to summarize or prune history.

---

## 4. Line-by-Line Syntax & Node.js Mechanics

### 1. Reading CLI Arguments (`process.argv`)
```ts
const cliInput = process.argv.slice(2).join(" ").trim();
const prompt = cliInput || "Default fallback prompt";
```
* `process.argv` is an array containing the command-line tokens used to launch Node:
  * `[0]`: Path to the Node executable
  * `[1]`: Path to the script (`src/day1.ts`)
  * `[2...]`: Every word typed after the filename
* `.slice(2)` removes the first two system paths.
* `.join(" ")` combines the remaining words back into a single string.
* `.trim()` strips accidental leading/trailing whitespace.
* `||` provides a safe default prompt when the user runs `npx tsx src/day1.ts` with no extra text.

### 2. `process.stdout.write()` vs. `console.log()`
* `console.log(text)` prints to **standard output (`stdout`)** and **automatically appends a newline (`\n`)**. Calling `console.log` inside a token stream breaks a single sentence across dozens of lines.
* `process.stdout.write(text)` writes raw characters directly to `stdout` **without adding a newline**, allowing streamed chunks to assemble seamlessly on the terminal.

### 3. Asynchronous Iteration (`for await ... of`)
```ts
for await (const chunk of stream) {
  const content = chunk.choices[0]?.delta?.content;
  if (content) {
    process.stdout.write(content);
  }
  if (chunk.usage) {
    usage = chunk.usage;
  }
}
```
* Because chunks arrive asynchronously over time from the network, `for await (const chunk of stream)` pauses cleanly between chunks until the next packet arrives, exiting automatically when the stream closes.
* Optional chaining (`?.`) prevents `TypeError` crashes on metadata/control chunks where `delta` or `content` is empty.

### 4. Defensive Error Handling (`try / catch`, `instanceof`, `stderr`, `exitCode`)
```ts
catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error("\nError running Day 1 benchmark:", message);
  process.exitCode = 1;
}
```
* **`error instanceof Error`**: In JavaScript/TypeScript, `throw` is not restricted to `Error` objects—a library or script can throw a raw string or plain object. Checking `instanceof Error` guarantees `.message` exists before accessing it; otherwise `String(error)` converts the thrown value safely.
* **`console.error(...)`**: Writes to **standard error (`stderr`)** rather than `stdout`, keeping error diagnostics separate from normal program output.
* **`process.exitCode = 1`**: Marks the process exit status as non-zero (failure) without abruptly killing pending I/O buffers the way `process.exit(1)` does.

---

## 5. Reference Implementation (`src/day1.ts`)

```ts
import "dotenv/config";
import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "https://api.groq.com/openai/v1",
  apiKey: process.env.GROQ_API_KEY,
});

async function main() {
  const cliInput = process.argv.slice(2).join(" ").trim();
  const prompt =
    cliInput || "Give me 3 edge cases for a login form in one short paragraph each.";

  const startTime = Date.now();
  let usage: OpenAI.Completions.CompletionUsage | null | undefined;

  try {
    const stream = await client.chat.completions.create({
      model: "openai/gpt-oss-120b",
      temperature: 0.2,
      stream: true,
      stream_options: { include_usage: true },
      messages: [
        {
          role: "system",
          content: "You are a concise, practical senior software engineer.",
        },
        {
          role: "user",
          content: prompt,
        },
      ],
    });

    process.stdout.write("\nResponse:\n");

    for await (const chunk of stream) {
      const content = chunk.choices[0]?.delta?.content;
      if (content) {
        process.stdout.write(content);
      }

      if (chunk.usage) {
        usage = chunk.usage;
      }
    }

    const elapsedMs = Date.now() - startTime;

    console.log("\n\n--- Summary ---");
    console.log(`Latency: ${elapsedMs} ms`);
    console.log(`Prompt tokens: ${usage?.prompt_tokens ?? "N/A"}`);
    console.log(`Completion tokens: ${usage?.completion_tokens ?? "N/A"}`);
    console.log(`Total tokens: ${usage?.total_tokens ?? "N/A"}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("\nError running Day 1 benchmark:", message);
    process.exitCode = 1;
  }
}

main();
```

---

## 6. Quick Self-Check Questions for Revision
1. Why do we read `chunk.choices[0]?.delta?.content` during streaming instead of `message.content`?
2. What happens if you omit `stream_options: { include_usage: true }` when `stream: true` is enabled?
3. Why is `process.exitCode = 1` preferred over `process.exit(1)` inside a `catch` block?