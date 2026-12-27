import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  analyzeScamOffline,
  parseBankAlert,
  generateOfflineReportCard,
  generateOfflineRoadmap,
  getOfflineQuizQuestions,
} from "../lib/offline-engine.ts";

describe("analyzeScamOffline", () => {
  it("flags high risk messages with 3+ red flags", () => {
    const res = analyzeScamOffline(
      "URGENT: Your BVN is suspended! Enter your OTP immediately."
    );
    assert.equal(res.riskLevel, "High");
    assert.equal(res.source, "offline");
    assert.ok(res.suspiciousKeywords.length >= 3);
  });

  it("flags medium risk for 1-2 red flags", () => {
    const res = analyzeScamOffline("Please verify your account details.");
    assert.equal(res.riskLevel, "Medium");
  });

  it("returns low risk for benign messages", () => {
    const res = analyzeScamOffline("Hey, let's meet at the library at 3pm.");
    assert.equal(res.riskLevel, "Low");
    assert.deepEqual(res.suspiciousKeywords, []);
  });
});

describe("parseBankAlert", () => {
  it("parses Nigerian debit alert and infers Food category", () => {
    const parsed = parseBankAlert(
      "Debit: NGN 4,500.00 Desc: POS Chicken Republic Ikeja"
    );
    assert.ok(parsed);
    assert.equal(parsed.type, "DEBIT");
    assert.equal(parsed.amount, 4500);
    assert.equal(parsed.category, "Food");
  });

  it("parses credit alert with naira symbol", () => {
    const parsed = parseBankAlert("Credit alert! You received ₦85,000 from Freelance Client");
    assert.ok(parsed);
    assert.equal(parsed.type, "CREDIT");
    assert.equal(parsed.amount, 85000);
  });

  it("returns null for non-alert text", () => {
    assert.equal(parseBankAlert("Hello world"), null);
  });
});

describe("offline generators", () => {
  it("generates a scored 5-pillar report card", () => {
    const report = generateOfflineReportCard({
      budget: { income: 100000, totalExpenses: 40000, savingsGoal: 50000 },
      gamification: { aiQuestionsCount: 5, scamChecksCount: 3 },
      streak: { currentStreak: 4, longestStreak: 7 },
      quizzes: [{ score: 8, total: 10 }],
    });
    assert.ok(report.score >= 0 && report.score <= 100);
    assert.ok(report.categories.budgeting === 60);
    assert.ok(report.strengths.length > 0);
  });

  it("generates a 4-week roadmap", () => {
    const rm = generateOfflineRoadmap({
      age: 22,
      isStudent: true,
      monthlyIncome: 80000,
      monthlyExpenses: 50000,
      savingsGoal: 30000,
      financialGoal: "Learn budgeting",
    });
    assert.equal(rm.weeks.length, 4);
  });

  it("returns requested number of shuffled quiz questions", () => {
    const qs = getOfflineQuizQuestions(10);
    assert.equal(qs.length, 10);
    assert.ok(qs.every((q) => q.options.length === 4));
  });
});
