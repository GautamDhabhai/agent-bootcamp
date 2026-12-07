import dotenv from 'dotenv'
import OpenAI from 'openai'

dotenv.config({ override: true });

const client = new OpenAI({
    apiKey: process.env.GROQ_API_KEY,
    baseURL: "https://api.groq.com/openai/v1",
});

async function main() {
    const cliInput: string = process.argv.slice(2).join(" ").trim();

    const prompt: string = cliInput || "Give a sarcastic response because you've gotten no prompt";

    const startTime = Date.now();
    let usage: OpenAI.Completions.CompletionUsage | null | undefined;

    try {
        const stream = await client.chat.completions.create({
            model: 'openai/gpt-oss-120b',
            temperature: 0.2,
            stream: true,
            stream_options: { include_usage: true },
            messages: [
                { role: "system", content: "You are a chill senior AI engineer who is responding to his junior, be concise, fun and succinit" },
                { role: "user", content: prompt }
            ]
        });

        process.stdout.write("\nResponse:\n");
        for await (const chunk of stream) {
            const content = await chunk.choices[0]?.delta?.content;
            if (content) {
                process.stdout.write(content);
            }
            if (chunk.usage) {
                usage = chunk.usage;
            }
        }

        const timeGoneBy = Date.now() - startTime;
        console.log("\n\n --Summary--")
        console.log(`Elapsed time: ${timeGoneBy}`);
        console.log(`Prompt tokens: ${usage?.prompt_tokens ?? "N/A"}`);
        console.log(`Completion tokens: ${usage?.completion_tokens ?? "N/A"}`);
        console.log(`Total tokens: ${usage?.total_tokens ?? "N/A"}`)

    }
    catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        console.error("\nError running Day 1 benchmark:", msg);
        process.exitCode = 1;
    }

}

main();
