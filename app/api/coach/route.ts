import { NextResponse } from 'next/server';
import { GoogleGenAI } from '@google/genai';
import { generateOfflineCoachReply } from '@/lib/offline-engine';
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
  const limited = applyRateLimit(req, { namespace: "coach", limit: 20, windowMs: 60_000 });
  if (limited) return limited;

  let messages: { role: string; content: string }[] = [];
  let userData: Parameters<typeof generateOfflineCoachReply>[1] = {};

  try {
    const body = await req.json();
    messages = Array.isArray(body?.messages) ? body.messages : [];
    userData = body?.userData || {};

    if (!hasValidGeminiKey()) {
      return NextResponse.json({
        message: generateOfflineCoachReply(messages, userData),
        source: "offline",
      });
    }

    const income = Number(userData?.income || 0);
    const totalExpenses = Number(userData?.totalExpenses || 0);
    const savingsGoal = Number(userData?.savingsGoal || 100000);
    const remainingBalance = income - totalExpenses;
    const streak = Number(userData?.streak || 0);
    const level = Number(userData?.level || 1);
    const xp = Number(userData?.xp || 0);
    const roadmapProgress = Number(userData?.roadmapProgress || 0);
    const latestReportScore = userData?.latestReportScore ?? "Not generated yet";

    const contents = messages.map((msg) => ({
      role: msg.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: String(msg.content || '') }],
    }));

    const systemInstruction = `You are Atlas Coach, an encouraging, expert personal finance coach for university and high school students in Nigeria.

You have access to the user's real-time financial stats to give highly personalized, context-aware advice:
- Monthly Income: ₦${income.toLocaleString()}
- Monthly Expenses: ₦${totalExpenses.toLocaleString()}
- Current Savings Goal: ₦${savingsGoal.toLocaleString()}
- Remaining Cash Balance: ₦${remainingBalance.toLocaleString()}
- Active Daily Streak: ${streak} days
- Account Level: Level ${level} (with ${xp} XP)
- AI Roadmap Completion: ${roadmapProgress}% completed
- Latest Financial Report Card Score: ${latestReportScore}%

Coaching Rules:
1. Always reference their actual budget, streak, or goals when giving advice.
2. Keep your replies concise, actionable, and friendly.
3. Organize longer answers with clear Markdown: headings, lists, bold text, and > blockquote tips.
4. Support Nigerian context: use ₦ Naira and talk about realistic Nigerian saving/spending concepts.
5. If they ask about quick actions (Help Me Budget, Improve Score, Explain Simply, Detect Scam, Next Step, Study Plan), structure your answer specifically to address that action with steps.`;

    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents,
      config: { systemInstruction },
    });

    return NextResponse.json({ message: response.text, source: "gemini" });
  } catch (error) {
    console.error("Coach API Error:", error);
    if (messages.length > 0) {
      return NextResponse.json({
        message: generateOfflineCoachReply(messages, userData),
        source: "offline",
      });
    }
    return NextResponse.json(
      { message: "Sorry! The AI Coach is currently taking a break. Please try again later." },
      { status: 500 }
    );
  }
}
