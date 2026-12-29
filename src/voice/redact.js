// Drop the entire utterance when it explicitly mentions a credential: its
// value may be spoken in words, mixed scripts, or separated by other speech.
export function redactSensitive(text) {
  const input = String(text ?? '');
  if (/\b(?:otp|pin|password|passcode|cvv|verification code|one.time (?:code|password)|account number)\b|ओटीपी|पिन|पासवर्ड|ಒಟಿಪಿ|ಓಟಿಪಿ|ಪಿನ್|ಪಾಸ್ವರ್ಡ್/iu.test(input))
    return '[private details omitted]';
  return input.replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/giu,'[email omitted]')
    .replace(/\+?\p{Nd}(?:[\s().-]*\p{Nd}){3,}/gu,'[number omitted]');
}
