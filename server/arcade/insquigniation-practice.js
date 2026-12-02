"use strict";

// Native InSquigniation practice for the UglyDex admin bridge.
//
// Isolation: this module does not import the database, rewards, payouts, cooldown or
// leaderboard code. Runs live in a bounded in-memory map, are scoped to the verified
// UglyDex identity (collector sub + Discord id), and have no value: scores are
// "practice points", never redeemable, never written anywhere durable.
//
// Rules are the legacy ones, reused from server/game-engine.js (question plan, tier
// timers, timed reward decay, dignity, checkpoints, ranks) and the verified question
// bank. Every operation is a synchronous state transition with no await between the
// read and the write, so concurrent or duplicate requests are serialized by the event
// loop: the second answer to a question always finds the run in the next phase.

const crypto = require("crypto");
const {
  CASHOUT_CHECKPOINTS,
  buildRunPlan,
  calculateDignity,
  getGameConfig,
  getInterviewRank,
  getQuestionWindow,
  getWalletTitle,
  questionMap,
  rewardForTimedProgress,
  sanitizeQuestion
} = require("../game-engine");
const { QUESTIONS } = require("../interview-questions");

const MAX_LIVE_RUNS = 2000;
const SWEEP_INTERVAL_MS = 60 * 1000;
const RUN_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const ACTIONS = new Set(["continue", "cashout", "abandon"]);

const LABEL = Object.freeze({ practice: true, redeemable: false, scoreUnit: "practice points" });
const NOTE = "Practice points have no value and cannot be redeemed.";

const COPY = {
  outOfDignity: "Interview terminated. You were not ugly enough under pressure. Your practice points stay in practice, and so does your pride.",
  fullClear: "InSquignito hated every second of that. That means you passed. These are practice points only, with no value.",
  cashout: "You left with your ugly little bag of practice points before InSquignito could spill soup on it."
};

function ownerKey(identity) {
  return `${identity.sub}:${identity.dsc}`;
}

