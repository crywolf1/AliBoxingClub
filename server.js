const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { promisify } = require("node:util");
const {
  createHash,
  randomBytes,
  randomInt,
  randomUUID,
  scrypt: scryptCallback,
  timingSafeEqual,
} = require("node:crypto");
const { PostgresDatabase } = require("./postgres-store");

const scrypt = promisify(scryptCallback);
const port = Number(process.env.PORT || 3000);
// cPanel/Passenger proxies requests to a loopback listener and performs reverse port binding.
const host = process.env.HOST || "127.0.0.1";
const databaseUrl = process.env.DATABASE_URL;
const databaseName = process.env.PG_DATABASE_NAME || "ring_boxing";
const sessionCookie = "ring_session";
const coachSessionCookie = "ring_coach_session";
const coachLoginFailures = new Map();
const coachLoginWindowMs = 10 * 60 * 1000;
const coachLoginFailureLimit = 5;
const sessionLifetimeMs = 30 * 24 * 60 * 60 * 1000;
const challengeLifetimeMs = 15 * 60 * 1000;
const challengeLockMs = 60 * 1000;
const challengeFailureLimit = 5;
const measurementChangeCooldownMs = 72 * 60 * 60 * 1000;
const subscriptionDurationMs = 30 * 24 * 60 * 60 * 1000;
const paymentReservationLifetimeMs = 30 * 60 * 1000;
const clubTimeZone = "Asia/Tehran";
const clubDateFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: clubTimeZone,
  year: "numeric",
  month: "numeric",
  day: "numeric",
});
const publicFiles = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/dashboard", ["dashboard.html", "text/html; charset=utf-8"]],
  ["/dashboard.html", ["dashboard.html", "text/html; charset=utf-8"]],
  ["/booking", ["booking.html", "text/html; charset=utf-8"]],
  ["/booking.html", ["booking.html", "text/html; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
  ["/assets/hero.png", ["assets/hero.png", "image/png"]],
  ["/assets/adp1.jpg", ["assets/adp1.jpg", "image/jpeg"]],
  ["/assets/dashboardmain.jpg", ["assets/dashboardmain.jpg", "image/jpeg"]],
  ["/assets/registery2.jpg", ["assets/registery2.jpg", "image/jpeg"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/athlete-dashboard.js", ["athlete-dashboard.js", "text/javascript; charset=utf-8"]],
  ["/booking.js", ["booking.js", "text/javascript; charset=utf-8"]],
  ["/coach", ["coach.html", "text/html; charset=utf-8"]],
  ["/coach.html", ["coach.html", "text/html; charset=utf-8"]],
  ["/coach.js", ["coach.js", "text/javascript; charset=utf-8"]],
  ["/favicon.svg", ["favicon.svg", "image/svg+xml"]],
]);

const seedClasses = [
  { _id: "c1", nameFa: "بوکس پایه", nameEn: "Boxing Fundamentals", descKey: "cardio", days: [6, 1, 3], time: "17:00", type: "public", capacity: 12, booked: 0, price: 250000 },
  { _id: "c2", nameFa: "تکنیک و کیسه", nameEn: "Technique & Bag Work", descKey: "boxing", days: [0, 2, 4], time: "18:30", type: "public", capacity: 10, booked: 0, price: 300000 },
  { _id: "c3", nameFa: "تمرین خصوصی VIP", nameEn: "VIP Coaching", descKey: "vipDesc", days: [6, 1, 3], time: "19:00", type: "vip", capacity: 4, booked: 0, price: 900000 },
  { _id: "c4", nameFa: "آمادگی بدنی", nameEn: "Fight Conditioning", descKey: "strength", days: [0, 2, 4], time: "16:30", type: "public", capacity: 8, booked: 0, price: 280000 },
];

function sendJson(response, status, value) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(value));
}

function zarinpalSettings() {
  const merchantId = process.env.ZARINPAL_MERCHANT_ID?.trim();
  const publicBaseUrl = process.env.PUBLIC_BASE_URL?.trim().replace(/\/+$/, "");
  if (!merchantId || !publicBaseUrl) {
    throw Object.assign(new Error("Online payments are not configured."), { status: 503, code: "PAYMENT_NOT_CONFIGURED" });
  }
  let base;
  try { base = new URL(publicBaseUrl); } catch {
    throw Object.assign(new Error("The public site URL for payments is invalid."), { status: 503, code: "PAYMENT_NOT_CONFIGURED" });
  }
  if (process.env.NODE_ENV === "production" && base.protocol !== "https:") {
    throw Object.assign(new Error("Online payments require an HTTPS site URL."), { status: 503, code: "PAYMENT_NOT_CONFIGURED" });
  }
  const sandbox = process.env.ZARINPAL_SANDBOX === "true";
  const host = sandbox ? "sandbox.zarinpal.com" : "payment.zarinpal.com";
  const startPayHost = sandbox ? "sandbox.zarinpal.com" : "payment.zarinpal.com";
  return {
    merchantId,
    callbackUrl: `${base.origin}/api/payments/zarinpal/callback`,
    requestUrl: `https://${host}/pg/v4/payment/request.json`,
    verifyUrl: `https://${host}/pg/v4/payment/verify.json`,
    startPayUrl: `https://${startPayHost}/pg/StartPay/`,
  };
}

async function callZarinpal(endpoint, payload) {
  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    console.error("ZarinPal API request could not be reached", { errorName: error instanceof Error ? error.name : "UnknownError" });
    throw Object.assign(new Error("The payment provider could not be reached. Please try again."), { status: 502, code: "PAYMENT_PROVIDER_UNAVAILABLE" });
  }
  let result;
  try { result = await response.json(); } catch { result = null; }
  if (!response.ok || !result || typeof result !== "object") {
    console.error("ZarinPal API returned an unsuccessful response", { httpStatus: response.status });
    throw Object.assign(new Error("The payment provider could not process this request."), { status: 502, code: "PAYMENT_PROVIDER_ERROR" });
  }
  return result;
}

async function releasePaymentReservation(db, payment, nextStatus) {
  const result = await db.collection("payments").updateOne(
    { _id: payment._id, status: payment.status, reservationHeld: true },
    { $set: { status: nextStatus, reservationHeld: false, updatedAt: new Date() } },
  );
  if (result.modifiedCount) {
    await db.collection("classes").updateOne(
      { _id: payment.classId, activeSubscriptions: { $gt: 0 } },
      { $inc: { activeSubscriptions: -1 } },
    );
  }
  return result.modifiedCount > 0;
}

async function releaseExpiredPaymentReservations(db) {
  const cutoff = new Date(Date.now() - paymentReservationLifetimeMs);
  const stalePayments = await db.collection("payments").find({
    status: "pending",
    reservationHeld: true,
    createdAt: { $lte: cutoff },
  }).toArray();
  for (const payment of stalePayments) {
    await releasePaymentReservation(db, payment, "reservation_expired");
  }
}

async function grantVerifiedSubscription(db, payment) {
  const payments = db.collection("payments");
  const subscriptions = db.collection("subscriptions");
  let current = await payments.findOne({ _id: payment._id });
  if (!current) return "failed";
  const existingPaymentSubscription = await subscriptions.findOne({ paymentId: current._id });
  if (existingPaymentSubscription) {
    await payments.updateOne({ _id: current._id, status: "verified" }, { $set: { status: "paid", reservationHeld: false, updatedAt: new Date() } });
    return "success";
  }
  const existingActiveSubscription = await subscriptions.findOne({
    athleteId: current.athleteId,
    classId: current.classId,
    status: "active",
    endsAt: { $gt: new Date() },
  });
  if (existingActiveSubscription) {
    if (current.reservationHeld) await releasePaymentReservation(db, current, "paid_unfulfilled");
    else await payments.updateOne({ _id: current._id, status: "verified" }, { $set: { status: "paid_unfulfilled", updatedAt: new Date() } });
    return "unfulfilled";
  }
  if (!current.reservationHeld) {
    const classItem = await db.collection("classes").findOne({ _id: current.classId });
    if (!classItem) return "unfulfilled";
    const reserved = await db.collection("classes").updateOne(
      { _id: current.classId, activeSubscriptions: { $lt: Number(classItem.capacity) } },
      { $inc: { activeSubscriptions: 1 } },
    );
    if (!reserved.modifiedCount) {
      await payments.updateOne({ _id: current._id, status: "verified" }, { $set: { status: "paid_unfulfilled", updatedAt: new Date() } });
      return "unfulfilled";
    }
    await payments.updateOne({ _id: current._id, status: "verified" }, { $set: { reservationHeld: true, updatedAt: new Date() } });
    current = await payments.findOne({ _id: current._id });
  }
  const startedAt = new Date();
  const subscription = {
    _id: randomUUID(),
    paymentId: current._id,
    athleteId: current.athleteId,
    classId: current.classId,
    classNameFa: current.classNameFa,
    classNameEn: current.classNameEn,
    bookedAmount: current.amountToman,
    days: current.days,
    time: current.time,
    startedAt,
    endsAt: new Date(startedAt.getTime() + subscriptionDurationMs),
    status: "active",
    createdAt: startedAt,
  };
  try {
    await subscriptions.insertOne(subscription);
  } catch (error) {
    if (error.code !== 11000) throw error;
    const duplicate = await subscriptions.findOne({ paymentId: current._id });
    if (!duplicate) {
      const active = await subscriptions.findOne({ athleteId: current.athleteId, classId: current.classId, status: "active", endsAt: { $gt: new Date() } });
      if (!active) throw error;
      if (current.reservationHeld) await releasePaymentReservation(db, current, "paid_unfulfilled");
      return "unfulfilled";
    }
  }
  await payments.updateOne({ _id: current._id, status: "verified" }, { $set: { status: "paid", reservationHeld: false, subscriptionId: subscription._id, updatedAt: new Date() } });
  return "success";
}

