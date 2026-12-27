import { NextResponse } from 'next/server';
import { GoogleGenAI } from '@google/genai';
import { generateOfflineReportCard } from '@/lib/offline-engine';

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
  let stats: any = null;
  try {
    stats = await req.json();

    if (!hasValidGeminiKey()) {
      return NextResponse.json({
        ...generateOfflineReportCard(stats),
        source: "offline",
      });
    }

    const prompt = `Analyze the following user financial statistics and generate a Financial Report Card.
User Stats:
- Monthly Income: ₦${stats.budget?.income || 0}
- Monthly Expenses: ₦${stats.budget?.totalExpenses || 0}
- Remaining Balance: ₦${(stats.budget?.income || 0) - (stats.budget?.totalExpenses || 0)}
- Savings Goal: ₦${stats.budget?.savingsGoal || 100000}
- Quizzes Completed: ${stats.quizzes?.length || 0}
- Daily Streak: ${stats.streak?.currentStreak || 0} days
- Longest Streak: ${stats.streak?.longestStreak || 0} days
- AI Tutor Questions Asked: ${stats.gamification?.aiQuestionsCount || 0}
- Scam Checks Run: ${stats.gamification?.scamChecksCount || 0}
- Budgets Created: ${stats.gamification?.budgetsCreatedCount || 0}

Evaluate this data and return ONLY a JSON object that adheres to this structure:
{
  "score": 85,
  "categories": {
    "budgeting": 80,
    "savings": 65,
    "learning": 90,
    "scamAwareness": 75,
    "consistency": 85
  },
  "strengths": ["Strength 1", "Strength 2"],
  "weaknesses": ["Weakness 1", "Weakness 2"],
  "recommendations": ["Actionable recommendation 1", "Actionable recommendation 2"]
}

Ensure evaluations and suggestions are culturally relevant to Nigeria (mentioning Naira ₦ where appropriate) and tailored specifically to the user's statistics.`;

    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      config: { responseMimeType: 'application/json' },
    });

    const parsedData = JSON.parse(response.text || '{}');
    if (typeof parsedData.score !== 'number' || !parsedData.categories) {
      throw new Error("Invalid output format from model");
    }

    return NextResponse.json({ ...parsedData, source: "gemini" });
  } catch (error) {
    console.error("Report Card API Error:", error);
    if (stats) {
      return NextResponse.json({
        ...generateOfflineReportCard(stats),
        source: "offline",
      });
    }
    return NextResponse.json(
      { error: "Failed to generate report card." },
      { status: 500 }
    );
  }
}
