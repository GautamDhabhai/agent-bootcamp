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