function redirectPaymentResult(response, result) {
  response.writeHead(303, { Location: `/booking?payment=${encodeURIComponent(result)}`, "Cache-Control": "no-store" });
  response.end();
}

function readJson(request) {
  if (request.body !== undefined) {
    if (request.body && typeof request.body === "object" && !Buffer.isBuffer(request.body)) {
      return Promise.resolve(request.body);
    }
    try {
      return Promise.resolve(request.body ? JSON.parse(String(request.body)) : {});
    } catch {
      return Promise.reject(Object.assign(new Error("Request body must be valid JSON."), { status: 400 }));
    }
  }
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1024 * 1024) {
        reject(Object.assign(new Error("Request body is too large."), { status: 413 }));
        request.destroy();
      }
    });
    request.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(Object.assign(new Error("Request body must be valid JSON."), { status: 400 }));
      }
    });
    request.on("error", reject);
  });
}

function cleanAthlete(document) {
  const { _id, phoneNormalized, passwordHash, passwordSalt, ...athlete } = document;
  return { ...athlete, id: _id };
}

function validText(value, maxLength) {
  return typeof value === "string" && value.trim().length > 0 && value.trim().length <= maxLength;
}

function normalizePhone(value) {
  const digits = String(value || "")
    .replace(/[۰-۹]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)))
    .replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)));
  let normalized = digits.replace(/[\s()-]/g, "");
  if (normalized.startsWith("00")) normalized = `+${normalized.slice(2)}`;
  if (!/^\+?\d{8,15}$/.test(normalized)) return null;
  return normalized;
}

function hashValue(value) {
  return createHash("sha256").update(value).digest("hex");
}

function parseCookies(request) {
  return Object.fromEntries((request.headers.cookie || "")
    .split(";")
    .map((part) => part.trim().split("="))
    .filter(([name, value]) => name && value)
    .map(([name, ...value]) => [name, decodeURIComponent(value.join("="))]));
}

function setSessionCookie(response, token) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  response.setHeader("Set-Cookie", `${sessionCookie}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(sessionLifetimeMs / 1000)}${secure}`);
}

function clearSessionCookie(response) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  response.setHeader("Set-Cookie", `${sessionCookie}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`);
}

function setCoachSessionCookie(response, token) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  const expiresAt = new Date(Date.now() + sessionLifetimeMs).toUTCString();
  response.setHeader("Set-Cookie", `${coachSessionCookie}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(sessionLifetimeMs / 1000)}; Expires=${expiresAt}${secure}`);
}

function clearCoachSessionCookie(response) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  response.setHeader("Set-Cookie", `${coachSessionCookie}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${secure}`);
}

async function getCoachSession(request, db) {
  const token = parseCookies(request)[coachSessionCookie];
  if (!token) return null;
  return db.collection("coach_sessions").findOne({
    tokenHash: hashValue(token),
    expiresAt: { $gt: new Date() },
  });
}

async function createSession(request, response, db, athleteId) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + sessionLifetimeMs);
  await db.collection("sessions").insertOne({
    tokenHash: hashValue(token),
    athleteId,
    createdAt: new Date(),
    expiresAt,
  });
  setSessionCookie(response, token);
}

async function getSessionAthlete(request, db) {
  const token = parseCookies(request)[sessionCookie];
  if (!token) return null;
  const session = await db.collection("sessions").findOne({
    tokenHash: hashValue(token),
    expiresAt: { $gt: new Date() },
  });
  if (!session) return null;
  const athlete = await db.collection("athletes").findOne({ _id: session.athleteId });
  return athlete ? { session, athlete } : null;
}

async function issuePhoneChallenge(db, phone, purpose) {
  const challenges = db.collection("auth_challenges");
  const recent = await challenges.findOne({
    phone,
    purpose,
    createdAt: { $gt: new Date(Date.now() - 60_000) },
  });
  if (recent) {
    throw Object.assign(new Error("Please wait before requesting another verification code."), { status: 429 });
  }
  const code = String(randomInt(100000, 1000000));
  const now = new Date();
  await challenges.deleteMany({ phone, purpose });
  await challenges.insertOne({
    phone,
    purpose,
    codeHash: hashValue(code),
    attempts: 0,
    createdAt: now,
    expiresAt: new Date(now.getTime() + challengeLifetimeMs),
  });
  return code;
}

