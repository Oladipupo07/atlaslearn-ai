import { NextResponse } from 'next/server';
import { GoogleGenAI } from '@google/genai';
import { getOfflineQuizQuestions, type QuizQuestion } from '@/lib/offline-engine';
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

export async function GET(req: Request) {
  const limited = applyRateLimit(req, { namespace: "quiz", limit: 15, windowMs: 60_000 });
  if (limited) return limited;

  const { searchParams } = new URL(req.url);
  const difficulty = searchParams.get("difficulty") || "Mixed";
  const count = Math.max(5, Math.min(15, Number(searchParams.get("count") || 10)));

  const filterOffline = () => {
    const all = getOfflineQuizQuestions(20);
    const filtered =
      difficulty !== "Mixed"
        ? all.filter((q) => q.difficulty === difficulty)
        : all;
    const pool = filtered.length >= 5 ? filtered : all;
    return pool.slice(0, Math.min(count, pool.length));
  };

  try {
    if (!hasValidGeminiKey()) {
      return NextResponse.json({
        questions: filterOffline(),
        source: "offline",
      });
    }

    const prompt = `Generate ${count} multiple-choice personal finance quiz questions for Nigerian students and young professionals.
Difficulty focus: ${difficulty}.
Return ONLY valid JSON:
{
  "questions": [
    {
      "id": 1,
      "difficulty": "Easy" | "Medium" | "Hard",
      "question": "Clear question text",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correctIndex": 0,
      "explanation": "Concise explanation of the correct answer."
    }
  ]
}
Include Nigerian context where natural (₦ Naira, budgeting, emergency funds, inflation, Treasury Bills, Money Market Funds, BVN/OTP scam defense).`;

    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      config: { responseMimeType: 'application/json' },
    });

    const parsed = JSON.parse(response.text || '{}');
    const questions = Array.isArray(parsed.questions)
      ? (parsed.questions as QuizQuestion[]).filter(
          (q) =>
            q &&
            typeof q.question === "string" &&
            Array.isArray(q.options) &&
            q.options.length === 4 &&
            typeof q.correctIndex === "number"
        )
      : [];

    if (questions.length < 3) {
      throw new Error("Insufficient valid questions returned");
    }

    return NextResponse.json({ questions, source: "gemini" });
  } catch (error) {
    console.error("Quiz API Error:", error);
    return NextResponse.json({
      questions: filterOffline(),
      source: "offline",
    });
  }
}
