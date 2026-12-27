import { NextResponse } from 'next/server';
import { GoogleGenAI } from '@google/genai';
import { generateOfflineRoadmap } from '@/lib/offline-engine';
import { applyRateLimit } from '@/lib/rate-limit';

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY || "mock-key",
});

function hasValidGeminiKey(): boolean {
  const key = process.env.GEMINI_API_KEY;
  return Boolean(
    key &&
      key !== "your_api_key_here" &&
      key !== "your_gemini_api_key_here" &&
      key !== "mock-key"
  );
}

export async function POST(req: Request) {
  const limited = applyRateLimit(req, { namespace: "roadmap", limit: 10, windowMs: 60_000 });
  if (limited) return limited;

  let body: Record<string, unknown> | null = null;
  try {
    body = await req.json();
    const inputs = {
      age: Number(body?.age || 20),
      isStudent: Boolean(body?.isStudent),
      monthlyIncome: Number(body?.monthlyIncome || 0),
      monthlyExpenses: Number(body?.monthlyExpenses || 0),
      savingsGoal: Number(body?.savingsGoal || 0),
      financialGoal: String(body?.financialGoal || "Learn budgeting"),
    };

    if (!hasValidGeminiKey()) {
      return NextResponse.json({
        ...generateOfflineRoadmap(inputs),
        source: "offline",
      });
    }

    const prompt = `Generate a 4-week personalized financial roadmap for a ${inputs.age}-year-old ${inputs.isStudent ? 'student' : 'non-student'} with a monthly income of ₦${inputs.monthlyIncome}, monthly expenses of ₦${inputs.monthlyExpenses}, savings goal of ₦${inputs.savingsGoal}, and primary financial goal: "${inputs.financialGoal}".`;

    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      config: {
        responseMimeType: 'application/json',
        systemInstruction: `You are an expert financial advisor. Create a personalized 4-week financial learning and growth roadmap based on the user's details.
Return ONLY a JSON object with:
{
  "title": "Roadmap title",
  "weeks": [
    {
      "weekNumber": 1,
      "title": "Week 1: Week Title",
      "goal": "Week 1 goal description",
      "learningRecommendation": "Recommended topic/article to learn",
      "tasks": [{ "id": "w1_t1", "text": "Task 1 text", "completed": false }]
    }
  ]
}
Each week must have 2-4 realistic, actionable tasks with unique IDs like 'wX_tY' and completed: false. Culturally relevant to Nigeria (mentioning ₦ where relevant).`,
      },
    });

    const parsedData = JSON.parse(response.text || '{}');
    if (!parsedData.title || !Array.isArray(parsedData.weeks)) {
      throw new Error("Invalid output format from model");
    }

    return NextResponse.json({ ...parsedData, source: "gemini" });
  } catch (error) {
    console.error("Roadmap API Error:", error);
    if (body) {
      return NextResponse.json({
        ...generateOfflineRoadmap({
          age: Number(body.age || 20),
          isStudent: Boolean(body.isStudent),
          monthlyIncome: Number(body.monthlyIncome || 0),
          monthlyExpenses: Number(body.monthlyExpenses || 0),
          savingsGoal: Number(body.savingsGoal || 0),
          financialGoal: String(body.financialGoal || "Learn budgeting"),
        }),
        source: "offline",
      });
    }
    return NextResponse.json(
      { error: "Failed to generate roadmap." },
      { status: 500 }
    );
  }
}
