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
