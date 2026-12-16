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