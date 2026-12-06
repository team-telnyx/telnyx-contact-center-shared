import { translateText } from "./translation-service.js";
import { concreteLanguage } from "./translation-languages.mjs";
import { synthesizeVoice } from "../speech/synthesis.mjs";

const samples = new Map(Object.entries({
  en: "Hello, how can I help you today?",
  pl: "Dzień dobry. W czym mogę dzisiaj pomóc?",
  es: "Hola, ¿en qué puedo ayudarle hoy?",
  fr: "Bonjour, comment puis-je vous aider aujourd’hui ?",
  de: "Guten Tag, wie kann ich Ihnen heute helfen?",
  nl: "Goedendag, hoe kan ik u vandaag helpen?",
  it: "Buongiorno, come posso aiutarla oggi?",
  pt: "Olá, em que posso ajudar hoje?",
}));

export const sampleLanguages = [...samples.keys()];

export async function voiceSampleText(locale) {
  const language = concreteLanguage(locale);
  let text = samples.get(language);
  if (!text) {
    const result = await translateText({text: samples.get("en"), sourceLanguage:"en", targetLanguage:language});
    if (!result?.text) throw Error("Voice sample unavailable");
    text = result.text;
    samples.set(language, text);
  }
  return text;
}

export async function previewTranslationVoice(voice, signal, ref) {
  return synthesizeVoice(voice, await voiceSampleText(voice.language), signal, ref);
}