function createPracticeStore(deps = {}) {
  const now = deps.now || (() => Date.now());
  const questions = deps.questions || QUESTIONS;
  const byId = questionMap(questions);
  const maxLive = deps.maxLive || MAX_LIVE_RUNS;
  const runs = new Map(); // runId -> run
  const activeByOwner = new Map(); // owner -> runId
  let lastSweep = 0;

  const config = () => getGameConfig();
  const expired = (run) => now() - run.createdAtMs > config().runMaxActiveHours * 3600 * 1000;

  function drop(run) {
    runs.delete(run.runId);
    if (activeByOwner.get(run.owner) === run.runId) activeByOwner.delete(run.owner);
  }

  function sweep(force = false) {
    const t = now();
    if (!force && t - lastSweep < SWEEP_INTERVAL_MS && runs.size < maxLive) return;
    lastSweep = t;
    for (const run of runs.values()) if (run.status !== "active" || expired(run)) drop(run);
  }

  const currentQuestion = (run) => {
    const id = run.questionIds[run.currentIndex];
    return id ? byId.get(id) || null : null;
  };

  function publicRun(run, question = null, extra = {}) {
    return {
      runId: run.runId,
      mode: "practice",
      practice: true,
      redeemable: false,
      status: run.status,
      currentIndex: run.currentIndex,
      interviewLength: run.interviewLength,
      dignityStart: run.dignityStart,
      dignityRemaining: run.dignityRemaining,
      squigCount: 0,
      hasRevivePill: false,
      walletTitle: getWalletTitle(0, false),
      correctCount: run.correctCount,
      wrongCount: run.wrongCount,
      charmStack: run.charmStack,
      charmFinal: run.charmFinal,
      completionBonus: run.completionBonus,
      rankTitle: run.rankTitle || getInterviewRank(run.correctCount, run.wrongCount),
      resultType: run.resultType || "",
      question,
      ...extra
    };
  }

  const wrap = (body) => ({ ...LABEL, note: NOTE, ...body });
  const bad = (message, status = 400) => [status, wrap({ error: message })];

  function lookup(owner, runId) {
    sweep();
    if (typeof runId !== "string" || !RUN_ID_RE.test(runId)) return null;
    const run = runs.get(runId);
    if (!run || run.owner !== owner || run.status !== "active") return null;
    if (expired(run)) { drop(run); return null; }
    return run;
  }

  function finish(run, patch) {
    Object.assign(run, patch, {
      rankTitle: getInterviewRank(patch.correctCount ?? run.correctCount, patch.wrongCount ?? run.wrongCount),
      questionStartedAt: null,
      questionExpiresAt: null,
      phase: "done"
    });
    const view = publicRun(run);
    drop(run);
    return view;
  }

  function openQuestion(run) {
    const question = currentQuestion(run);
    if (!question) return null;
    const window = getQuestionWindow(question, new Date(now()), config());
    run.questionStartedAt = window.questionStartedAt.toISOString();
    run.questionExpiresAt = window.questionExpiresAt ? window.questionExpiresAt.toISOString() : null;
    run.phase = "question";
    return question;
  }

  const questionView = (run, question) => sanitizeQuestion(question, run.currentIndex + 1, run, config());

  function resumeBody(run) {
    if (run.phase === "question") {
      const question = currentQuestion(run);
      return { run: publicRun(run, question ? questionView(run, question) : null) };
    }
    return { run: publicRun(run), nextAction: run.cashoutAvailable ? "cashout_or_continue" : "continue", cashoutAvailable: run.cashoutAvailable };
  }

  function active(identity) {
    const owner = ownerKey(identity);
    sweep();
    const id = activeByOwner.get(owner);
    const run = id ? lookup(owner, id) : null;
    return [200, wrap(run ? resumeBody(run) : { run: null })];
  }

  function start(identity, body) {
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length) return bad("Invalid request.");
    const owner = ownerKey(identity);
    sweep();
    const existing = activeByOwner.get(owner);
    const current = existing ? lookup(owner, existing) : null;
    if (current) return [409, wrap({ error: "You already have an active practice interview.", activeRun: resumeBody(current).run })];
    if (runs.size >= maxLive) {
      sweep(true);
      if (runs.size >= maxLive) return [503, wrap({ error: "Practice is busy. Try again shortly." })];
    }
    const cfg = config();
    const questionIds = buildRunPlan(questions, cfg.interviewLength);
    if (!questionIds.length) return [503, wrap({ error: "Practice is unavailable." })];
    const dignity = calculateDignity(0, false);
    const run = {
      runId: crypto.randomUUID(),
      owner,
      createdAtMs: now(),
      status: "active",
      phase: "question",
      cashoutAvailable: false,
      questionIds,
      currentIndex: 0,
      interviewLength: questionIds.length,
      dignityStart: dignity,
      dignityRemaining: dignity,
      correctCount: 0,
      wrongCount: 0,
      charmStack: 0,
      charmFinal: 0,
      completionBonus: 0,
      questionStartedAt: null,
      questionExpiresAt: null
    };
    const question = openQuestion(run);
    runs.set(run.runId, run);
    activeByOwner.set(owner, run.runId);
    return [200, wrap({ run: publicRun(run, questionView(run, question)) })];
  }

  function choice(identity, body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) return bad("Invalid run request");
    const keys = Object.keys(body);
    if (keys.length !== 3 || !["runId", "questionId", "selectedOptionId"].every((k) => keys.includes(k))) return bad("Invalid run request");
    const { runId, questionId, selectedOptionId } = body;
    if (typeof questionId !== "string" || !ID_RE.test(questionId)) return bad("Invalid run request");
    if (selectedOptionId !== null && (typeof selectedOptionId !== "string" || !ID_RE.test(selectedOptionId))) return bad("Invalid run request");
    const run = lookup(ownerKey(identity), runId);
    if (!run) return bad("Active interview not found", 404);
    if (run.phase !== "question") return bad("That question was already answered.", 409);
    const question = currentQuestion(run);
    if (!question || question.id !== questionId) return bad("That is not the current question.", 409);

    const answeredAt = new Date(now());
    const timedOut = Boolean(run.questionExpiresAt && answeredAt.getTime() > Date.parse(run.questionExpiresAt));
    const optionExists = selectedOptionId !== null && question.options.some((option) => option.id === selectedOptionId);
    if (!timedOut && !optionExists) return bad("Invalid answer option");

    const cfg = config();
    const progressNumber = run.currentIndex + 1;
    const wasCorrect = !timedOut && selectedOptionId === question.correctOptionId;
    const rewardAdded = wasCorrect ? rewardForTimedProgress(progressNumber, run, answeredAt, cfg) : 0;
    const dignityLost = wasCorrect ? 0 : 1;
    const charmStack = run.charmStack + rewardAdded;
    const dignityRemaining = Math.max(0, run.dignityRemaining - dignityLost);
    const correctCount = run.correctCount + (wasCorrect ? 1 : 0);
    const wrongCount = run.wrongCount + (wasCorrect ? 0 : 1);
    const nextIndex = run.currentIndex + 1;

    const correctOption = question.options.find((option) => option.id === question.correctOptionId);
    const feedback = {
      wasCorrect,
      timedOut,
      roast: timedOut ? "Too slow. That pause had pretty energy." : wasCorrect ? question.correctRoast : question.wrongRoast,
      explanation: question.explanation,
      correctOptionId: question.correctOptionId,
      correctAnswerText: correctOption?.text || "",
      correctAnswerLabel: correctOption?.label || null,
      rewardAdded,
      dignityLost
    };

    if (dignityRemaining <= 0) {
      const view = finish(run, {
        status: "out_of_dignity", resultType: "Out Of Dignity", currentIndex: nextIndex, dignityRemaining,
        correctCount, wrongCount, charmStack, charmFinal: Math.floor(charmStack * cfg.outOfDignityMultiplier), completionBonus: 0
      });
      return [200, wrap({ feedback, run: view, final: true, endCopy: COPY.outOfDignity })];
    }
    if (nextIndex >= run.interviewLength) {
      const view = finish(run, {
        status: "completed", resultType: "Full Clear", currentIndex: nextIndex, dignityRemaining,
        correctCount, wrongCount, charmStack, charmFinal: charmStack + cfg.fullClearBonus, completionBonus: cfg.fullClearBonus
      });
      return [200, wrap({ feedback, run: view, final: true, endCopy: COPY.fullClear })];
    }
    Object.assign(run, { currentIndex: nextIndex, dignityRemaining, correctCount, wrongCount, charmStack, questionStartedAt: null, questionExpiresAt: null, phase: "advance" });
    run.cashoutAvailable = wasCorrect && CASHOUT_CHECKPOINTS.has(progressNumber);
    return [200, wrap({ feedback, run: publicRun(run), nextAction: run.cashoutAvailable ? "cashout_or_continue" : "continue", cashoutAvailable: run.cashoutAvailable })];
  }

  function advance(identity, body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) return bad("Invalid run request");
    const keys = Object.keys(body);
    if (keys.length !== 2 || !keys.includes("runId") || !keys.includes("action")) return bad("Invalid run request");
    if (typeof body.action !== "string" || !ACTIONS.has(body.action)) return bad("Invalid run request");
    const run = lookup(ownerKey(identity), body.runId);
    if (!run) return bad("Active interview not found", 404);

    if (body.action === "abandon") {
      const view = finish(run, { status: "abandoned", resultType: "Abandoned", charmFinal: 0 });
      return [200, wrap({ run: view, final: true })];
    }
    if (run.phase !== "advance") return bad("Answer the current question first.", 409);
    if (body.action === "cashout") {
      if (!run.cashoutAvailable) return bad("Cash out is not available at this point.", 409);
      const view = finish(run, { status: "cashed_out", resultType: "Cashed Out", charmFinal: run.charmStack });
      return [200, wrap({ run: view, final: true, endCopy: COPY.cashout })];
    }
    const question = openQuestion(run);
    if (!question) return bad("No next question available", 409);
    run.cashoutAvailable = false;
    return [200, wrap({ run: publicRun(run, questionView(run, question)) })];
  }

  return { active, start, choice, advance, size: () => runs.size };
}

module.exports = { createPracticeStore, MAX_LIVE_RUNS };
