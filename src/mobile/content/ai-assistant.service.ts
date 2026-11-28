import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthedMobileAccount } from '../common/mobile-auth.guard';

@Injectable()
export class AiAssistantService {
  private readonly logger = new Logger(AiAssistantService.name);
  private readonly hits = new Map<string, number[]>();

  constructor(private config: ConfigService) {}

  private checkRateLimit(accountId: string) {
    const now = Date.now();
    const arr = (this.hits.get(accountId) || []).filter((t) => now - t < 3600_000);
    if (arr.length >= 25) {
      throw new HttpException('Hourly assistant limit reached. Please try again later.', HttpStatus.TOO_MANY_REQUESTS);
    }
    arr.push(now);
    this.hits.set(accountId, arr);
  }

  async ask(
    account: AuthedMobileAccount,
    question: string,
    language: 'en' | 'pcm' | 'ha' | 'yo' | 'ig' = 'en',
    commodity?: string,
  ) {
    this.checkRateLimit(account.id);
    const cleanQ = (question || '').trim().slice(0, 500);
    if (!cleanQ) {
      return {
        answer: 'Please type or ask a farming question.',
        provider: 'nfsg-guide',
        isAiGenerated: false,
        disclaimer: 'General guidance only.',
      };
    }

    const langNames: Record<string, string> = {
      en: 'simple, clear English',
      pcm: 'Nigerian Pidgin',
      ha: 'Hausa',
      yo: 'Yoruba',
      ig: 'Igbo',
    };

    const geminiKey = this.config.get<string>('GEMINI_API_KEY')?.trim();
    const groqKey = this.config.get<string>('GROQ_API_KEY')?.trim();

    const systemPrompt =
      `You are the NFSG (Nigeria Farmers Support Group) Farm Helper. ` +
      `Reply in ${langNames[language] || 'simple English'} in 2 to 4 short sentences that an ordinary Nigerian farmer can easily understand. ` +
      `${commodity ? `The farmer grows ${commodity}. ` : ''}` +
      `Never claim guaranteed yields or replace an agricultural extension officer.`;

    if (groqKey) {
      try {
        const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${groqKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: 'llama-3.1-8b-instant',
            temperature: 0.4,
            max_tokens: 220,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: cleanQ },
            ],
          }),
        });
        if (res.ok) {
          const j = await res.json();
          const text = j?.choices?.[0]?.message?.content?.trim();
          if (text) {
            return {
              answer: text,
              provider: 'groq-llama3',
              isAiGenerated: true,
              disclaimer: 'AI-generated farming guidance. Confirm critical treatments with your Ward Agent.',
            };
          }
        }
      } catch (e) {
        this.logger.warn(`Groq assistant fallback: ${(e as Error).message}`);
      }
    }

    if (geminiKey) {
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(geminiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ parts: [{ text: `${systemPrompt}\n\nQuestion: ${cleanQ}` }] }],
              generationConfig: { maxOutputTokens: 220, temperature: 0.4 },
            }),
          },
        );
        if (res.ok) {
          const j = await res.json();
          const text = j?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
          if (text) {
            return {
              answer: text,
              provider: 'gemini-flash',
              isAiGenerated: true,
              disclaimer: 'AI-generated farming guidance. Confirm critical treatments with your Ward Agent.',
            };
          }
        }
      } catch (e) {
        this.logger.warn(`Gemini assistant fallback: ${(e as Error).message}`);
      }
    }

    return {
      answer: this.deterministicFallback(cleanQ, language, commodity),
      provider: 'nfsg-offline-agronomy',
      isAiGenerated: true,
      disclaimer: 'General agronomy guidance. Contact your Ward Agent for on-farm inspection.',
    };
  }

  private deterministicFallback(q: string, language: string, commodity?: string): string {
    const low = q.toLowerCase();
    const crop = commodity || 'your crop';
    if (low.includes('map') || low.includes('measure') || low.includes('boundary')) {
      return language === 'pcm'
        ? 'Open Map My Farm, press Start GPS Walk, and walk around the edge of your farmland until you reach where you start.'
        : 'Open Map My Farm, tap Start GPS Walk, and walk slowly around the outer edge of your land until you return to your starting point.';
    }
    if (low.includes('pest') || low.includes('insect') || low.includes('disease') || low.includes('leaf')) {
      return language === 'pcm'
        ? `Check under ${crop} leaves early morning. Remove bad leaves, keep farm clean from weeds, and snap photo send your Ward Agent before spraying chemical.`
        : `Inspect the underside of ${crop} leaves early in the morning. Remove heavily affected leaves, keep weeds low, and consult your Ward Agent before applying pesticides.`;
    }
    if (low.includes('fertil') || low.includes('npk') || low.includes('urea') || low.includes('manure')) {
      return language === 'pcm'
        ? `Apply NPK fertilizer 2 weeks after planting ${crop}, and put am 5cm away from the plant stem when soil get small moisture.`
        : `Apply NPK fertiliser about 2 weeks after planting ${crop}, placed 5 cm beside the stem when the soil is moist, and combine with compost or organic manure where available.`;
    }
    if (low.includes('plant') || low.includes('rain') || low.includes('seed')) {
      return language === 'pcm'
        ? `Use certified seed for ${crop}, plant when steady rain don start, and give proper space between rows so sun and air go enter.`
        : `Use certified seeds for ${crop}, plant after steady rainfall begins, and keep recommended spacing between rows for good sunlight and airflow.`;
    }
    return language === 'pcm'
      ? `For ${crop}, make sure you use good seed, weed your farm early, and check weather before you apply fertilizer. You fit also message your Ward Agent anytime.`
      : `For ${crop}, start with certified seeds, weed early in the first 3–6 weeks, and check local weather before applying fertiliser. Message your Ward Agent for local field advice.`;
  }
}
