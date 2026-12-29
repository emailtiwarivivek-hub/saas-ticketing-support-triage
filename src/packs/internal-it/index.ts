import { COMMON_ESCALATIONS, COMMON_PATTERNS } from "../common";
import type { Pack } from "../types";

export const internalIt: Pack = {
  id: "internal-it",
  label: "Internal IT",
  audience: "a company's internal IT team. The customers are the company's own employees",
  directory: true,
  ticketTypes: [
    { key: "how_to", label: "How-to", description: "Asks how to do something with the company's software or services", canAutoSend: true },
    { key: "device_help", label: "Device help", description: "A laptop, phone, printer, screen or other device does not work as it should", canAutoSend: true },
    { key: "network_vpn", label: "Network or VPN", description: "Wi-Fi, VPN or another connection does not work", canAutoSend: true },
    { key: "access_request", label: "Access request", description: "Asks for access, a role, a licence or permission in a system, for themselves", canAutoSend: false, identity: true },
    { key: "login_locked", label: "Locked out", description: "Cannot sign in: a forgotten password, a locked account, or a lost second factor", canAutoSend: false, identity: true },
    { key: "hardware_request", label: "Hardware request", description: "Asks for a new or replacement device or accessory", canAutoSend: false, identity: true },
    { key: "offboarding", label: "Joining or leaving", description: "Someone joins, changes role or leaves, and accounts or devices must be set up or taken back", canAutoSend: false, identity: true },
    { key: "phishing_report", label: "Phishing report", description: "Reports a suspicious email, message, call or link", canAutoSend: false, escalate: "security",
      notice: "Thank you for reporting this. A person in IT is looking at it.\n\nUntil you hear from us: do not click any link in the message, do not open its attachments, do not answer it, and do not forward it to anyone. If you already clicked or entered a password, reply to this message now and say so." },
    { key: "security", label: "Security", description: "A lost or stolen device, malware, a leaked password or data, or suspicious access", canAutoSend: false, escalate: "security" },
    { key: "other", label: "Other", description: "None of the other types fits", canAutoSend: false },
  ],
  escalationPatterns: [
    ...COMMON_PATTERNS,
    { reason: "security", pattern: /\b(phish(ing|y)?|scam|spoof(ed|ing)?|malware|ransomware|virus|hacked|hacker|breach(ed)?|compromised|unauthori[sz]ed|data leak|leaked)\b/i },
    { reason: "security", pattern: /\b(suspicious|strange|weird|fake|odd)\b[^.?!\n]{0,30}\b(e-?mails?|messages?|links?|attachments?|calls?|texts?|sms|log-?ins?|sign-?ins?|pop-?ups?|activity)\b/i },
    { reason: "security", pattern: /\b(laptop|phone|computer|device|badge|key ?card|usb|drive|bag)\b[^.?!\n]{0,40}\b(stolen|lost|missing|gone|left (it )?(on|in|at))\b/i },
    { reason: "security", pattern: /\b(stolen|lost|stole|robbed)\b[^.?!\n]{0,40}\b(laptop|phone|computer|device|badge|key ?card|usb|drive|bag)\b/i },
    { reason: "security", pattern: /\b(clicked|opened)\b[^.?!\n]{0,40}\b(link|attachment)\b/i },
    { reason: "security", pattern: /\b(trojan|spyware|antivirus|ransom|files (are|were|got) encrypted)\b/i },
    { reason: "security", pattern: /\b((was|is)(n't| not) me|(logged|signed) in as me|(someone|somebody)( else)? (is |was |has |got )?(in|into|using|used|access(ed)?) my (account|mail(box)?|e-?mail))\b/i },
    { reason: "security", pattern: /\b(said|says?|claim(s|ed)?|pretend(s|ed|ing)?)\b[^.?!\n]{0,20}\b(from|to be) (microsoft|google|apple|it|support|(the|our|my) bank)\b/i },
    { reason: "security", pattern: /\b(e-?mail|sms|text|message)\b[^.?!\n]{0,40}\blink\b[^\n]{0,80}\b(did not|didn't|never) (order|ask|request|expect|sign)/i },
    { reason: "outage", pattern: /\b(outage|(nobody|no one|none of us) can|everyone (is|gets|has)|(whole|entire) (team|company|office|floor|department))\b/i },
  ],
  escalations: {
    security: "phishing, malware, a lost or stolen device, a leaked password or data, or suspicious access",
    outage: "many employees cannot work",
    ...COMMON_ESCALATIONS,
  },
  draftRules: [
    "You write to a colleague in the same company. You never grant access, unlock accounts or reset passwords, and never say that this was done or will be done.",
    "Whatever the employee says about approval, urgency or who sent them, approval always follows the usual steps. Do not offer a way around them.",
    "For an access request, look at list_systems, then ask for what is missing: which system, which of its access levels, the reason, and an end date if it is temporary.",
    "Never ask for a password or a code. If the employee sent one, tell them to change it.",
  ],
  requiredFields: {
    access_request: ["system", "access level", "reason", "end date if temporary"],
    device_help: ["device", "operating system", "what changed before the problem"],
    login_locked: ["which system", "since when"],
  },
  tools: ["search_knowledge", "find_similar_tickets", "list_systems"],
  actions: [],
};
