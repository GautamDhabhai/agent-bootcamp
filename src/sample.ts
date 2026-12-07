import dotenv from "dotenv"
import OpenAI from 'openai'

dotenv.config({ override: true });

const client = new OpenAI({
    baseURL: "https://api.groq.com/openai/v1",
    apiKey: process.env.GROQ_API_KEY,
});

async function run() {
    const response = await client.chat.completions.create({
        model: "openai/gpt-oss-120b",
        temperature: 0.1,
        messages: [
            { role: "system", content: "You are a senior AI expert" },
            { role: "user", content: "Explain what agentic AI is in 2 sentences" }
        ]

    });
    console.log(response.choices[0]?.message.content);
    console.log(`Token useage: ${response.usage?.total_tokens}`);
}

run();


