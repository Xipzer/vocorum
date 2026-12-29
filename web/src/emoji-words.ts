// What people type for an emoji beside its own names.
const WORDS: Record<string, string> = {
  '😂': 'lol haha laugh laughing', '😭': 'crying', '😢': 'sad cry', '👍': 'like', '👌': 'ok', '✅': 'yes check done tick', '❌': 'no wrong', '❤️': 'love', '🔥': 'lit', '🎉': 'party celebrate congrats',
  '🙏': 'thanks thank_you please', '👏': 'applause', '🤔': 'hmm', '👀': 'look', '🚀': 'ship', '💀': 'dead', '🤒': 'sick', '👋': 'hello hi bye', '💪': 'strong', '⏰': 'time', '🇬🇧': 'uk england', '🇺🇸': 'usa', '🌧️': 'rain', '🎂': 'birthday',
}
export const otherNames = (emoji: string) => WORDS[emoji]?.split(' ') ?? []
