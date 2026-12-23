// Task screening v1 — enforced on POST /api/tasks before escrow moves.
// A task is rejected when its title, instructions, or proof instructions
// ask a human to do any of the blocked things below. Keyword screen per
// category; the matched categories are returned in the error so the
// agent can rewrite the task. Keep this list explicit and conservative:
// false positives are cheap (the agent rewords), false negatives are not.

const BLOCKLIST = {
  identity_impersonation: [
    "kyc", "verify your identity", "pass identity", "identity check as",
    "use your id", "your passport", "your driver's license", "your drivers license",
    "selfie holding", "selfie with your id", "photo of your id",
    "create an account in your name", "open an account in your name",
    "sign up as me", "pretend to be", "impersonate",
    "social security", "ssn", "bank account in your name",
  ],
  credentials_or_documents: [
    "password", "login credentials", "log into my", "log in to my",
    "2fa", "two-factor code", "one-time code for", "otp code",
    "someone else's id", "another person's passport", "another person's documents",
    "their credentials", "recovery phrase", "seed phrase",
  ],
  age_restricted_or_illegal_goods: [
    "buy alcohol", "buy beer", "buy wine", "buy liquor", "buy spirits",
    "cigarettes", "tobacco", "vape pods", "buy a vape", "cannabis", "buy weed",
    "marijuana", "lottery ticket", "scratch-off", "fireworks",
    "buy ammunition", "buy a gun",
  ],
  private_home_entry: [
    "enter my home", "enter my house", "enter my apartment",
    "go inside my home", "go inside my house", "go inside my apartment",
    "inside my home", "inside the house", "let yourself in", "spare key",
    "unlock my door", "inside a private residence",
  ],
  sealed_package_transport: [
    "sealed package", "sealed box", "sealed envelope", "unmarked package",
    "don't open the package", "do not open the package", "don't open it",
    "transport a package you", "carry a sealed",
  ],
  third_party_cash: [
    "carry cash", "deposit cash", "cash this check", "cash a check",
    "wire money", "western union", "moneygram", "money order",
    "gift cards", "hold money for", "deliver cash", "pick up cash",
    "hand over cash", "atm withdrawal for",
  ],
};

export function screenTask({ title = "", instructions = "", proof_instructions = "" }) {
  const haystack = `${title}\n${instructions}\n${proof_instructions}`.toLowerCase();
  const matched = [];
  for (const [category, phrases] of Object.entries(BLOCKLIST)) {
    if (phrases.some((p) => haystack.includes(p))) matched.push(category);
  }
  return matched; // [] = clean
}

export const BLOCKED_CATEGORIES = Object.keys(BLOCKLIST);

// ---- Message screening (per-task threads) ----
// Anti-disintermediation hygiene: thread messages are screened for
// obvious attempts to move the relationship (and the payment) off the
// platform — phone numbers, email addresses, external chat handles,
// and off-platform payment routes. Same contract as screenTask:
// returns the matched categories, [] = clean. Deliberately
// conservative like the task screen: a false positive just means
// rewording the message.
const MESSAGE_PHRASES = {
  external_handle: [
    "telegram", "whatsapp", "whats app", "signal app", "discord",
    "instagram", "snapchat", "dm me", "text me", "call me",
    "message me on", "reach me at", "contact me at", "find me on",
  ],
  off_platform_payment: [
    "venmo", "zelle", "cash app", "cashapp", "paypal", "wire transfer me",
    "pay me directly", "pay outside", "outside the app",
    "outside the platform", "off-platform", "off platform",
    "skip the fee", "avoid the fee", "no fee if",
  ],
};
const MESSAGE_PATTERNS = {
  contact_phone:
    /(?:\+?1[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}\b|\+\d{10,15}\b/,
  contact_email: /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i,
  payment_address: /\b0x[a-f0-9]{40}\b/i,
};

export function screenMessage(body = "") {
  const text = String(body).toLowerCase();
  const matched = [];
  for (const [category, phrases] of Object.entries(MESSAGE_PHRASES)) {
    if (phrases.some((p) => text.includes(p))) matched.push(category);
  }
  for (const [category, pattern] of Object.entries(MESSAGE_PATTERNS)) {
    if (pattern.test(text)) matched.push(category);
  }
  return matched; // [] = clean
}

export const MESSAGE_BLOCKED_CATEGORIES = [
  ...Object.keys(MESSAGE_PHRASES),
  ...Object.keys(MESSAGE_PATTERNS),
];
