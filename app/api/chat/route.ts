import { NextResponse } from 'next/server';
import { GoogleGenAI } from '@google/genai';
import { applyRateLimit } from '@/lib/rate-limit';

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY || "mock-key",
});

export async function POST(req: Request) {
  const limited = applyRateLimit(req, { namespace: "chat", limit: 20, windowMs: 60_000 });
  if (limited) return limited;

  try {
    const { messages } = await req.json();

    // Mock response if there's no real API key
    if (
      !process.env.GEMINI_API_KEY ||
      process.env.GEMINI_API_KEY === "your_api_key_here" ||
      process.env.GEMINI_API_KEY === "your_gemini_api_key_here" ||
      process.env.GEMINI_API_KEY === "mock-key"
    ) {
      await new Promise((resolve) => setTimeout(resolve, 400));

      const lastMessage = (messages?.[messages.length - 1]?.content || "").toLowerCase();
      let mockReply = "I'm running in offline/demo mode since no Gemini API key is configured. Ask about budgeting, saving, investing in Nigeria, or spotting scams!";

      if (lastMessage.includes("budget") || lastMessage.includes("save")) {
        mockReply = "A good rule of thumb is the **50/30/20 rule**: allocate **50%** to needs, **30%** to wants, and **20%** to savings and emergency reserves.";
      } else if (lastMessage.includes("invest")) {
        mockReply = "For students in Nigeria, starting small with SEC-regulated **Money Market Mutual Funds**, **FGN Savings Bonds**, or **Treasury Bills** lets compound interest work for you safely before moving into equities or ETFs.";
      }

      return NextResponse.json({ message: mockReply, source: "offline" });
    }

    // Map existing frontend generic format {role: "user" | "assistant", content: string} to Gemini 2 format
    const contents = (messages as { role: string; content: string }[]).map((msg) => ({
      role: msg.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: msg.content }]
    }));

    // Call Google AI Studio
    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: contents,
      config: {
        systemInstruction: `You are a helpful, encouraging financial tutor for university and high school students in Nigeria.

Always structure your responses as a clear, well-formatted report using markdown:
- Use ## or ### headings to organise sections
- Use bullet points (- item) or numbered lists (1. item) for lists
- Use **bold** to highlight key terms, figures, or important takeaways
- Use > blockquotes for important tips or warnings
- Add a short **Summary** section at the end of longer answers
- Keep advice practical, safe, culturally relevant, and easy to understand
- Use ₦ for Nigerian Naira where relevant
- Never return a wall of unformatted text — always break content into logical sections`,
      }
    });

    return NextResponse.json({ message: response.text });
  } catch (error) {
    console.error("Chat API Error:", error);
    return NextResponse.json(
      { message: "Sorry! The AI tutor is currently taking a break. Please try again later." },
      { status: 500 }
    );
  }
}
