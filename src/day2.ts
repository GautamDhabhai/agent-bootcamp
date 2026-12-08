//understanding structured outputs ny llm and zod schema validation
import dotenv from 'dotenv';
import OpenAI from 'openai';
import z from 'zod';
import { zodResponseFormat } from 'openai/helpers/zod';

dotenv.config({ override: true });

const client = new OpenAI({
    baseURL: "https://api.groq.com/openai/v1",
    apiKey: process.env.GROQ_API_KEY
});

const ticketSchema = z.object({
    title: z.string().describe("Title of the bug"),
    summary: z.string().describe("Short summary of the bug"),
    category: z.enum(["ui", "api", "auth", "performance", "other"]).describe("Category of the bug"),
    priority: z.enum(["P0", "P1", "P2", "P3"]).describe("P0 Most critical to P3 leaast critical"),
    reproducingSteps: z.array(z.string()).describe("Steps to reproduce the failure"),
    needsMoreInfo: z.boolean().describe("If you need more info to further understand the bug")
})

type ticket = z.infer<typeof ticketSchema>;

async function main() {
    let cliInput = process.argv.slice(2).join(" ");
    const prompt = cliInput || "Login button freezes on Chrome after entering valid credentials and shows a 500 error in the console.";

    try {
        const response = await client.chat.completions.create({
            model: "openai/gpt-oss-120b",
            temperature: 0.1,
            response_format: zodResponseFormat(ticketSchema, "ticket"),
            messages: [
                { role: "system", content: "You are a senior automation expert with 24+ years of experience" },
                { role: "user", content: prompt }
            ]
        });

        const rawResponse = response.choices[0]?.message.content ?? "{}";
        const ticketObject: ticket = ticketSchema.parse(JSON.parse(rawResponse));
        console.log(typeof ticketObject);
        console.log("\n\n", ticketObject);
        console.log(`\n Title: ${ticketObject.title}`);
        console.log(`\n Category: ${ticketObject.category}`);
        console.log(`\n Priority: ${ticketObject.priority}`);
        console.log(`Summary ${ticketObject.summary}`);

    }
    catch (error) {
        const errMessage = error instanceof Error ? error.message : String(error)
        console.error(errMessage);
        process.exitCode = 1;
    }
}

main();

