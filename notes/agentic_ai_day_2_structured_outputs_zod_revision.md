# Agentic AI -- Day 2 Revision Notes

## Structured Outputs, Zod Schemas, and TypeScript

These notes summarize the code walkthrough and the questions discussed
in this chat.

------------------------------------------------------------------------

## 1. Imports

``` typescript
import "dotenv/config";
import OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";
import { z } from "zod";
```

  -----------------------------------------------------------------------
  Import                              What it does
  ----------------------------------- -----------------------------------
  `dotenv/config`                     Loads environment variables from
                                      the `.env` file.

  `OpenAI`                            The OpenAI SDK class used to
                                      communicate with LLM APIs.

  `zodResponseFormat`                 Converts a Zod schema into a
                                      response format that the model can
                                      follow for structured output.

  `z`                                 The Zod library, used to define
                                      schemas and validate data.
  -----------------------------------------------------------------------

------------------------------------------------------------------------

## 2. Creating the LLM client

``` typescript
const client = new OpenAI({
  baseURL: "https://api.groq.com/openai/v1",
  apiKey: process.env.GROQ_API_KEY,
});
```

This creates an OpenAI SDK client configured to communicate with
**Groq's API**.

-   `baseURL`: Points the SDK to Groq's API endpoint.
-   `apiKey`: Supplies the Groq API key for authentication.
-   The OpenAI SDK is being used as the client library, but the requests
    go to Groq because of the custom `baseURL`.

------------------------------------------------------------------------

## 3. Defining a Zod schema

``` typescript
const BugReportSchema = z.object({
  title: z.string().describe("Short summary of the bug"),
  severity: z.enum(["low", "medium", "high", "critical"]),
  missingInfo: z.array(z.string()).describe("Questions or details still needed from the user"),
});
```

### What is a Zod object?

A **Zod object** defines the expected structure and data types of an
object, including its properties.

-   `title: z.string()` --- `title` must be a string.
-   `severity: z.enum([...])` --- `severity` must be one of `"low"`,
    `"medium"`, `"high"`, or `"critical"`.
-   `missingInfo: z.array(z.string())` --- `missingInfo` must be an
    array containing strings.
-   `.describe(...)` --- Adds a description to a schema field,
    explaining its purpose.

The Zod schema defines the structure we expect the LLM's response to
follow.

### Important distinction

-   `zodResponseFormat()` helps the model produce output in the required
    structured format.
-   Zod's `.parse()` method later validates the actual returned data at
    runtime.

These are related, but they are not the same operation.

------------------------------------------------------------------------

## 4. Inferring a TypeScript type from the schema

``` typescript
type BugReport = z.infer<typeof BugReportSchema>;
```

This derives an equivalent **TypeScript type** from the Zod schema.

Conceptually, TypeScript understands `BugReport` as:

``` typescript
type BugReport = {
  title: string;
  severity: "low" | "medium" | "high" | "critical";
  missingInfo: string[];
};
```

-   `BugReportSchema` is the **Zod schema**.
-   `BugReport` is the **TypeScript type inferred from that schema**.
-   `z.infer` does not validate, modify, or correct actual data at
    runtime. It derives a type for TypeScript's compile-time checking.

------------------------------------------------------------------------

## 5. The main function and requesting a completion

``` typescript
const completion = await client.chat.completions.create({
  model: "openai/gpt-oss-120b",
  temperature: 0.1,
  response_format: zodResponseFormat(BugReportSchema, "bug_report"),
  messages: [
    {
      role: "system",
      content: "Extract a structured bug report from the user's message.",
    },
    {
      role: "user",
      content: "Checkout button spins forever on mobile Safari when cart has 3 items.",
    },
  ],
});
```

### `client.chat.completions.create()`

This SDK method sends a chat-completion request to the LLM.

-   `model` --- Specifies which model should process the request.
-   `temperature` --- Controls randomness/variation in the model's
    output. A low value such as `0.1` generally encourages more
    consistent responses.
-   `messages` --- Supplies the conversation messages.
-   `response_format` --- Specifies the required structured response
    format.

### Understanding `response_format`

``` typescript
response_format: zodResponseFormat(BugReportSchema, "bug_report")
```

This tells the API/model to produce a structured response following the
`BugReportSchema`.

-   `BugReportSchema` --- Defines the expected fields and their
    constraints.
-   `"bug_report"` --- A name/label for the structured response format.

### Understanding the messages array

-   `role: "system"` --- Provides instructions that guide the model's
    behaviour.
-   `role: "user"` --- Contains the user's actual input or request.

