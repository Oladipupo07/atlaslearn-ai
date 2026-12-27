import { NextResponse } from 'next/server';
import { GoogleGenAI } from '@google/genai';
import { analyzeScamOffline } from '@/lib/offline-engine';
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
  const limited = applyRateLimit(req, { namespace: "scam-check", limit: 20, windowMs: 60_000 });
  if (limited) return limited;

  let message = "";
  try {
    const body = await req.json();
    message = String(body?.message || "").trim();

    if (!message) {
      return NextResponse.json(
        { error: "Please provide a message to analyze." },
        { status: 400 }
      );
    }

    if (message.length > 4000) {
      message = message.slice(0, 4000);
    }

    if (!hasValidGeminiKey()) {
      return NextResponse.json(analyzeScamOffline(message));
    }

    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: [{ role: 'user', parts: [{ text: message }] }],
      config: {
        responseMimeType: 'application/json',
        systemInstruction: `You are a financial scam and phishing detection assistant focused on Nigeria (BVN/NIN/OTP phishing, WhatsApp/Telegram Ponzi schemes, fake giveaways, impersonation, and advance-fee scams).

Analyze the user's message and return ONLY valid JSON in this exact format:
{
  "riskLevel": "Low" | "Medium" | "High",
  "confidence": 92,
  "suspiciousKeywords": ["urgent", "otp"],
  "explanation": "Clear, beginner-friendly explanation in 1-2 sentences.",
  "tips": ["Actionable tip 1", "Actionable tip 2"]
}`,
      },
    });

    const parsed = JSON.parse(response.text || '{}');
    if (
      !["Low", "Medium", "High"].includes(parsed.riskLevel) ||
      typeof parsed.explanation !== "string"
    ) {
      throw new Error("Invalid scam analysis format");
    }

    return NextResponse.json({
      riskLevel: parsed.riskLevel,
      confidence: Number.isFinite(Number(parsed.confidence))
        ? Math.max(0, Math.min(100, Math.round(Number(parsed.confidence))))
        : 85,
      suspiciousKeywords: Array.isArray(parsed.suspiciousKeywords)
        ? parsed.suspiciousKeywords.map(String).slice(0, 12)
        : [],
      explanation: parsed.explanation,
      tips: Array.isArray(parsed.tips)
        ? parsed.tips.map(String).slice(0, 5)
        : [],
      source: "gemini",
    });
  } catch (error) {
    console.error("Scam Check API Error:", error);
    if (message) {
      return NextResponse.json(analyzeScamOffline(message));
    }
    return NextResponse.json(
      { error: "Something went wrong." },
      { status: 500 }
    );
  }
}
