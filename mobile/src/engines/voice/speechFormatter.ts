const DEFAULT_MAX_SPEECH_CHARS = 750;

/**
 * Clean Markdown, code fences, URLs, and symbols so Fish Audio speaks natural companion prose.
 */
export function formatTextForSpeech(rawText: string, maxChars = DEFAULT_MAX_SPEECH_CHARS): string {
  if (!rawText || !rawText.trim()) {
    return '';
  }

  let cleaned = rawText
    // Drop fenced code blocks rather than reading raw syntax aloud.
    .replace(/```[\s\S]*?```/g, ' ')
    // Unwrap inline code and Markdown links cleanly.
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    // Strip Markdown headings, list bullets, emphasis, and raw URLs.
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/[*_~>]+/g, '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{2,}/g, '. ')
    .replace(/\n/g, ', ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (cleaned.length > maxChars) {
    const slice = cleaned.slice(0, maxChars);
    const lastSentence = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('! '), slice.lastIndexOf('? '));
    if (lastSentence > maxChars * 0.45) {
      cleaned = slice.slice(0, lastSentence + 1).trim();
    } else {
      const lastSpace = slice.lastIndexOf(' ');
      const trimmed = (lastSpace > 0 ? slice.slice(0, lastSpace) : slice).trim();
      cleaned = `${trimmed.replace(/[.,;:]+$/, '')}.`;
    }
  }

  return cleaned;
}