Here, the system instruction asks the model to extract a structured bug
report from the user's message.

------------------------------------------------------------------------

## 6. Getting and parsing the model's response

``` typescript
const rawText = completion.choices[0]?.message.content ?? "{}";
const parsed: BugReport = BugReportSchema.parse(JSON.parse(rawText));
```

### Stage 1: Get the raw response text

-   Gets the response content from the first completion choice.
-   `?.` is optional chaining. It safely handles a missing value in the
    chain.
-   `?? "{}"` is a nullish-coalescing fallback. If the content is `null`
    or `undefined`, it uses the string `"{}"` instead.

**Important:** `"{}"` is only a fallback; it does not guarantee valid
data. Since the schema requires fields, parsing this empty object will
fail validation.

### Stage 2: Parse JSON, then validate with Zod

This performs two operations in order:

1.  `JSON.parse(rawText)` --- Converts the JSON-formatted string into a
    JavaScript value/object.
2.  `BugReportSchema.parse(...)` --- Validates that value against the
    Zod schema.

If the data does not match the schema, `.parse()` throws a Zod
validation error.

The `: BugReport` annotation tells TypeScript the expected type of
`parsed`. The schema's `.parse()` method also returns data typed
according to the schema.

### The logging statements

``` typescript
console.log("Severity:", parsed.severity);
console.log("Missing info:", parsed.missingInfo);
```

These print the validated severity and missing-information fields to the
console.

------------------------------------------------------------------------

## 7. Why use Zod if we already have TypeScript?

### TypeScript: compile-time type checking

TypeScript checks types while you write and compile your code. It can
show type errors in the editor, such as red squiggly underlines.

However, TypeScript types are erased when the code is compiled into
JavaScript. They do not automatically validate unknown data arriving at
runtime, such as an API response or an LLM response.

### Zod: runtime validation

Zod can validate actual data while the JavaScript program is running.

For example, imagine the model returns:

``` json
{
  "title": "Checkout bug",
  "severity": "extreme",
  "missingInfo": []
}
```

This is invalid according to our schema because `"extreme"` is not one
of the allowed severity values.

`BugReportSchema.parse(...)` will reject this data and throw a
validation error.

### Quick comparison

  -----------------------------------------------------------------------
  TypeScript                          Zod
  ----------------------------------- -----------------------------------
  Checks types at compile time.       Validates actual data at runtime.

  Helps catch mistakes while writing  Checks data received from external
  code.                               sources, such as APIs or LLMs.

  Types are erased from the compiled  Validation logic runs in the
  JavaScript.                         application.
  -----------------------------------------------------------------------

**Easy way to remember:** TypeScript checks your code; Zod checks your
actual data at runtime.

------------------------------------------------------------------------

## 8. Key terms -- quick revision

  -----------------------------------------------------------------------
  Term                                One-line meaning
  ----------------------------------- -----------------------------------
  Zod                                 A library for defining schemas and
                                      validating data at runtime.

  Zod object                          Defines the expected structure and
                                      types of an object.

  Zod schema                          The set of rules describing what
                                      valid data should look like.

  `z.infer`                           Derives a TypeScript type from a
                                      Zod schema.

  `zodResponseFormat`                 Adapts a Zod schema for use as the
                                      model's structured response format.

  `JSON.parse()`                      Converts a JSON string into a
                                      JavaScript value.

  `.parse()`                          Validates data against a Zod schema
                                      and throws if invalid.

  `response_format`                   Specifies the structured format
                                      expected from the model.

  `temperature`                       Controls the randomness/variation
                                      of model output.

  `?.`                                Optional chaining; safely accesses
                                      a property when an earlier value
                                      may be nullish.

  `??`                                Uses a fallback only when the
                                      left-hand value is `null` or
                                      `undefined`.
  -----------------------------------------------------------------------

------------------------------------------------------------------------

## 9. The overall flow

1.  Import the required libraries.
2.  Create an LLM client configured to use Groq.
3.  Define the expected bug-report structure with a Zod schema.
4.  Use `z.infer` to derive a TypeScript type from that schema.
5.  Send the system and user messages to the model.
6.  Use `zodResponseFormat` to request structured output matching the
    schema.
7.  Get the model's response text.
8.  Convert the JSON string into a JavaScript value using
    `JSON.parse()`.
9.  Validate the result using `BugReportSchema.parse()`.
10. Use the validated data in the application.

**Core takeaway:** The Zod schema defines the expected data structure,
`zodResponseFormat` helps obtain structured model output, and `.parse()`
validates the returned data at runtime.