async function sendSmsIrVerification(mobile, code, purpose = "registration") {
  const apiKey = process.env.SMS_IR_API_KEY;
  const isPasswordReset = purpose === "password-reset";
  const templateId = Number(isPasswordReset
    ? process.env.SMS_IR_Reset_Password_TEMPLATE_ID
      || process.env.SMS_IR_PASSWORD_RESET_TEMPLATE_ID
      || process.env.SMS_IR_TEMPLATE_ID
    : process.env.SMS_IR_TEMPLATE_ID);
  const codeParameter = isPasswordReset
    ? process.env.SMS_IR_PASSWORD_RESET_CODE_PARAMETER || process.env.SMS_IR_CODE_PARAMETER || "Code"
    : process.env.SMS_IR_CODE_PARAMETER || "Code";
  if (!apiKey || !Number.isInteger(templateId) || templateId <= 0) {
    throw Object.assign(new Error("Phone verification SMS is not configured."), { status: 503 });
  }

  let response;
  try {
    response = await fetch("https://api.sms.ir/v1/send/verify", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/plain",
        "x-api-key": apiKey,
      },
      body: JSON.stringify({
        mobile,
        templateId,
        parameters: [{ name: codeParameter, value: code }],
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    const cause = error && typeof error === "object" && "cause" in error ? error.cause : null;
    console.error("SMS.ir verification request could not be reached", {
      errorName: error instanceof Error ? error.name : "UnknownError",
      causeCode: cause && typeof cause === "object" && "code" in cause ? cause.code : null,
      causeName: cause instanceof Error ? cause.name : null,
      timedOut: error?.name === "TimeoutError" || cause?.name === "TimeoutError",
    });
    throw Object.assign(new Error("The SMS provider could not be reached. Please try again later."), { status: 502 });
  }

  const responseText = await response.text();
  let result;
  try {
    result = JSON.parse(responseText);
  } catch {
    result = null;
  }
  if (!response.ok || Number(result?.status) !== 1) {
    const providerMessage = typeof result?.message === "string"
      ? result.message.trim().replace(/[\u0000-\u001f\u007f]/g, " ").replace(/(?:\+?98|0)?9\d{9}/g, "[mobile]").slice(0, 160)
      : "";
    const reason = providerMessage || `SMS.ir rejected the request (HTTP ${response.status}).`;
    console.error("SMS.ir verification request rejected", {
      httpStatus: response.status,
      providerStatus: result?.status ?? null,
      reason,
    });
    throw Object.assign(new Error(`SMS delivery failed: ${reason}`), {
      status: 502,
      code: "SMS_PROVIDER_REJECTED",
    });
  }
}

function smsIrMobile(phone) {
  const digits = phone.replace(/\D/g, "");
  if (digits.startsWith("0098")) return `0${digits.slice(4)}`;
  if (digits.startsWith("98") && digits.length === 12) return `0${digits.slice(2)}`;
  return digits;
}

async function verifyPhoneChallenge(db, phone, purpose, code) {
  const challenges = db.collection("auth_challenges");
  const now = new Date();
  const challenge = await challenges.findOne({
    phone,
    purpose,
    deliveryFailed: { $ne: true },
    expiresAt: { $gt: now },
  });
  if (!challenge) return null;
  if (challenge.lockedUntil > now) {
    throw Object.assign(new Error("Too many incorrect attempts. Please wait one minute and try again."), { status: 429 });
  }
  if (challenge.lockedUntil) {
    await challenges.updateOne(
      { _id: challenge._id },
      { $set: { attempts: 0 }, $unset: { lockedUntil: "" } },
    );
    challenge.attempts = 0;
  }
  const suppliedHash = Buffer.from(hashValue(String(code || "")), "hex");
  const expectedHash = Buffer.from(challenge.codeHash, "hex");
  const matches = suppliedHash.length === expectedHash.length
    && timingSafeEqual(suppliedHash, expectedHash);
  if (!matches) {
    const attempts = (challenge.attempts || 0) + 1;
    await challenges.updateOne(
      { _id: challenge._id },
      attempts >= challengeFailureLimit
        ? { $set: { attempts: 0, lockedUntil: new Date(now.getTime() + challengeLockMs) } }
        : { $set: { attempts } },
    );
    return null;
  }
  return challenge;
}

async function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const passwordHash = (await scrypt(password, salt, 64)).toString("hex");
  return { passwordHash, passwordSalt: salt };
}

async function verifyPassword(password, salt, storedHash) {
  if (!salt || !storedHash) return false;
  const suppliedHash = await scrypt(password, salt, 64);
  const expectedHash = Buffer.from(storedHash, "hex");
  return suppliedHash.length === expectedHash.length && timingSafeEqual(suppliedHash, expectedHash);
}

async function ensureCoachAccount(db) {
  const phone = normalizePhone(process.env.COACH_PHONE || "09386211388");
  const password = process.env.COACH_PASSWORD;
  if (!phone) {
    throw new Error("COACH_PHONE is invalid. Set it to Ali's phone number in .env.");
  }
  const accounts = db.collection("coach_accounts");
  await accounts.createIndex({ phoneNormalized: 1 }, { unique: true });
  const existing = await accounts.findOne({ _id: "ali" });
  if (existing) {
    if (existing.phoneNormalized !== phone) {
      await accounts.updateOne({ _id: "ali" }, { $set: {
        phone,
        phoneNormalized: phone,
        updatedAt: new Date(),
      } });
    }
    return;
  }
  if (!password || password.length < 12 || password.length > 128) {
    throw new Error("COACH_PASSWORD must contain 12 to 128 characters to create the initial coach account.");
  }
  const credentials = await hashPassword(password);
  await accounts.insertOne({
    _id: "ali",
    name: "Ali",
    role: "coach",
    phone,
    phoneNormalized: phone,
    ...credentials,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

function getTrainingProgress(subscription, now = new Date()) {
  const startedAt = new Date(subscription.startedAt);
  const endsAt = new Date(subscription.endsAt);
  const until = now < endsAt ? now : endsAt;
  const scheduledDays = new Set(subscription.days);
  const dateInClubTimeZone = (date) => {
    const parts = Object.fromEntries(clubDateFormatter.formatToParts(date)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, Number(part.value)]));
    return new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  };
  const day = dateInClubTimeZone(startedAt);
  const lastDay = dateInClubTimeZone(until);
  day.setUTCDate(day.getUTCDate() + 1);
  let completedTrainingDays = 0;
  while (day <= lastDay) {
    if (scheduledDays.has(day.getUTCDay())) completedTrainingDays += 1;
    day.setUTCDate(day.getUTCDate() + 1);
  }
  const score = Math.min(100, 50 + completedTrainingDays);
  return {
    startedAt,
    endsAt,
    daysLeft: Math.max(0, Math.ceil((endsAt.getTime() - now.getTime()) / (24 * 60 * 60 * 1000))),
    active: endsAt > now,
    days: subscription.days,
    time: subscription.time,
    completedTrainingDays,
    stats: {
      cardio: score,
      power: score,
      speed: score,
      technique: score,
      defense: score,
      footwork: score,
    },
  };
}

async function expireSubscriptions(db) {
  const now = new Date();
  const subscriptions = db.collection("subscriptions");
  const expired = await subscriptions.find({
    status: "active",
    endsAt: { $lte: now },
  }).project({ _id: 1, classId: 1 }).toArray();
  for (const subscription of expired) {
    const result = await subscriptions.updateOne(
      { _id: subscription._id, status: "active", endsAt: { $lte: now } },
      { $set: { status: "expired", expiredAt: now } },
    );
    if (result.modifiedCount) {
      await db.collection("classes").updateOne(
        { _id: subscription.classId, activeSubscriptions: { $gt: 0 } },
        { $inc: { activeSubscriptions: -1 } },
      );
    }
  }
}

async function syncSubscriptionCounts(db) {
  const classes = db.collection("classes");
  await classes.updateMany({}, { $set: { activeSubscriptions: 0 } });
  const [activeCounts, reservedPayments] = await Promise.all([
    db.collection("subscriptions").aggregate([
      { $match: { status: "active", endsAt: { $gt: new Date() } } },
      { $group: { _id: "$classId", count: { $sum: 1 } } },
    ]).toArray(),
    db.collection("payments").find({
      status: { $in: ["pending", "verified"] },
      reservationHeld: true,
    }).toArray(),
  ]);
  const counts = new Map(activeCounts.map(({ _id, count }) => [_id, count]));
  for (const payment of reservedPayments) counts.set(payment.classId, (counts.get(payment.classId) || 0) + 1);
  for (const [_id, count] of counts) {
    await classes.updateOne({ _id }, { $set: { activeSubscriptions: count } });
  }
}

async function seedCollection(collection, documents) {
  if (await collection.estimatedDocumentCount() === 0) {
    await collection.insertMany(documents);
  }
}

async function handleApi(request, response, db) {
  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  const pathname = url.pathname;
  const classes = db.collection("classes");
  const athletes = db.collection("athletes");
  const bookings = db.collection("bookings");
  const subscriptions = db.collection("subscriptions");
  const payments = db.collection("payments");
  const fightBookings = db.collection("fight_bookings");
  const assessments = db.collection("assessments");

  if (request.method === "GET" && pathname === "/api/public-contact") {
    sendJson(response, 200, { phone: normalizePhone(process.env.COACH_PHONE || "09386211388") || "" });
    return;
  }

  if (request.method === "GET" && pathname === "/api/health") {
    await db.command({ ping: 1 });
    sendJson(response, 200, { status: "ok", database: databaseName });
    return;
  }

  if (request.method === "GET" && pathname === "/api/coach/session") {
    const coach = await getCoachSession(request, db);
    const account = coach ? await db.collection("coach_accounts").findOne({ _id: "ali" }, { projection: { phone: 1 } }) : null;
    sendJson(response, 200, { coach: account ? { name: "Ali", phone: account.phone } : null });
    return;
  }

  if (request.method === "POST" && pathname === "/api/coach/password") {
    if (!await getCoachSession(request, db)) {
      sendJson(response, 401, { error: "Sign in again before changing your password." });
      return;
    }
    const body = await readJson(request);
    const currentPassword = typeof body.currentPassword === "string" ? body.currentPassword : "";
    const newPassword = typeof body.newPassword === "string" ? body.newPassword : "";
    const confirmPassword = typeof body.confirmPassword === "string" ? body.confirmPassword : "";
    if (newPassword.length < 12 || newPassword.length > 128) {
      sendJson(response, 422, { error: "The new password must contain 12 to 128 characters." });
      return;
    }
    if (newPassword !== confirmPassword) {
      sendJson(response, 422, { error: "The new passwords do not match." });
      return;
    }
    const accounts = db.collection("coach_accounts");
    const account = await accounts.findOne({ _id: "ali", role: "coach" });
    if (!account || !await verifyPassword(currentPassword, account.passwordSalt, account.passwordHash)) {
      sendJson(response, 401, { error: "The current password is incorrect." });
      return;
    }
    const credentials = await hashPassword(newPassword);
    await accounts.updateOne({ _id: "ali" }, { $set: { ...credentials, updatedAt: new Date() } });
    await db.collection("coach_sessions").deleteMany({});
    clearCoachSessionCookie(response);
    sendJson(response, 200, { updated: true, phone: account.phone });
    return;
  }

  if (request.method === "POST" && pathname === "/api/coach/logout") {
    const token = parseCookies(request)[coachSessionCookie];
    if (token) await db.collection("coach_sessions").deleteOne({ tokenHash: hashValue(token) });
    clearCoachSessionCookie(response);
    sendJson(response, 200, { loggedOut: true });
    return;
  }

  if (request.method === "GET" && pathname === "/api/coach/revenue") {
    if (!await getCoachSession(request, db)) {
      sendJson(response, 401, { error: "Sign in as Ali to view revenue." });
      return;
    }
    const monthKey = url.searchParams.get("month") || "";
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) {
      sendJson(response, 400, { error: "Choose a valid revenue month." });
      return;
    }
    const [year, month] = monthKey.split("-").map(Number);
    const monthStart = new Date(Date.UTC(year, month - 1, 1));
    const monthEnd = new Date(Date.UTC(year, month, 1));
    const queryStart = new Date(monthStart.getTime() - 24 * 60 * 60 * 1000);
    const queryEnd = new Date(monthEnd.getTime() + 24 * 60 * 60 * 1000);
    const paidPayments = await payments.find({
      status: "paid",
      verifiedAt: { $gte: queryStart, $lt: queryEnd },
    }).project({ amountToman: 1, verifiedAt: 1 }).toArray();
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const dailyAmounts = Array(daysInMonth).fill(0);
    const tehranDate = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Tehran",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    let bookingCount = 0;
    for (const payment of paidPayments) {
      const verifiedAt = new Date(payment.verifiedAt);
      if (!Number.isFinite(verifiedAt.getTime())) continue;
      const parts = Object.fromEntries(tehranDate.formatToParts(verifiedAt)
        .filter((part) => part.type !== "literal")
        .map((part) => [part.type, part.value]));
      if (parts.year !== String(year) || Number(parts.month) !== month) continue;
      const dayIndex = Number(parts.day) - 1;
      if (dayIndex < 0 || dayIndex >= daysInMonth) continue;
      const amount = Number(payment.amountToman);
      if (!Number.isFinite(amount) || amount <= 0) continue;
      dailyAmounts[dayIndex] += amount;
      bookingCount += 1;
    }
    sendJson(response, 200, {
      month: monthKey,
      total: dailyAmounts.reduce((sum, amount) => sum + amount, 0),
      dailyAmounts,
      daysInMonth,
      bookingCount,
      estimated: false,
      paymentsRecorded: true,
    });
    return;
  }

  if (request.method === "GET" && pathname === "/api/coach/athletes") {
    if (!await getCoachSession(request, db)) {
      sendJson(response, 401, { error: "Sign in as Ali to view athlete records." });
      return;
    }
    await expireSubscriptions(db);
    const [athleteList, subscriptionList, latestAssessments] = await Promise.all([
      athletes.find({ _id: { $nin: ["sample-1", "sample-2"] } }).sort({ firstName: 1, lastName: 1 }).toArray(),
      subscriptions.find().sort({ startedAt: -1 }).toArray(),
      assessments.aggregate([
        { $sort: { createdAt: -1 } },
        { $group: { _id: "$athleteId", updatedAt: { $first: "$createdAt" } } },
      ]).toArray(),
    ]);
    const now = new Date();
    const assessmentUpdatedAt = new Map(latestAssessments.map(({ _id, updatedAt }) => [_id, updatedAt]));
    const subscriptionsByAthlete = new Map();
    for (const subscription of subscriptionList) {
      const current = subscriptionsByAthlete.get(subscription.athleteId) || [];
      current.push(subscription);
      subscriptionsByAthlete.set(subscription.athleteId, current);
    }
    const result = athleteList.map((athlete) => {
      const records = subscriptionsByAthlete.get(athlete._id) || [];
      const active = records.filter((subscription) =>
        subscription.status === "active" && new Date(subscription.endsAt) > now);
      const shownSubscriptions = active.length ? active : records.slice(0, 1);
      return {
        ...cleanAthlete(athlete),
        coachUpdatedAt: athlete.coachUpdatedAt || assessmentUpdatedAt.get(athlete._id) || athlete.messageUpdatedAt || null,
        subscriptions: shownSubscriptions.map((subscription) => {
          const startedAt = new Date(subscription.startedAt);
          const endsAt = new Date(subscription.endsAt);
          const elapsedUntil = now < endsAt ? now : endsAt;
          return {
            classNameFa: subscription.classNameFa || "",
            classNameEn: subscription.classNameEn || "",
            startedAt,
            endsAt,
            status: endsAt > now ? "active" : "expired",
            daysEnrolled: Math.min(30, Math.max(0, Math.floor((elapsedUntil - startedAt) / 86400000))),
            daysLeft: Math.max(0, Math.ceil((endsAt - now) / 86400000)),
          };
        }),
      };
    });
    sendJson(response, 200, { athletes: result });
    return;
  }

  const coachAthleteMatch = pathname.match(/^\/api\/coach\/athletes\/([^/]+)$/);
  if (request.method === "PUT" && coachAthleteMatch) {
    if (!await getCoachSession(request, db)) {
      sendJson(response, 401, { error: "Sign in as Ali before updating athlete records." });
      return;
    }
    const id = decodeURIComponent(coachAthleteMatch[1]);
    const body = await readJson(request);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      sendJson(response, 422, { error: "Provide coach scores or a message to save." });
      return;
    }
    const scoreFields = ["cardio", "power", "speed", "technique", "defense", "footwork"];
    const hasScores = scoreFields.some((field) => Object.hasOwn(body, field));
    const updates = {};
    if (hasScores) {
      const scores = scoreFields.map((field) => body[field]);
      const allowedScores = new Set([25, 50, 75, 99]);
      if (scores.some((score) => typeof score !== "number" || !allowedScores.has(score))) {
        sendJson(response, 422, { error: "Choose one of the available rating levels for all six coach scores." });
        return;
      }
      scoreFields.forEach((field, index) => { updates[field] = scores[index]; });
      updates.assessmentStatus = "complete";
    }
    for (const field of ["message", "strengths", "focus", "trainingPlan"]) {
      if (Object.hasOwn(body, field)) {
        if (typeof body[field] !== "string" || body[field].length > 1000) {
          sendJson(response, 422, { error: "Messages and coaching notes must be text with at most 1000 characters." });
          return;
        }
        updates[field] = body[field].trim();
      }
    }
    if (!Object.keys(updates).length) {
      sendJson(response, 422, { error: "Provide coach scores or a message to save." });
      return;
    }
    const athlete = await athletes.findOne({ _id: id });
    if (!athlete) {
      sendJson(response, 404, { error: "Athlete not found." });
      return;
    }
    const now = new Date();
    updates.updatedAt = now;
    updates.coachUpdatedAt = now;
    if (Object.hasOwn(updates, "message")) updates.messageUpdatedAt = now;
    await athletes.updateOne({ _id: id }, { $set: updates });
    await assessments.insertOne({
      athleteId: id,
      ...Object.fromEntries(scoreFields.map((field) => [
        field,
        updates[field] ?? athlete[field] ?? null,
      ])),
      message: updates.message ?? athlete.message ?? "",
      strengths: updates.strengths ?? athlete.strengths ?? "",
      focus: updates.focus ?? athlete.focus ?? "",
      trainingPlan: updates.trainingPlan ?? athlete.trainingPlan ?? "",
      createdAt: now,
    });
    sendJson(response, 200, cleanAthlete(await athletes.findOne({ _id: id })));
    return;
  }

  if (request.method === "GET" && pathname === "/api/bootstrap") {
    await expireSubscriptions(db);
    await releaseExpiredPaymentReservations(db);
    const classList = await classes.find({ type: { $in: ["public", "vip"] } }).sort({ _id: 1 }).toArray();
    sendJson(response, 200, {
      classes: classList.map(({ _id, ...item }) => ({ ...item, id: _id })),
      athletes: [],
      bookings: {},
    });
    return;
  }

  if (request.method === "GET" && pathname === "/api/auth/me") {
    const authenticated = await getSessionAthlete(request, db);
    sendJson(response, 200, { athlete: authenticated ? cleanAthlete(authenticated.athlete) : null });
    return;
  }

  if (request.method === "POST" && pathname === "/api/auth/registration-code") {
    const body = await readJson(request);
    const phone = normalizePhone(body.phone);
    if (!phone) {
      sendJson(response, 422, { error: "Enter a valid phone number containing 8 to 15 digits." });
      return;
    }
    if (await db.collection("coach_accounts").findOne({ phoneNormalized: phone, role: "coach" })) {
      sendJson(response, 409, {
        code: "COACH_ACCOUNT_EXISTS",
        error: "This phone number belongs to the coach account. Sign in with your password instead.",
      });
      return;
    }
    if (await athletes.findOne({ phoneNormalized: phone })) {
      sendJson(response, 409, {
        code: "ATHLETE_PHONE_EXISTS",
        error: "This phone number already has an athlete profile. Sign in or reset its password.",
      });
      return;
    }
    const activeChallenge = await db.collection("auth_challenges").findOne({
      phone,
      purpose: "registration",
      deliveryFailed: { $ne: true },
      expiresAt: { $gt: new Date() },
    });
    if (activeChallenge) {
      sendJson(response, 202, { sent: true, resumed: true });
      return;
    }
    const code = await issuePhoneChallenge(db, phone, "registration");
    try {
      await sendSmsIrVerification(smsIrMobile(phone), code);
    } catch (error) {
      await db.collection("auth_challenges").updateOne(
        { phone, purpose: "registration", codeHash: hashValue(code) },
        { $set: { deliveryFailed: true } },
      );
      throw error;
    }
    sendJson(response, 202, {
      sent: true,
    });
    return;
  }

  if (request.method === "POST" && pathname === "/api/auth/verify-registration-code") {
    const body = await readJson(request);
    const phone = normalizePhone(body.phone);
    if (!phone || !/^\d{6}$/.test(String(body.code || ""))) {
      sendJson(response, 422, { error: "Enter the 6-digit verification code." });
      return;
    }
    const challenge = await verifyPhoneChallenge(db, phone, "registration", body.code);
    if (!challenge) {
      sendJson(response, 400, { code: "INVALID_CODE", error: "The verification code is invalid or expired." });
      return;
    }
    await db.collection("auth_challenges").updateOne(
      { _id: challenge._id },
      { $set: { verifiedAt: new Date() } },
    );
    sendJson(response, 200, { verified: true });
    return;
  }

  if (request.method === "POST" && pathname === "/api/auth/register") {
    const body = await readJson(request);
    const phone = normalizePhone(body.phone);
    if (!phone || !validText(body.firstName, 50) || !validText(body.lastName, 50)
      || typeof body.password !== "string" || body.password.length < 10 || body.password.length > 128) {
      sendJson(response, 422, { error: "Enter valid names, a phone number, and a password of at least 10 characters." });
      return;
    }
    const verifiedChallenge = await db.collection("auth_challenges").findOne({
      phone,
      purpose: "registration",
      deliveryFailed: { $ne: true },
      verifiedAt: { $exists: true },
      expiresAt: { $gt: new Date() },
    });
    if (!verifiedChallenge) {
      sendJson(response, 403, { error: "Verify your phone number before creating your profile." });
      return;
    }
    const credentials = await hashPassword(body.password);
    const athlete = {
      _id: randomUUID(),
      firstName: body.firstName.trim(),
      lastName: body.lastName.trim(),
      phone,
      phoneNormalized: phone,
      ...credentials,
      weight: Number.isFinite(Number(body.weight)) ? Number(body.weight) : null,
      height: Number.isFinite(Number(body.height)) ? Number(body.height) : null,
      medicalRecord: typeof body.medicalRecord === "string" ? body.medicalRecord.slice(0, 1000) : "",
      assessmentStatus: "pending",
      cardio: null,
      power: null,
      speed: null,
      technique: null,
      defense: null,
      footwork: null,
      message: "",
      strengths: "",
      focus: "",
      trainingPlan: "",
      createdAt: new Date(),
    };
    try {
      await athletes.insertOne(athlete);
    } catch (error) {
      if (error.code === 11000) {
        sendJson(response, 409, {
          code: "ATHLETE_PHONE_EXISTS",
          error: "This phone number already has an athlete profile. Sign in or reset its password.",
        });
        return;
      }
      throw error;
    }
    await db.collection("auth_challenges").deleteOne({ _id: verifiedChallenge._id });
    await createSession(request, response, db, athlete._id);
    sendJson(response, 201, { athlete: cleanAthlete(athlete) });
    return;
  }

  if (request.method === "POST" && pathname === "/api/auth/login") {
    const body = await readJson(request);
    const phone = normalizePhone(body.phone);
    const coachAccount = phone ? await db.collection("coach_accounts").findOne({
      phoneNormalized: phone,
      role: "coach",
    }) : null;
    if (coachAccount) {
      const now = Date.now();
      for (const [address, failures] of coachLoginFailures) {
        if (failures.expiresAt <= now) coachLoginFailures.delete(address);
      }
      const address = request.socket.remoteAddress || "unknown";
      let failures = coachLoginFailures.get(address);
      if (!failures || failures.expiresAt <= now) {
        failures = { count: 0, expiresAt: now + coachLoginWindowMs };
        coachLoginFailures.set(address, failures);
      }
      if (failures.count >= coachLoginFailureLimit) {
        sendJson(response, 429, { error: "Too many sign-in attempts. Wait 10 minutes and try again." });
        return;
      }
      const validPassword = typeof body.password === "string"
        && body.password.length <= 128
        && await verifyPassword(body.password, coachAccount.passwordSalt, coachAccount.passwordHash);
      if (!validPassword) {
        failures.count += 1;
        sendJson(response, 401, {
          code: "INVALID_CREDENTIALS",
          error: "The phone number or password is incorrect.",
        });
        return;
      }
      coachLoginFailures.delete(address);
      const token = randomBytes(32).toString("base64url");
      await db.collection("coach_sessions").insertOne({
        tokenHash: hashValue(token),
        coachName: "Ali",
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + sessionLifetimeMs),
      });
      setCoachSessionCookie(response, token);
      sendJson(response, 200, { role: "coach", coach: { name: "Ali", phone: coachAccount.phone } });
      return;
    }
    const athlete = phone ? await athletes.findOne({ phoneNormalized: phone }) : null;
    const validPassword = athlete
      ? await verifyPassword(String(body.password || ""), athlete.passwordSalt, athlete.passwordHash)
      : false;
    if (!validPassword) {
      sendJson(response, 401, {
        code: "INVALID_CREDENTIALS",
        error: "The phone number or password is incorrect. If this is an older profile, reset its password first.",
      });
      return;
    }
    await createSession(request, response, db, athlete._id);
    sendJson(response, 200, { role: "athlete", athlete: cleanAthlete(athlete) });
    return;
  }

  if (request.method === "POST" && pathname === "/api/auth/forgot-password") {
    const body = await readJson(request);
    const phone = normalizePhone(body.phone);
    if (!phone) {
      sendJson(response, 422, { error: "Enter a valid phone number containing 8 to 15 digits." });
      return;
    }
    const athlete = await athletes.findOne({ phoneNormalized: phone });
    if (!athlete) {
      sendJson(response, 404, {
        code: "ACCOUNT_NOT_FOUND",
        error: "No athlete account was found for this phone number.",
      });
      return;
    }
    const activeChallenge = await db.collection("auth_challenges").findOne({
      phone,
      purpose: "password-reset",
      deliveryFailed: { $ne: true },
      expiresAt: { $gt: new Date() },
    });
    if (!activeChallenge) {
      let code;
      try {
        code = await issuePhoneChallenge(db, phone, "password-reset");
      } catch (error) {
        if (error.status === 429) {
          const recentFailedDelivery = await db.collection("auth_challenges").findOne({
            phone,
            purpose: "password-reset",
            deliveryFailed: true,
            createdAt: { $gt: new Date(Date.now() - 60_000) },
          });
          if (recentFailedDelivery) throw error;
          sendJson(response, 202, { sent: true });
          return;
        }
        throw error;
      }
      try {
        await sendSmsIrVerification(smsIrMobile(phone), code, "password-reset");
      } catch (error) {
        await db.collection("auth_challenges").updateOne(
          { phone, purpose: "password-reset", codeHash: hashValue(code) },
          { $set: { deliveryFailed: true } },
        );
        throw error;
      }
    }
    sendJson(response, 202, { sent: true });
    return;
  }

  if (request.method === "POST" && pathname === "/api/auth/reset-password") {
    const body = await readJson(request);
    const phone = normalizePhone(body.phone);
    if (!phone || !/^\d{6}$/.test(String(body.code || ""))
      || typeof body.password !== "string" || body.password.length < 10 || body.password.length > 128) {
      sendJson(response, 422, { error: "Enter the 6-digit code and a password of at least 10 characters." });
      return;
    }
    const challenge = await verifyPhoneChallenge(db, phone, "password-reset", body.code);
    if (!challenge) {
      sendJson(response, 400, { code: "INVALID_CODE", error: "The verification code is invalid or expired." });
      return;
    }
    const credentials = await hashPassword(body.password);
    const athlete = await athletes.findOne({ phoneNormalized: phone }, { projection: { _id: 1 } });
    if (!athlete) {
      sendJson(response, 400, { code: "INVALID_CODE", error: "The verification code is invalid or expired." });
      return;
    }
    await athletes.updateOne({ _id: athlete._id }, { $set: credentials });
    await Promise.all([
      db.collection("auth_challenges").deleteOne({ _id: challenge._id }),
      db.collection("sessions").deleteMany({ athleteId: athlete._id }),
    ]);
    sendJson(response, 200, { reset: true });
    return;
  }

  if (request.method === "POST" && pathname === "/api/auth/logout") {
    const token = parseCookies(request)[sessionCookie];
    if (token) await db.collection("sessions").deleteOne({ tokenHash: hashValue(token) });
    clearSessionCookie(response);
    sendJson(response, 200, { loggedOut: true });
    return;
  }

  if (request.method === "POST" && pathname === "/api/payments/zarinpal/request") {
    const authenticated = await getSessionAthlete(request, db);
    if (!authenticated) {
      sendJson(response, 401, { code: "AUTH_REQUIRED", error: "Please sign in before paying for a subscription." });
      return;
    }
    const body = await readJson(request);
    if (!validText(body.classId, 100)) {
      sendJson(response, 422, { code: "INVALID_PLAN", error: "Choose a valid subscription plan." });
      return;
    }
    const settings = zarinpalSettings();
    await expireSubscriptions(db);
    await releaseExpiredPaymentReservations(db);
    const classId = body.classId.trim();
    const classItem = await classes.findOne({ _id: classId, type: { $in: ["public", "vip"] } });
    if (!classItem) {
      sendJson(response, 404, { code: "PLAN_NOT_FOUND", error: "This subscription plan is no longer available." });
      return;
    }
    const amountToman = Number(classItem.price);
    const amountRial = amountToman * 10;
    if (!Number.isSafeInteger(amountToman) || amountToman <= 0 || !Number.isSafeInteger(amountRial) || amountRial < 1000) {
      sendJson(response, 422, { code: "INVALID_PLAN_PRICE", error: "This plan does not have a valid online payment price." });
      return;
    }
    const athleteId = authenticated.athlete._id;
    const existing = await subscriptions.findOne({ athleteId, classId, status: "active", endsAt: { $gt: new Date() } });
    if (existing) {
      sendJson(response, 409, { code: "ALREADY_ENROLLED", error: "You already have an active subscription for this plan." });
      return;
    }
    const paymentReview = await payments.findOne({ athleteId, classId, status: { $in: ["verified", "paid_unfulfilled"] } });
    if (paymentReview) {
      sendJson(response, 409, { code: "PAYMENT_REVIEW", error: "A confirmed payment for this plan needs review. Please contact the club before paying again." });
      return;
    }
    let priorPayment = await payments.findOne(
      { athleteId, classId, status: { $in: ["pending", "reservation_expired"] } },
      { sort: { createdAt: -1 } },
    );
    if (priorPayment) {
      if (typeof priorPayment.authority !== "string") {
        sendJson(response, 409, { code: "PAYMENT_IN_PROGRESS", error: "A payment request for this plan is already being prepared." });
        return;
      }
      if (!priorPayment.reservationHeld) {
        const renewedReservation = await classes.updateOne(
          { _id: classId, activeSubscriptions: { $lt: Number(classItem.capacity) } },
          { $inc: { activeSubscriptions: 1 } },
        );
        if (!renewedReservation.modifiedCount) {
          sendJson(response, 409, { code: "CLASS_FULL", error: "This plan has no available places." });
          return;
        }
        const restored = await payments.updateOne(
          { _id: priorPayment._id, status: priorPayment.status, reservationHeld: false },
          { $set: { status: "pending", reservationHeld: true, createdAt: new Date(), updatedAt: new Date() } },
        );
        if (!restored.modifiedCount) {
          await classes.updateOne({ _id: classId, activeSubscriptions: { $gt: 0 } }, { $inc: { activeSubscriptions: -1 } });
          sendJson(response, 409, { code: "PAYMENT_IN_PROGRESS", error: "The existing payment is being updated. Please try again." });
          return;
        }
      }
      sendJson(response, 200, { paymentUrl: `${settings.startPayUrl}${priorPayment.authority}` });
      return;
    }
    const reservation = await classes.updateOne(
      { _id: classId, activeSubscriptions: { $lt: Number(classItem.capacity) } },
      { $inc: { activeSubscriptions: 1 } },
    );
    if (!reservation.modifiedCount) {
      sendJson(response, 409, { code: "CLASS_FULL", error: "This plan has no available places." });
      return;
    }
    const payment = {
      _id: randomUUID(),
      athleteId,
      classId,
      classNameFa: classItem.nameFa,
      classNameEn: classItem.nameEn,
      amountToman,
      amountRial,
      days: classItem.days,
      time: classItem.time,
      status: "pending",
      reservationHeld: true,
      createdAt: new Date(),
    };
    try {
      await payments.insertOne(payment);
    } catch (error) {
      await classes.updateOne({ _id: classId, activeSubscriptions: { $gt: 0 } }, { $inc: { activeSubscriptions: -1 } });
      throw error;
    }
    let result;
    try {
      const requestData = {
        merchant_id: settings.merchantId,
        amount: amountRial,
        callback_url: settings.callbackUrl,
        description: `Ali Boxing Club - ${classItem.nameEn || "30-day subscription"}`.slice(0, 240),
      };
      const mobile = smsIrMobile(authenticated.athlete.phone || "");
      if (mobile) requestData.metadata = { mobile };
      result = await callZarinpal(settings.requestUrl, requestData);
    } catch (error) {
      await releasePaymentReservation(db, payment, "failed");
      throw error;
    }
    const authority = result?.data?.authority;
    if (Number(result?.data?.code) !== 100 || typeof authority !== "string" || !/^[A-Za-z0-9]{10,64}$/.test(authority)) {
      await releasePaymentReservation(db, payment, "failed");
      console.error("ZarinPal did not create a payment session", { code: result?.data?.code ?? result?.errors?.code ?? null });
      sendJson(response, 502, { code: "PAYMENT_PROVIDER_ERROR", error: "The payment provider could not start this payment. Please try again." });
      return;
    }
    try {
      await payments.updateOne({ _id: payment._id, status: "pending" }, { $set: { authority, updatedAt: new Date() } });
    } catch (error) {
      await releasePaymentReservation(db, payment, "failed");
      throw error;
    }
    sendJson(response, 200, { paymentUrl: `${settings.startPayUrl}${authority}` });
    return;
  }

  if (request.method === "GET" && pathname === "/api/payments/zarinpal/callback") {
    const authority = url.searchParams.get("Authority") || "";
    const status = url.searchParams.get("Status") || "";
    if (!/^[A-Za-z0-9]{10,64}$/.test(authority)) {
      redirectPaymentResult(response, "failed");
      return;
    }
    let payment = await payments.findOne({ authority });
    if (!payment) {
      redirectPaymentResult(response, "unknown");
      return;
    }
    if (payment.status === "paid") {
      redirectPaymentResult(response, "success");
      return;
    }
    if (payment.status === "paid_unfulfilled") {
      redirectPaymentResult(response, "support");
      return;
    }
    if (!["pending", "reservation_expired", "verified"].includes(payment.status)) {
      redirectPaymentResult(response, "failed");
      return;
    }
    if (payment.status !== "verified") {
      let verification;
      try {
        const settings = zarinpalSettings();
        verification = await callZarinpal(settings.verifyUrl, {
          merchant_id: settings.merchantId,
          authority,
          amount: payment.amountRial,
        });
      } catch {
        redirectPaymentResult(response, "verification_pending");
        return;
      }
      const code = Number(verification?.data?.code);
      if (code !== 100 && code !== 101) {
        const nextStatus = payment.status;
        const unpaidCallback = status !== "OK";
        if (payment.reservationHeld) await releasePaymentReservation(db, payment, unpaidCallback ? "cancelled" : "failed");
        else if (!unpaidCallback) await payments.updateOne({ _id: payment._id, status: nextStatus }, { $set: { status: "failed", updatedAt: new Date() } });
        redirectPaymentResult(response, unpaidCallback ? "cancelled" : "failed");
        return;
      }
      await payments.updateOne(
        { _id: payment._id, status: { $in: ["pending", "reservation_expired"] } },
        { $set: { status: "verified", refId: verification?.data?.ref_id ?? null, verifiedAt: new Date(), updatedAt: new Date() } },
      );
      payment = await payments.findOne({ _id: payment._id });
    }
    try {
      await expireSubscriptions(db);
      const result = await grantVerifiedSubscription(db, payment);
      redirectPaymentResult(response, result === "success" ? "success" : "support");
    } catch (error) {
      console.error("Verified ZarinPal payment could not activate its subscription", { paymentId: payment._id, errorName: error instanceof Error ? error.name : "UnknownError" });
      redirectPaymentResult(response, "verification_pending");
    }
    return;
  }

  if (request.method === "POST" && pathname === "/api/fight-bookings") {
    const body = await readJson(request);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(body.date)
      || !/^(17|18|19|20):00$/.test(body.time)
      || ![2, 3, 4].includes(Number(body.rounds))) {
      sendJson(response, 422, { error: "Choose a valid date, time, and number of rounds." });
      return;
    }
    const booking = {
      _id: randomUUID(),
      date: body.date,
      time: body.time,
      rounds: Number(body.rounds),
      createdAt: new Date(),
    };
    await fightBookings.insertOne(booking);
    const { _id, ...result } = booking;
    sendJson(response, 201, { ...result, id: _id });
    return;
  }

  if (request.method === "POST" && pathname === "/api/athletes") {
    if (!await getCoachSession(request, db)) {
      sendJson(response, 401, { error: "Sign in as Ali before adding an athlete." });
      return;
    }
    const body = await readJson(request);
    const phone = normalizePhone(body.phone);
    if (!validText(body.firstName, 50) || !validText(body.lastName, 50) || !phone
      || typeof body.password !== "string" || body.password.length < 10 || body.password.length > 128) {
      sendJson(response, 422, { error: "Enter valid names, a phone number, and a password of at least 10 characters." });
      return;
    }

    const credentials = await hashPassword(body.password);
    const athlete = {
      _id: randomUUID(),
      firstName: body.firstName.trim(),
      lastName: body.lastName.trim(),
      phone,
      phoneNormalized: phone,
      ...credentials,
      weight: Number.isFinite(Number(body.weight)) ? Number(body.weight) : null,
      height: Number.isFinite(Number(body.height)) ? Number(body.height) : null,
      medicalRecord: typeof body.medicalRecord === "string" ? body.medicalRecord.slice(0, 1000) : "",
      assessmentStatus: "pending",
      cardio: null,
      power: null,
      speed: null,
      technique: null,
      defense: null,
      footwork: null,
      message: "",
      strengths: "",
      focus: "",
      trainingPlan: "",
      createdAt: new Date(),
    };
    try {
      await athletes.insertOne(athlete);
    } catch (error) {
      if (error.code === 11000) {
        sendJson(response, 409, {
          code: "ATHLETE_PHONE_EXISTS",
          error: "This phone number already has an athlete profile. Contact the coach to update or recover it.",
        });
        return;
      }
      throw error;
    }
    sendJson(response, 201, cleanAthlete(athlete));
    return;
  }

  const dashboardMatch = pathname.match(/^\/api\/athletes\/([^/]+)\/dashboard$/);
  const measurementsMatch = pathname.match(/^\/api\/athletes\/([^/]+)\/measurements$/);
  if (request.method === "PUT" && measurementsMatch) {
    const id = decodeURIComponent(measurementsMatch[1]);
    const authenticated = await getSessionAthlete(request, db);
    if (!authenticated) {
      sendJson(response, 401, { error: "Please sign in to update your measurements." });
      return;
    }
    if (authenticated.athlete._id !== id) {
      sendJson(response, 403, { error: "You can only update your own measurements." });
      return;
    }
    const body = await readJson(request);
    if (!body || typeof body.weight !== "number" || !Number.isFinite(body.weight)
      || body.weight < 20 || body.weight > 350
      || typeof body.height !== "number" || !Number.isFinite(body.height)
      || body.height < 80 || body.height > 250) {
      sendJson(response, 422, { error: "Enter a weight from 20 to 350 kg and a height from 80 to 250 cm." });
      return;
    }
    const current = authenticated.athlete;
    const now = new Date();
    const changes = {};
    for (const field of ["weight", "height"]) {
      if (body[field] === current[field]) continue;
      const changedAt = current[`${field}UpdatedAt`] ? new Date(current[`${field}UpdatedAt`]) : null;
      const availableAt = changedAt ? new Date(changedAt.getTime() + measurementChangeCooldownMs) : null;
      if (availableAt && availableAt > now) {
        sendJson(response, 429, {
          code: "MEASUREMENT_COOLDOWN",
          field,
          availableAt,
          error: `You can update your ${field} again after the 72-hour cooldown.`,
        });
        return;
      }
      changes[field] = body[field];
      changes[`${field}UpdatedAt`] = now;
    }
    if (Object.keys(changes).length) {
      changes.updatedAt = now;
      await athletes.updateOne({ _id: id }, { $set: changes });
    }
    sendJson(response, 200, {
      athlete: cleanAthlete(await athletes.findOne({ _id: id })),
      measurementsNextUpdateAt: {
        weight: current.weightUpdatedAt ? new Date(new Date(current.weightUpdatedAt).getTime() + measurementChangeCooldownMs) : null,
        height: current.heightUpdatedAt ? new Date(new Date(current.heightUpdatedAt).getTime() + measurementChangeCooldownMs) : null,
      },
    });
    return;
  }

  if (request.method === "GET" && dashboardMatch) {
    const id = decodeURIComponent(dashboardMatch[1]);
    const authenticated = await getSessionAthlete(request, db);
    if (!authenticated) {
      sendJson(response, 401, { error: "Please sign in to view your athlete dashboard." });
      return;
    }
    if (authenticated.athlete._id !== id) {
      sendJson(response, 403, { error: "You can only view your own athlete dashboard." });
      return;
    }
    const athlete = await athletes.findOne({ _id: id });
    if (!athlete) {
      sendJson(response, 404, { error: "Athlete not found." });
      return;
    }

    await expireSubscriptions(db);
    const [savedAssessments, classBookings, latestSubscription] = await Promise.all([
      assessments.find({ athleteId: id }).sort({ createdAt: -1 }).toArray(),
      bookings.aggregate([
        { $match: { athleteId: id } },
        { $sort: { createdAt: -1 } },
        {
          $lookup: {
            from: "classes",
            localField: "classId",
            foreignField: "_id",
            as: "class",
          },
        },
        { $unwind: { path: "$class", preserveNullAndEmptyArrays: true } },
        {
          $project: {
            _id: 1,
            createdAt: 1,
            classId: 1,
            nameFa: "$class.nameFa",
            nameEn: "$class.nameEn",
            dayFa: "$class.dayFa",
            dayEn: "$class.dayEn",
            time: "$class.time",
          },
        },
      ]).toArray(),
      subscriptions.findOne({ athleteId: id }, { sort: { startedAt: -1 } }),
    ]);

    const history = savedAssessments.length
      ? savedAssessments.map(({ _id, ...assessment }) => ({ ...assessment, id: _id }))
      : [athlete].filter((entry) => [entry.cardio, entry.power, entry.speed]
        .some((score) => score !== null && score !== undefined))
        .map((entry) => ({
          cardio: entry.cardio,
          power: entry.power,
          speed: entry.speed,
          technique: entry.technique ?? null,
          defense: entry.defense ?? null,
          footwork: entry.footwork ?? null,
          message: entry.message || "",
          strengths: entry.strengths || "",
          focus: entry.focus || "",
          trainingPlan: entry.trainingPlan || "",
          createdAt: entry.updatedAt || entry.createdAt || null,
        }));

    sendJson(response, 200, {
      athlete: cleanAthlete(athlete),
      assessments: history,
      latestAssessment: history[0] || null,
      assessmentStatus: history.length ? "complete" : "pending",
      trainingProgress: latestSubscription ? getTrainingProgress(latestSubscription) : null,
      subscriptions: latestSubscription
        ? [{ ...latestSubscription, id: latestSubscription._id, ...getTrainingProgress(latestSubscription) }]
        : [],
      bookings: classBookings.map(({ _id, ...booking }) => ({ ...booking, id: _id })),
    });
    return;
  }

  const assessmentMatch = pathname.match(/^\/api\/athletes\/([^/]+)\/assessment$/);
  if (request.method === "PUT" && assessmentMatch) {
    if (!await getCoachSession(request, db)) {
      sendJson(response, 401, { error: "Sign in as Ali before updating athlete assessments." });
      return;
    }
    const id = decodeURIComponent(assessmentMatch[1]);
    const body = await readJson(request);
    const scoreFields = ["cardio", "power", "speed", "technique", "defense", "footwork"];
    const scores = scoreFields.map((field) => Number(body[field]));
    if (scores.some((score) => !Number.isInteger(score) || score < 0 || score > 100)
      || ["message", "strengths", "focus", "trainingPlan"].some((field) => typeof body[field] !== "string" || body[field].length > 1000)) {
      sendJson(response, 422, { error: "Six scores from 0 to 100 and coaching notes up to 1000 characters are required." });
      return;
    }
    const now = new Date();
    const assessment = {
      athleteId: id,
      cardio: scores[0],
      power: scores[1],
      speed: scores[2],
      technique: scores[3],
      defense: scores[4],
      footwork: scores[5],
      message: body.message.trim(),
      strengths: body.strengths.trim(),
      focus: body.focus.trim(),
      trainingPlan: body.trainingPlan.trim(),
      createdAt: now,
    };
    const result = await athletes.updateOne(
      { _id: id },
      {
        $set: {
          ...Object.fromEntries(scoreFields.map((field, index) => [field, scores[index]])),
          message: assessment.message,
          strengths: assessment.strengths,
          focus: assessment.focus,
          trainingPlan: assessment.trainingPlan,
          assessmentStatus: "complete",
          updatedAt: now,
          coachUpdatedAt: now,
        },
      },
    );
    if (!result.matchedCount) {
      sendJson(response, 404, { error: "Athlete not found." });
      return;
    }
    await assessments.insertOne({ _id: randomUUID(), ...assessment });
    sendJson(response, 200, cleanAthlete(await athletes.findOne({ _id: id })));
    return;
  }

  const bookingMatch = pathname.match(/^\/api\/classes\/([^/]+)\/bookings$/);
  if (request.method === "POST" && bookingMatch) {
    sendJson(response, 410, { code: "PAYMENT_REQUIRED", error: "Subscriptions must be paid for through the payment gateway." });
    return;
  }

  if (request.method === "POST" && pathname === "/api/classes") {
    if (!await getCoachSession(request, db)) {
      sendJson(response, 401, { error: "Sign in as Ali before managing classes." });
      return;
    }
    const body = await readJson(request);
    const days = Array.isArray(body.days) ? [...new Set(body.days.map(Number))] : [];
    if (!validText(body.nameFa, 60) || !validText(body.nameEn, 60)
      || days.length !== 3 || days.some((day) => !Number.isInteger(day) || day < 0 || day > 6)
      || !/^\d{2}:\d{2}$/.test(body.time)
      || !Number.isInteger(Number(body.capacity)) || Number(body.capacity) < 1 || Number(body.capacity) > 60
      || !["public", "vip"].includes(body.type)) {
      sendJson(response, 422, { error: "Class details are invalid. Select three training days per week, a time, type, and capacity." });
      return;
    }
    const item = {
      _id: randomUUID(),
      nameFa: body.nameFa.trim(),
      nameEn: body.nameEn.trim(),
      descKey: "boxing",
      days,
      time: body.time,
      type: body.type,
      capacity: Number(body.capacity),
      activeSubscriptions: 0,
      price: 300000,
    };
    await classes.insertOne(item);
    const { _id, ...result } = item;
    sendJson(response, 201, { ...result, id: _id });
    return;
  }

  const classMatch = pathname.match(/^\/api\/classes\/([^/]+)$/);
  if (request.method === "DELETE" && classMatch) {
    if (!await getCoachSession(request, db)) {
      sendJson(response, 401, { error: "Sign in as Ali before managing classes." });
      return;
    }
    const result = await classes.deleteOne({ _id: decodeURIComponent(classMatch[1]) });
    if (!result.deletedCount) {
      sendJson(response, 404, { error: "Class not found." });
      return;
    }
    sendJson(response, 200, { deleted: true });
    return;
  }

  sendJson(response, 404, { error: "API route not found." });
}

