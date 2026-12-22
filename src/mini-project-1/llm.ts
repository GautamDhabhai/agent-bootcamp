import OpenAI from 'openai';
import z from 'zod';
import { zodResponseFormat } from 'openai/helpers/zod';
import dotenv from 'dotenv';

dotenv.config({override: true});

export const MODEL = "openai/gpt-oss-120b"


export function createClient() {
    const client = new OpenAI({
        baseURL: process.env.BASE_URL || "https://api.groq.com/v1",
        apiKey: process.env.GROQ_API_KEY
    });

    return client;
}

export interface stageResult<T>  {
    data: T,
    durationMs: number
}

export async function generateStructured<T>(schema: z.ZodType<T>, schemaName: string, systemPrompt: string, userPrompt: string) {
    let startTime = performance.now();
    const client =  createClient();

    let response = await client.chat.completions.create({
        temperature: 0.2,
        model: "openai/gpt-oss-120b",
        response_format: zodResponseFormat(schema, schemaName),
        messages: [
            {
            "role": "system", "content": systemPrompt
        },
        {
            "role": "user", "content": userPrompt
        }
        ]
    })

    let rawResponse = response.choices[0]?.message.content;
    if(!rawResponse) {
        throw new Error("Response not found / Invalid response")
    }
    let data =  schema.parse(JSON.parse(rawResponse));
    let elapsedTime = Math.round(performance.now() - startTime);

    return {data, elapsedTime};
    

}