function serveStatic(request, response) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { Allow: "GET, HEAD" });
    response.end();
    return;
  }
  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  const file = publicFiles.get(url.pathname);
  if (!file) {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not found");
    return;
  }
  const [filename, contentType] = file;
  fs.readFile(path.join(__dirname, filename), (error, content) => {
    if (error) {
      response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Unable to load the website.");
      return;
    }
    const cacheControl = url.pathname === "/assets/hero.png"
      ? "public, max-age=31536000, immutable"
      : "no-store, no-cache, must-revalidate";
    response.writeHead(200, { "Content-Type": contentType, "Cache-Control": cacheControl });
    response.end(request.method === "HEAD" ? undefined : content);
  });
}

async function initializeDatabase(db) {
  const athleteCollection = db.collection("athletes");
  const legacyAthletes = await athleteCollection.find({
    phoneNormalized: { $exists: false },
    phone: { $type: "string" },
  }).toArray();
  for (const athlete of legacyAthletes) {
    const phoneNormalized = normalizePhone(athlete.phone);
    if (phoneNormalized) {
      await athleteCollection.updateOne({ _id: athlete._id }, { $set: { phoneNormalized } });
    }
  }
  const duplicatePhone = await athleteCollection.aggregate([
    { $match: { phoneNormalized: { $type: "string" } } },
    { $group: { _id: "$phoneNormalized", count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
    { $limit: 1 },
  ]).hasNext();
  if (duplicatePhone) {
    throw new Error("Duplicate athlete phone numbers already exist in MongoDB. Resolve the duplicate profiles before starting the server.");
  }
  await athleteCollection.createIndex({ phoneNormalized: 1 }, { unique: true, partialFilterExpression: { phoneNormalized: { $type: "string" } } });
  await Promise.all([
    db.collection("sessions").createIndex({ tokenHash: 1 }, { unique: true }),
    db.collection("sessions").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    db.collection("coach_sessions").createIndex({ tokenHash: 1 }, { unique: true }),
    db.collection("coach_sessions").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    db.collection("auth_challenges").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    db.collection("auth_challenges").createIndex({ phone: 1, purpose: 1 }),
    db.collection("subscriptions").createIndex(
      { athleteId: 1, classId: 1 },
      { unique: true, partialFilterExpression: { status: "active" } },
    ),
    db.collection("subscriptions").createIndex({ status: 1, endsAt: 1 }),
    db.collection("subscriptions").createIndex({ athleteId: 1, startedAt: -1 }),
    db.collection("subscriptions").createIndex({ paymentId: 1 }, { unique: true }),
    db.collection("payments").createIndex({ authority: 1 }, { unique: true }),
  ]);
  await ensureCoachAccount(db);
  if (!await db.collection("settings").findOne({ _id: "initial-data" })) {
    await Promise.all([
      seedCollection(db.collection("classes"), seedClasses),
    ]);
    await db.collection("settings").insertOne({ _id: "initial-data", createdAt: new Date() });
  }
  const defaultDays = new Map([
    ["c1", [6, 1, 3]],
    ["c2", [0, 2, 4]],
    ["c3", [6, 1, 3]],
    ["c4", [0, 2, 4]],
  ]);
  const classCollection = db.collection("classes");
  const classesWithoutSchedule = (await classCollection.find().toArray())
    .filter((item) => !Array.isArray(item.days) || item.days.length !== 3);
  for (const item of classesWithoutSchedule) {
    await classCollection.updateOne(
      { _id: item._id },
      {
        $set: {
          days: defaultDays.get(item._id) || [6, 1, 3],
          activeSubscriptions: Number(item.activeSubscriptions || 0),
        },
        ...(defaultDays.has(item._id) ? { $unset: { booked: "" } } : {}),
      },
    );
  }
  await classCollection.updateMany(
    { activeSubscriptions: { $exists: false } },
    { $set: { activeSubscriptions: 0 } },
  );
  await expireSubscriptions(db);
  await releaseExpiredPaymentReservations(db);
  await syncSubscriptionCounts(db);
}

async function start() {
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is missing. Copy .env.example to .env and set your PostgreSQL connection string.");
  }

  const db = new PostgresDatabase(databaseUrl);
  try {
    console.error("[startup] Connecting to PostgreSQL...");
    await db.initialize();
    console.error("[startup] PostgreSQL schema is ready; initializing application data...");
    await initializeDatabase(db);
    console.error("[startup] Application initialization is complete; starting HTTP listener...");
  } catch (error) {
    await db.close().catch(() => {});
    throw error;
  }

  const server = http.createServer((request, response) => {
    if (request.url.startsWith("/api/")) {
      handleApi(request, response, db).catch((error) => {
        console.error("API request failed:", error);
        if (!response.headersSent) {
          sendJson(response, error.status || 500, {
            ...(error.code ? { code: error.code } : {}),
            error: error.status ? error.message : "The request could not be completed.",
          });
        }
      });
      return;
    }
    serveStatic(request, response);
  });

  server.listen(port, host, () => {
    console.log(`Ali Boxing Club is listening on ${host}:${port}`);
    console.log(`PostgreSQL database: ${databaseName}`);
  });

  const shutdown = async () => {
    server.close();
    await db.close();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

let vercelDbPromise;

async function getVercelDatabase() {
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is not configured.");
  }
  if (!vercelDbPromise) {
    const db = new PostgresDatabase(databaseUrl);
    vercelDbPromise = db.initialize()
      .then(() => initializeDatabase(db))
      .then(() => db)
      .catch((error) => {
        vercelDbPromise = null;
        throw error;
      });
  }
  return vercelDbPromise;
}

async function handleVercelRequest(request, response) {
  try {
    const db = await getVercelDatabase();
    await handleApi(request, response, db);
  } catch (error) {
    console.error("API request failed:", error);
    if (!response.headersSent) {
      sendJson(response, error.status || 500, {
        ...(error.code ? { code: error.code } : {}),
        error: error.status ? error.message : "The request could not be completed.",
      });
    }
  }
}

module.exports = { handleVercelRequest, start };

if (require.main === module) {
  start().catch((error) => {
    console.error("Unable to start Ali Boxing Club:", error);
    process.exitCode = 1;
  });
}
